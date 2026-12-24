#!/usr/bin/env python3
"""
DGX system-prod 用: active backend を start/stop する最小 HTTP 制御サーバ。

環境変数:
  LLM_RUNTIME_CONTROL_TOKEN  必須
  ACTIVE_LLM_BACKEND         既定: green（green / blue）
  LLM_RUNTIME_START_CMD      互換用 fallback start command
  LLM_RUNTIME_STOP_CMD       互換用 fallback stop command
  GREEN_LLM_RUNTIME_START_CMD / STOP_CMD
  BLUE_LLM_RUNTIME_START_CMD / STOP_CMD
  BLUE_LLM_RUNTIME_STOP_MODE  任意: on_demand | keep_warm | always_on（他は runtime_stop_policy 参照）
  BLUE_LLM_RUNTIME_KEEP_WARM  任意: 互換用（STOP_MODE 未使用時、true で keep_warm 相当）
  DGX_LLM_SINGLE_ACTIVE_GUARD 任意: true/false（既定 true）。true のとき POST /start 前に非アクティブ側へ実 stop を必ず掛け、
                                  green/blue 両方の stop が解決できることを起動時に検証する（単一アクティブ運用）
  DGX_MODEL_REGISTRY_ROOT     任意: モデルプロファイル manifest の root
  DGX_ACTIVE_MODEL_STATE_PATH 任意: active model profile state JSON の保存先
  DGX_RESOURCE_STATE_PATH     任意: DGX 共有リソース owner/state JSON の保存先
  LLM_RUNTIME_LISTEN_HOST    既定: 127.0.0.1
  LLM_RUNTIME_LISTEN_PORT    既定: 39090

HTTP:
  POST /start       active backend を起動（modelProfileId 指定時は profile backend を優先）
  POST /stop        通常停止（blue + keep_warm / always_on では no-op）
  POST /stop-force  強制停止（keep_warm を上書きして active backend を実 stop）
"""

from __future__ import annotations

import json
import os
import subprocess
import signal
from contextlib import nullcontext
import sys
import threading
import time
import uuid
import urllib.request
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Protocol

# 同一ディレクトリの policy を import 可能にする（python3 /path/to/control-server.py 実行時）
_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from dgx_llm_single_active_guard import (  # noqa: E402
    inactive_backend,
    resolve_hard_stop_for_backend,
    single_active_guard_enabled,
    validate_both_backend_stops_configured,
)
from active_model_state import (running_profile_id, active_model_state_to_api, read_active_model_state, write_active_model_state,
    business_switch_enabled, business_qwen38_switch_enabled, business_loading_matches, business_selection_state, business_state_lock, replace_active_payload,
    BUSINESS_PROFILES, DEEPSEEK_PROFILE, GLM_PROFILE, BUSINESS_QWEN38_PROFILE_ID, BusinessLockTimeout,
    DS41F_1214_PROFILE, business_ds41f_1214_switch_enabled,
    business_draining, business_force_drain, positive_env_seconds, control_command_timeout, control_request_budget,
    _control_request, request_timeout)  # noqa: E402
from model_profiles import (  # noqa: E402
    BusinessRestoreUnavailableError,
    ModelProfileError,
    ModelProfile,
    validate_startable_profile,
    find_model_profile,
    load_model_profile_manifest,
)
from profile_launcher import launcher_env_for_profile  # noqa: E402
from resource_state import infer_owner_from_profile, state_to_api, write_resource_state  # noqa: E402
from glm_runtime_config import glm_runtime_config
from business_diagnostics import log_business_failure  # noqa: E402
from vision_readiness import assess_runtime_readiness  # noqa: E402
from runtime_stop_policy import (  # noqa: E402
    BlueStopMode,
    should_use_noop_stop_for_blue,
    load_blue_stop_mode_from_env,
)


@dataclass(frozen=True)
class ControlConfig:
    token: str
    active_backend: str
    start_cmd: str
    stop_cmd: str
    green_start_cmd: str
    green_stop_cmd: str
    blue_start_cmd: str
    blue_stop_cmd: str
    # blue ランタイムの /stop 解釈: on_demand / keep_warm / always_on（runtime_stop_policy 参照）
    blue_stop_mode: BlueStopMode
    host: str
    port: int
    model_registry_root: str = "/srv/dgx/shared-models/registry"
    active_model_state_path: str = "/srv/dgx/system-prod/state/active-model-profile.json"
    resource_state_path: str = "/srv/dgx/system-prod/state/dgx-resource-state.json"


def load_config_from_env() -> ControlConfig:
    return ControlConfig(
        token=(os.environ.get("LLM_RUNTIME_CONTROL_TOKEN") or "").strip(),
        active_backend=(os.environ.get("ACTIVE_LLM_BACKEND") or "green").strip().lower(),
        start_cmd=(os.environ.get("LLM_RUNTIME_START_CMD") or "").strip(),
        stop_cmd=(os.environ.get("LLM_RUNTIME_STOP_CMD") or "").strip(),
        green_start_cmd=(os.environ.get("GREEN_LLM_RUNTIME_START_CMD") or "").strip(),
        green_stop_cmd=(os.environ.get("GREEN_LLM_RUNTIME_STOP_CMD") or "").strip(),
        blue_start_cmd=(os.environ.get("BLUE_LLM_RUNTIME_START_CMD") or "").strip(),
        blue_stop_cmd=(os.environ.get("BLUE_LLM_RUNTIME_STOP_CMD") or "").strip(),
        blue_stop_mode=load_blue_stop_mode_from_env(),
        model_registry_root=(os.environ.get("DGX_MODEL_REGISTRY_ROOT") or "/srv/dgx/shared-models/registry").strip(),
        active_model_state_path=(
            os.environ.get("DGX_ACTIVE_MODEL_STATE_PATH")
            or "/srv/dgx/system-prod/state/active-model-profile.json"
        ).strip(),
        resource_state_path=(
            os.environ.get("DGX_RESOURCE_STATE_PATH")
            or "/srv/dgx/system-prod/state/dgx-resource-state.json"
        ).strip(),
        host=(os.environ.get("LLM_RUNTIME_LISTEN_HOST") or "127.0.0.1").strip(),
        port=int((os.environ.get("LLM_RUNTIME_LISTEN_PORT") or "39090").strip()),
    )


def require_env(config: ControlConfig) -> None:
    if not config.token:
        print("LLM_RUNTIME_CONTROL_TOKEN is required", file=sys.stderr)
        sys.exit(1)
    if config.active_backend not in {"green", "blue"}:
        print(f"ACTIVE_LLM_BACKEND must be green or blue, got: {config.active_backend}", file=sys.stderr)
        sys.exit(1)
    resolve_command(config, "start")
    resolve_command(config, "stop")
    if single_active_guard_enabled():
        validate_both_backend_stops_configured(
            green_stop_cmd=config.green_stop_cmd,
            blue_stop_cmd=config.blue_stop_cmd,
            legacy_stop_cmd=config.stop_cmd,
        )


class CommandRunner(Protocol):
    def __call__(self, command: str, extra_env: dict[str, str] | None = None) -> None: ...


def run_shell(command: str, extra_env: dict[str, str] | None = None) -> None:
    limit = control_command_timeout()
    if business_ds41f_1214_switch_enabled() and extra_env and 'DGX_BUSINESS_GENERATION' in extra_env:
        limit = max(limit, 240)
    timeout = request_timeout(limit)
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    with subprocess.Popen(["bash", "-lc", command], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True, env=env, start_new_session=True) as process:
        try:
            stdout, stderr = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            # Detached adapter launchers own a separate session and survive this.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            raise
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, command, stdout, stderr)


def resolve_effective_backend(config: ControlConfig) -> tuple[str, str]:
    """
    停止対象 backend を決める。
    active model state があれば実稼働 backend を優先し、無ければ ACTIVE_LLM_BACKEND にフォールバック。
    戻り値: (backend, source) where source is model_profile_state | env_fallback
    """
    state = read_active_model_state(config.active_model_state_path)
    if state is not None and state.backend in {"green", "blue"}:
        return state.backend, "model_profile_state"
    return config.active_backend, "env_fallback"


def resolve_effective_backend_for_stop_force(config: ControlConfig) -> tuple[str, str]:
    """後方互換の別名。"""
    return resolve_effective_backend(config)


def resolve_command(config: ControlConfig, action: str, backend: str | None = None) -> str:
    active_backend = backend or config.active_backend
    if action == "start":
        command = config.green_start_cmd if active_backend == "green" else config.blue_start_cmd
        fallback = config.start_cmd
    elif action in {"stop", "stop-force"}:
        if (
            action == "stop"
            and active_backend == "blue"
            and should_use_noop_stop_for_blue(config.blue_stop_mode)
        ):
            # keep_warm / always_on: 実 stop を掛けず no-op（cold start 回避・常駐相当）
            return ":"
        command = config.green_stop_cmd if active_backend == "green" else config.blue_stop_cmd
        fallback = config.stop_cmd
    else:  # pragma: no cover
        raise ValueError(f"unknown action: {action}")
    resolved = command or fallback
    if not resolved:
        raise SystemExit(
            f"{action} command is required for backend={active_backend} "
            "(set backend-specific command or legacy LLM_RUNTIME_* fallback)"
        )
    return resolved


def read_json_body(handler: BaseHTTPRequestHandler) -> dict[str, object]:
    length = int(handler.headers.get("Content-Length", "0"))
    if length <= 0:
        return {}
    raw = handler.rfile.read(length)
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _string_body_value(body: dict[str, object], key: str) -> str | None:
    value = body.get(key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def resolve_start_profile(
    config: ControlConfig,
    model_profile_id: object,
    reason: str | None,
) -> ModelProfile | None:
    """Resolve an explicit profile or a validated last active business profile.

    Profile-less starts prefer the last profile state, keeping the legacy
    environment fallback if it is unavailable or invalid.  Business restore
    fails closed unless that state still names an available business profile.
    """
    if isinstance(model_profile_id, str) and model_profile_id.strip():
        return validate_startable_profile(config.model_registry_root, model_profile_id.strip())
    if reason != "business-restore":
        try:
            state = read_active_model_state(config.active_model_state_path)
            if state is not None:
                if state.model_profile_id == DS41F_1214_PROFILE and not business_ds41f_1214_switch_enabled():
                    raise BusinessRestoreUnavailableError("business 1214 switch is disabled")
                if state.model_profile_id == BUSINESS_QWEN38_PROFILE_ID and not business_qwen38_switch_enabled():
                    raise BusinessRestoreUnavailableError("business Qwen switch is disabled")
                profile = validate_startable_profile(config.model_registry_root, state.model_profile_id)
                if profile.business_orchestration_eligible and profile.backend == state.backend:
                    return profile
        except BusinessRestoreUnavailableError:
            raise
        except (ModelProfileError, OSError, ValueError):
            pass
        return None

    try:
        state = read_active_model_state(config.active_model_state_path)
        if state is None:
            raise BusinessRestoreUnavailableError("business restore profile state is unavailable")
        profile = validate_startable_profile(config.model_registry_root, state.model_profile_id)
    except BusinessRestoreUnavailableError:
        raise
    except (ModelProfileError, OSError, ValueError) as error:
        raise BusinessRestoreUnavailableError("business restore profile is unavailable") from error
    if not profile.business_orchestration_eligible or profile.backend != state.backend:
        raise BusinessRestoreUnavailableError("business restore profile is not eligible")
    return profile


def write_resource_state_best_effort(
    config: ControlConfig,
    *,
    owner: str,
    status: str,
    action: str,
    reason: str | None,
    profile,
    backend: str | None,
    guarantee_level: str | None,
) -> dict[str, object] | None:
    try:
        state = write_resource_state(
            config.resource_state_path,
            owner=owner,
            status=status,
            action=action,
            reason=reason,
            profile=profile,
            backend=backend,
            guarantee_level=guarantee_level,
        )
    except OSError:
        return None
    return state_to_api(state)


class SelectionConflict(ModelProfileError):
    status_code = 409
    code = "BUSINESS_SELECTION_CONFLICT"


def assert_selection_request(state: dict, body: dict) -> None:
    profile_id = body.get("modelProfileId")
    revision = body.get("selectionRevision")
    if ((profile_id is not None and profile_id != state["selectedBusinessProfileId"])
            or (revision is not None and (type(revision) is not int or revision != state["selectionRevision"]))
            or (body.get("reason") == "keep-warm" and revision is None)):
        raise SelectionConflict("stale or mismatching business selection")


def business_runtime_status(config: ControlConfig, *, inference=False) -> dict:
    from business_tensorfold import runtime_status
    state = business_selection_state(config.active_model_state_path)
    generation = state.get("businessGeneration")
    if (not generation and state["selectedBusinessProfileId"] == GLM_PROFILE
            and state["businessTransition"] == "idle" and state["selectionRevision"] == 0):
        # Legacy GLM has no launch generation. Inspect its real ranks under a
        # stable initial identity; a subsequent start creates a fresh generation.
        generation = "business-glm-initial-0"
    if not isinstance(generation, str) or not generation:
        raise BusinessRestoreUnavailableError("business runtime generation unavailable")
    if state["selectedBusinessProfileId"] == DEEPSEEK_PROFILE:
        result = runtime_status(generation, sharing=(
            os.environ.get("DGX_PRIVATE_SHARED_DEEPSEEK_ENABLED", "") in {"true", "1"}
            and state["businessTransition"] == "ready" and not state.get("businessFailureReason")))
    elif state["selectedBusinessProfileId"] == DS41F_1214_PROFILE:
        from business_ds41f_1214 import runtime_status as ds_status, sharing_enabled
        sharing = (not inference and sharing_enabled() and business_ds41f_1214_switch_enabled()
                   and running_profile_id(state) == DS41F_1214_PROFILE
                   and state.get('activeProfileId', DS41F_1214_PROFILE) == DS41F_1214_PROFILE
                   and state['businessTransition'] == 'ready' and not state.get('businessFailureReason')
                   and not business_draining(config.active_model_state_path))
        result = ds_status(generation, selection_revision=state['selectionRevision'] if sharing else None,
                           ready=inference and state['businessTransition'] == 'ready' and not state.get('businessFailureReason'))
        if (state["businessTransition"] == "loading" and not result["launcherStopped"]
                and not result["failureReason"] and not all(r["running"] for r in result["ranks"])):
            # CP treats a split pair as failed and an idle pair as releasable.
            # Both slots are occupied by this launch. Readiness uses raw ranks.
            for rank in result["ranks"]:
                rank.update(running=True, gpuReleased=False)
    elif state["selectedBusinessProfileId"] == BUSINESS_QWEN38_PROFILE_ID:
        from business_qwen38 import runtime_status as qwen_runtime_status
        profile = find_model_profile(config.model_registry_root, BUSINESS_QWEN38_PROFILE_ID)
        result = qwen_runtime_status(profile, generation, config.active_model_state_path, sharing=(
            os.environ.get('DGX_PRIVATE_SHARED_QWEN38_ENABLED', '') in {'true', '1'}
            and state['businessTransition'] == 'ready' and not state.get('businessFailureReason')))
    else:
        from resource_state import glm_business_runtime
        result = glm_business_runtime(generation)
    result.update(modelProfileId=state["selectedBusinessProfileId"], selectionRevision=state["selectionRevision"])
    if state.get("businessFailureReason"):
        result["failureReason"] = state["businessFailureReason"]
    if business_selection_state(config.active_model_state_path) != state:
        raise SelectionConflict("business runtime changed during inspection")
    return result


def business_active_running(config: ControlConfig) -> bool:
    try:
        value = business_runtime_status(config)
        return value["prepared"] and not value["failureReason"] and all(r["running"] for r in value["ranks"])
    except Exception:
        return False


def capture_qwen_rank_exit(config: ControlConfig, *, state: dict | None = None,
                           profile: ModelProfile | None = None) -> None:
    from business_qwen38 import capture_rank_exit
    try:
        if profile is None or profile.id != BUSINESS_QWEN38_PROFILE_ID:
            if state is None:
                state = json.loads(Path(config.active_model_state_path).read_text(encoding="utf-8"))
            if BUSINESS_QWEN38_PROFILE_ID not in (
                    state.get("selectedBusinessProfileId"), running_profile_id(state)):
                return
            if business_qwen38_switch_enabled():
                profile = find_model_profile(config.model_registry_root, BUSINESS_QWEN38_PROFILE_ID)
            else:
                # An existing Qwen rank may outlive the flag that enables new starts.
                profile = load_model_profile_manifest(
                    Path(config.model_registry_root) / BUSINESS_QWEN38_PROFILE_ID / "manifest.json")
        capture_rank_exit(profile, config.active_model_state_path)
    except Exception:
        pass


def monitor_business_ready(config: ControlConfig, identity: tuple, profile: ModelProfile) -> None:
    # Detached start stays within the existing command timeout. Readiness is
    # fenced by selection + generation and never probes through a loading gateway.
    from business_tensorfold import runtime_status
    from business_qwen38 import capture_rank_exit, runtime_status as qwen_runtime_status, start_rank_startup_logs
    ds1214 = profile.id == DS41F_1214_PROFILE
    model = "system-prod-primary"
    if ds1214:
        from business_ds41f_1214 import BASE_URL, SERVED, require_running
        model = SERVED
    startup_timeout = 65 * 60 if ds1214 else 1200
    deadline = time.monotonic() + startup_timeout
    failure = "business_readiness_timeout"
    last_error = TimeoutError(failure)
    base = (BASE_URL if ds1214 else
            "http://192.168.100.11:8889" if profile.id == DEEPSEEK_PROFILE else
            "http://127.0.0.1:38083" if profile.id == BUSINESS_QWEN38_PROFILE_ID else glm_runtime_config()[2])
    headers = {}
    if profile.id == DEEPSEEK_PROFILE:
        key = os.environ.get("BUSINESS_DEEPSEEK_UPSTREAM_API_KEY", "").strip()
        if not key:
            failure = "business_upstream_key_missing"
            last_error = RuntimeError(failure)
            deadline = 0
        headers["Authorization"] = "Bearer " + key
    rank_exited = False
    stop_rank_logs = None
    log_tails = None
    try:
        while time.monotonic() < deadline:
            previously_exited, rank_exited = rank_exited, False
            try:
                with business_state_lock(config.active_model_state_path, exclusive=False):
                    state = business_selection_state(config.active_model_state_path)
                    if not business_loading_matches(state, identity):
                        return
                    if ds1214:
                        require_running(identity[2], bind=True, selection_revision=identity[1])
                    if profile.id == BUSINESS_QWEN38_PROFILE_ID:
                        # The Qwen monitor is registered only after record_generation succeeds.
                        if stop_rank_logs is None:
                            stop_rank_logs = start_rank_startup_logs(
                                profile, identity, config.active_model_state_path, startup_timeout)
                        status = qwen_runtime_status(profile, identity[2], config.active_model_state_path)
                        rank_exited = any(r["running"] is False for r in status["ranks"])
                        if rank_exited and previously_exited:
                            failure = "business_rank_exited"
                            last_error = RuntimeError(failure)
                            break
                        if rank_exited or not status["prepared"] or status["failureReason"]:
                            raise ValueError("runtime not ready")
                # Probes run without the state lock so /stop-force is not blocked;
                # the selection and generation are checked again before trusting them.
                with urllib.request.urlopen(urllib.request.Request(base + "/v1/models", headers=headers), timeout=8) as response:
                    models = json.load(response)["data"]
                if not any(m.get("id") == model for m in models):
                    raise ValueError("alias mismatch")
                body = {"model": model, "messages": [{"role": "user", "content": "Reply OK."}], "max_tokens": 16, "temperature": 0}
                if profile.id == GLM_PROFILE:
                    body["chat_template_kwargs"] = {"reasoning_effort": "low"}
                elif profile.id == BUSINESS_QWEN38_PROFILE_ID:
                    body["chat_template_kwargs"] = {"enable_thinking": False}
                for vision in ((False, True) if ds1214 else (False,)):
                    if vision:
                        # Synthetic 64x64 black PNG, independent of any user input.
                        png = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAQAAAACCEkxzAAAAD0lEQVR4nGNgGAWjgHwAAAJAAAFZNqEDAAAAAElFTkSuQmCC"
                        body["messages"][0]["content"] = [
                            {"type": "text", "text": "Name the color."},
                            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + png}}]
                    request = urllib.request.Request(base + "/v1/chat/completions", data=json.dumps(body).encode(), headers={**headers, "Content-Type": "application/json"})
                    with urllib.request.urlopen(request, timeout=30) as response:
                        if ds1214 and response.status != 200:
                            raise ValueError("inference probe status")
                        message = json.load(response)["choices"][0]["message"]
                    # The short probe budget can be spent on reasoning alone.
                    fields = ("content", "reasoning_content", "reasoning")
                    if not any(isinstance(message.get(k), str) and message[k].strip() for k in fields):
                        raise ValueError("empty inference probe")
                with business_state_lock(config.active_model_state_path, exclusive=False):
                    state = business_selection_state(config.active_model_state_path)
                    if not business_loading_matches(state, identity):
                        return
                    if ds1214:
                        require_running(identity[2])
                    if profile.id == DEEPSEEK_PROFILE:
                        status = runtime_status(identity[2])
                        if not status["prepared"] or status["failureReason"] or not all(r["running"] for r in status["ranks"]):
                            raise ValueError("runtime not ready")
                    elif profile.id == BUSINESS_QWEN38_PROFILE_ID:
                        status = qwen_runtime_status(profile, identity[2], config.active_model_state_path)
                        if not status["prepared"] or status["failureReason"] or not all(r["running"] for r in status["ranks"]):
                            raise ValueError("runtime not ready")
                with business_state_lock(config.active_model_state_path):
                    state = business_selection_state(config.active_model_state_path)
                    if business_loading_matches(state, identity):
                        if stop_rank_logs is not None:
                            stop_rank_logs()
                            stop_rank_logs = None
                        state["businessTransition"] = "ready"
                        if ds1214:
                            ready_caps, vision_reason = assess_runtime_readiness(profile)
                            state.update(runtimeReadyCapabilities=list(ready_caps),
                                         visionReadyReason=vision_reason)
                        replace_active_payload(config.active_model_state_path, state)
                        write_resource_state_best_effort(config, owner="business", status="ready",
                            action="start", reason=None, profile=profile, backend=profile.backend,
                            guarantee_level="post_only")
                return
            except Exception as exc:
                last_error = exc
                if ds1214 and isinstance(exc, RuntimeError) and str(exc) in {
                        "business_kit_start_failed", "business_runtime_guard_or_listener_mismatch",
                        "business_rank_exited", "business_runtime_generation_mismatch",
                        "business_rank_state_inconsistent", "business_api_listener_closed"}:
                    rank_exited = True
                    if previously_exited:
                        failure = str(exc)
                        break
                time.sleep(5)
    finally:
        if stop_rank_logs is not None:
            log_tails = stop_rank_logs(keep_tail=failure == "business_rank_exited")
    while True:
        try:
            with business_state_lock(config.active_model_state_path):
                state = business_selection_state(config.active_model_state_path)
                if business_loading_matches(state, identity):
                    if ds1214:
                        cleanup_1214_launch(config, identity[2])
                    if failure == "business_rank_exited" and not ds1214:
                        capture_rank_exit(profile, config.active_model_state_path, log_tails=log_tails)
                    state.update(businessTransition="failed", businessFailureReason=failure)
                    replace_active_payload(config.active_model_state_path, state)
                    write_resource_state_best_effort(config, owner="business", status="failed",
                        action="start", reason=failure, profile=profile, backend=profile.backend,
                        guarantee_level="post_only")
                    log_business_failure("readiness", profile.id, identity[2], last_error,
                        secrets=(config.token,), detail=(str(last_error)
                            if not isinstance(last_error, subprocess.SubprocessError) else ""))
            return
        except BusinessLockTimeout:
            time.sleep(1)


_business_monitors: dict[str, tuple[tuple, threading.Thread]] = {}


def cleanup_1214_launch(config, generation):
    from business_ds41f_1214 import stop, worker_marker_path
    try:
        if generation and os.path.lexists(worker_marker_path()):
            stop(generation)
    except (ValueError, RuntimeError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        log_business_failure("cleanup-launch", DS41F_1214_PROFILE, generation, error, secrets=(config.token,))


def recover_business_loading(config: ControlConfig, state: dict) -> dict:
    # Caller holds the lifecycle lock, so a start cannot race registration.
    identity = (state["selectedBusinessProfileId"], state["selectionRevision"], state.get("businessGeneration"))
    monitor = _business_monitors.get(config.active_model_state_path)
    if state["businessTransition"] == "loading" and not (
            monitor and monitor[0] == identity and monitor[1].is_alive()):
        if identity[0] == DS41F_1214_PROFILE:
            cleanup_1214_launch(config, identity[2])
        state.update(businessTransition="failed", businessFailureReason="business_control_restarted")
        replace_active_payload(config.active_model_state_path, state)
    return state


def make_handler(config: ControlConfig, command_runner: CommandRunner = run_shell) -> type[BaseHTTPRequestHandler]:
    if business_switch_enabled():
        while True:
            try:
                with business_state_lock(config.active_model_state_path):
                    try:
                        recover_business_loading(config, business_selection_state(config.active_model_state_path, config.model_registry_root))
                    except BusinessRestoreUnavailableError:
                        # Keep the emergency stop endpoint available for operator recovery.
                        pass
                break
            except BusinessLockTimeout:
                time.sleep(1)

    def run_command(command: str, extra_env: dict[str, str] | None = None) -> None:
        request_timeout(control_command_timeout())
        command_runner(command, extra_env)
        request_timeout(control_command_timeout())

    class Handler(BaseHTTPRequestHandler):
        server_version = "dgx-llm-runtime-control/1.0"

        def _auth_ok(self) -> bool:
            return self.headers.get("X-Runtime-Control-Token", "") == config.token

        def _send_text(self, status: int, body: str) -> None:
            encoded = body.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def _send_json(self, status: int, payload: dict[str, object]) -> None:
            encoded = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_GET(self) -> None:
            if not self._auth_ok():
                self._send_text(401, "unauthorized")
                return
            if self.path == "/system/resource-state" and business_switch_enabled():
                try:
                    self._send_json(200, {"ok": True, "businessRuntime": business_runtime_status(
                        config, inference=self.headers.get("X-Business-Inference") == "1")})
                except Exception:
                    self._send_json(503, {"ok": False, "code": "BUSINESS_RUNTIME_UNAVAILABLE"})
                return
            if self.path == "/healthz":
                self._send_text(200, "ok\n")
                return
            self._send_text(404, "not found")

        def do_POST(self) -> None:
            if not self._auth_ok():
                self._send_text(401, "unauthorized")
                return
            previous_deadline = getattr(_control_request, "deadline", None)
            try:
                if self.path in {"/start", "/stop", "/stop-force"}:
                    _control_request.deadline = time.monotonic() + control_request_budget()
                if business_switch_enabled() and self.path in {"/start", "/stop", "/stop-force"}:
                    self._business_post(read_json_body(self))
                    return
                if self.path == "/start":
                    body = read_json_body(self)
                    model_profile_id = body.get("modelProfileId")
                    reason = _string_body_value(body, "reason")
                    profile = resolve_start_profile(config, model_profile_id, reason)
                    start_backend = config.active_backend
                    if profile is not None:
                        start_backend = profile.backend
                    capture_qwen_rank_exit(config, profile=profile)
                    if single_active_guard_enabled():
                        hard_stop = resolve_hard_stop_for_backend(
                            inactive_backend(start_backend),
                            green_stop_cmd=config.green_stop_cmd,
                            blue_stop_cmd=config.blue_stop_cmd,
                            legacy_stop_cmd=config.stop_cmd,
                        )
                        run_command(hard_stop)
                    start_env = launcher_env_for_profile(profile) if profile is not None else None
                    if start_env:
                        run_command(resolve_command(config, "start", start_backend), start_env)
                    else:
                        run_command(resolve_command(config, "start", start_backend))
                    payload: dict[str, object] = {"ok": True, "action": "start", "backend": start_backend}
                    resource_state = write_resource_state_best_effort(
                        config,
                        owner=infer_owner_from_profile(profile, reason),
                        status="preparing",
                        action="start",
                        reason=reason,
                        profile=profile,
                        backend=start_backend,
                        guarantee_level="post_only",
                    )
                    if resource_state is not None:
                        payload["resourceState"] = resource_state
                    if profile is not None:
                        ready_caps, vision_reason = assess_runtime_readiness(profile, start_env=start_env)
                        state = write_active_model_state(
                            config.active_model_state_path,
                            profile,
                            runtime_ready_capabilities=ready_caps,
                            vision_ready_reason=vision_reason,
                        )
                        payload["modelProfile"] = active_model_state_to_api(state)
                    self._send_json(200, payload)
                    return
                if self.path == "/stop":
                    body = read_json_body(self)
                    reason = _string_body_value(body, "reason")
                    stop_backend, stop_source = resolve_effective_backend(config)
                    command = resolve_command(config, "stop", stop_backend)
                    if command != ":":
                        capture_qwen_rank_exit(config)
                    run_command(command)
                    resource_state = write_resource_state_best_effort(
                        config,
                        owner=infer_owner_from_profile(None, reason),
                        status="released",
                        action="stop",
                        reason=reason,
                        profile=None,
                        backend=stop_backend,
                        guarantee_level="post_only",
                    )
                    payload: dict[str, object] = {
                        "ok": True,
                        "action": "stop",
                        "backend": stop_backend,
                        "backendSource": stop_source,
                    }
                    if resource_state is not None:
                        payload["resourceState"] = resource_state
                    self._send_json(200, payload)
                    return
                if self.path == "/stop-force":
                    body = read_json_body(self)
                    reason = _string_body_value(body, "reason")
                    stop_backend, stop_source = resolve_effective_backend(config)
                    capture_qwen_rank_exit(config)
                    run_command(resolve_command(config, "stop-force", stop_backend))
                    resource_state = write_resource_state_best_effort(
                        config,
                        owner="private",
                        status="released",
                        action="stop-force",
                        reason=reason,
                        profile=None,
                        backend=stop_backend,
                        guarantee_level="post_only",
                    )
                    payload = {
                        "ok": True,
                        "action": "stop-force",
                        "backend": stop_backend,
                        "backendSource": stop_source,
                    }
                    if resource_state is not None:
                        payload["resourceState"] = resource_state
                    self._send_json(200, payload)
                    return
                self._send_text(404, "not found")
            except subprocess.CalledProcessError as exc:
                if business_switch_enabled():
                    self._send_json(503, {"ok": False, "code": "business_runtime_control_failed"})
                    return
                detail = exc.stderr or exc.stdout or str(exc)
                self._send_text(500, detail[:2000])
            except subprocess.TimeoutExpired:
                self._send_json(503, {"ok": False, "code": "business_runtime_control_failed"})
            except BusinessLockTimeout:
                self._send_json(503, {"ok": False, "code": "business_drain_timeout" if self.path == "/stop-force" else "business_state_lock_timeout"})
            except ModelProfileError as exc:
                self._send_json(exc.status_code, {"ok": False, "code": exc.code, "message": str(exc)})
            except Exception as exc:  # pragma: no cover
                self._send_text(500, str(exc))
            finally:
                _control_request.deadline = previous_deadline

        def _business_post(self, body: dict) -> None:
            reason = _string_body_value(body, "reason")
            force = self.path == "/stop-force"
            lock_limit = positive_env_seconds(
                "BUSINESS_FORCE_STOP_DRAIN_SEC" if force else "BUSINESS_STATE_LOCK_TIMEOUT_SEC", 30)
            try:
                lock_timeout = request_timeout(lock_limit)
            except subprocess.TimeoutExpired as exc:
                raise BusinessLockTimeout("business_state_lock_timeout") from exc
            with business_force_drain(config.active_model_state_path, lock_timeout) if force else nullcontext():
                try:
                    lock_timeout = request_timeout(lock_timeout)
                except subprocess.TimeoutExpired as exc:
                    raise BusinessLockTimeout("business_state_lock_timeout") from exc
                with business_state_lock(config.active_model_state_path, timeout=lock_timeout):
                    self._business_post_locked(body, reason)

        def _business_post_locked(self, body: dict, reason: str | None) -> None:
            recovery = False
            try:
                state = business_selection_state(config.active_model_state_path)
            except BusinessRestoreUnavailableError as error:
                if self.path != "/stop-force":
                    raise
                if isinstance(error.__cause__, OSError) and not isinstance(error.__cause__, FileNotFoundError):
                    # Still attempt both stops, but an unreadable selection is
                    # not evidence that its persisted contents need recovery.
                    capture_qwen_rank_exit(config)
                    for stop_backend in ("blue", "green"):
                        try:
                            run_command(resolve_command(config, "stop-force", stop_backend))
                        except Exception as stop_error:
                            log_business_failure("stop-force", None, None, stop_error, secrets=(config.token,))
                    log_business_failure("stop-force", None, None, error.__cause__, secrets=(config.token,))
                    self._send_json(503, {"ok": False, "code": "business_runtime_stop_unverified"})
                    return
                recovery = True
                state = {"modelProfileId": GLM_PROFILE, "selectedBusinessProfileId": GLM_PROFILE,
                         "displayNameJa": "GLM 5.3 Flash", "backend": "blue", "servedAlias": "system-prod-primary",
                         "stateUpdatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                         "runtimeReadyCapabilities": [],
                         "selectionRevision": 0, "businessTransition": "failed",
                         "businessFailureReason": "business_selection_recovery_required"}
            recovery = recovery or state.get("businessFailureReason") == "business_selection_recovery_required"
            if self.path == "/start" and recovery:
                raise BusinessRestoreUnavailableError("business selection recovery required")
            if self.path == "/start":
                state = recover_business_loading(config, state)
            if reason in {"keep-warm", "business-restore"} and not (recovery and self.path == "/stop-force"):
                assert_selection_request(state, body)
            stop_env = None
            if running_profile_id(state) in (DEEPSEEK_PROFILE, DS41F_1214_PROFILE):
                stop_env = {"DGX_BUSINESS_GENERATION": state.get("businessGeneration", "")}
            if self.path != "/start":
                backend, source = ("blue", "recovery") if recovery else resolve_effective_backend(config)
                # Selection never changes on a private stop or recovery stop.
                command = resolve_command(config, self.path[1:], backend)
                withdraw_error = None
                if (running_profile_id(state) == DS41F_1214_PROFILE
                        and state["businessTransition"] == "ready"
                        and (self.path == "/stop-force" or command != ":")):
                    from business_ds41f_1214 import sharing_enabled
                    if sharing_enabled():
                        state["businessTransition"] = "idle"
                        try:
                            replace_active_payload(config.active_model_state_path, state)
                        except Exception as error:
                            # Still attempt the stops; the failed withdrawal is reported below.
                            withdraw_error = error
                try:
                    if self.path == "/stop-force" or command != ":":
                        capture_qwen_rank_exit(config, state=None if recovery else state)
                    if self.path == "/stop-force":
                        # Try both backends even when one stop fails.
                        errors = []
                        for stop_backend in ("blue", "green"):
                            try:
                                run_command(resolve_command(config, "stop-force", stop_backend), stop_env)
                            except Exception as error:
                                errors.append(error)
                        if errors:
                            raise errors[0]
                    else:
                        run_command(command, stop_env)
                    if withdraw_error is not None:
                        raise withdraw_error
                except Exception as exc:
                    if withdraw_error is not None and exc is not withdraw_error:
                        log_business_failure(self.path[1:], state.get("modelProfileId"), state.get("businessGeneration"), withdraw_error, secrets=(config.token,))
                    log_business_failure(self.path[1:], state.get("modelProfileId"), state.get("businessGeneration"), exc, secrets=(config.token,))
                    state.update(businessTransition="failed", businessFailureReason=(
                        "business_selection_recovery_required" if recovery else "business_runtime_stop_unverified"))
                    replace_active_payload(config.active_model_state_path, state)
                    self._send_json(503, {"ok": False, "code": "business_runtime_stop_unverified"})
                    return
                if command != ":" and not recovery:
                    state["businessTransition"] = "idle"
                    if DS41F_1214_PROFILE in (running_profile_id(state), state["selectedBusinessProfileId"]):
                        state.pop("businessFailureReason", None)
                        state.update(runtimeReadyCapabilities=[], visionReadyReason=None)
                        write_resource_state_best_effort(config, owner="business", status="released",
                            action=self.path[1:], reason=None, profile=None, backend=backend, guarantee_level="post_only")
                replace_active_payload(config.active_model_state_path, state)
                self._send_json(200, {"ok": True, "action": self.path[1:], "backend": backend, "backendSource": source})
                return
            requested = _string_body_value(body, "modelProfileId")
            selected = state["selectedBusinessProfileId"]
            profile_id = requested or selected
            profile = validate_startable_profile(config.model_registry_root, profile_id)
            previous_state = state.copy()
            explicit = reason == "business-model-selection"
            if explicit and (profile_id not in BUSINESS_PROFILES or not profile.business_orchestration_eligible):
                raise SelectionConflict("unsupported business profile")
            if profile.business_orchestration_eligible:
                if profile_id not in BUSINESS_PROFILES:
                    raise SelectionConflict("unsupported business profile")
                if not explicit:
                    assert_selection_request(state, body)
                if profile_id == DEEPSEEK_PROFILE:
                    from business_tensorfold import check_prepared
                    try:
                        check_prepared()
                    except RuntimeError as error:
                        raise BusinessRestoreUnavailableError(str(error)) from error
                elif profile_id == BUSINESS_QWEN38_PROFILE_ID:
                    from business_qwen38 import check_prepared as check_qwen_prepared
                    try:
                        check_qwen_prepared(profile)
                    except RuntimeError as error:
                        raise BusinessRestoreUnavailableError(str(error)) from error
                # Duplicate UI clicks and keep-warm do not create a new generation.
                if (profile_id == selected and running_profile_id(state) == selected
                        and (state["businessTransition"] == "loading" or (
                            state["businessTransition"] == "ready" and business_active_running(config)))):
                    self._send_json(200, {"ok": True, "action": "start", "backend": profile.backend})
                    return
                if profile_id == DS41F_1214_PROFILE:
                    from business_ds41f_1214 import asset_digest, check_prepared as check_ds_prepared
                    try:
                        ds_assets = asset_digest(check_ds_prepared(profile))
                    except RuntimeError as error:
                        raise BusinessRestoreUnavailableError(str(error)) from error
                if explicit:
                    state["selectedBusinessProfileId"] = profile_id
                    state["selectionRevision"] += 1
                state["businessTransition"] = "loading"
                state.pop("businessFailureReason", None)
            else:
                if not profile.id.startswith("private_"):
                    raise SelectionConflict("unsupported private profile")
                state["businessTransition"] = "idle"
            replace_active_payload(config.active_model_state_path, state)
            try:
                # Drain has completed under the shared gateway/lifecycle lock.
                # Always stop blue too: all business models share that backend.
                capture_qwen_rank_exit(config, state=previous_state, profile=profile)
                run_command(resolve_command(config, "stop-force", "blue"), stop_env)
                if single_active_guard_enabled():
                    run_command(resolve_command(config, "stop-force", "green"))
                start_env = launcher_env_for_profile(profile)
                if profile.id == DS41F_1214_PROFILE:
                    start_env["DGX_DS41F_1214_ASSETS"] = ds_assets
                if profile.business_orchestration_eligible:
                    # Keep the old marker's generation available for stop-force until stop succeeds.
                    state["businessGeneration"] = uuid.uuid4().hex
                    replace_active_payload(config.active_model_state_path, state)
                    start_env["DGX_BUSINESS_GENERATION"] = state["businessGeneration"]
                run_command(resolve_command(config, "start", profile.backend), start_env)
                if profile.id == BUSINESS_QWEN38_PROFILE_ID:
                    from business_qwen38 import record_generation
                    record_generation(profile, state["businessGeneration"], config.active_model_state_path)
                if profile.id == DS41F_1214_PROFILE:
                    ready_caps, vision_reason = (), None
                else:
                    ready_caps, vision_reason = assess_runtime_readiness(profile, start_env=start_env)
                active = write_active_model_state(config.active_model_state_path, profile,
                    runtime_ready_capabilities=ready_caps, vision_ready_reason=vision_reason)
                write_resource_state_best_effort(config, owner=infer_owner_from_profile(profile, reason),
                    status="preparing", action="start", reason=reason, profile=profile,
                    backend=profile.backend, guarantee_level="post_only")
            except Exception as exc:
                log_business_failure("start", profile.id, state.get("businessGeneration"), exc, secrets=(config.token,))
                if profile.id == DS41F_1214_PROFILE:
                    cleanup_1214_launch(config, state.get("businessGeneration"))
                if profile.id == BUSINESS_QWEN38_PROFILE_ID:
                    capture_qwen_rank_exit(config, profile=profile)
                    try:
                        # The adapter writes the worker marker before either rank starts.
                        # Blue stop removes the local container and the marked worker.
                        run_command(resolve_command(config, "stop-force", "blue"))
                    except Exception as stop_error:
                        log_business_failure("stop-force", profile.id, state.get("businessGeneration"),
                                             stop_error, secrets=(config.token,))
                state = business_selection_state(config.active_model_state_path)
                state.update(businessTransition="failed", businessFailureReason="business_runtime_start_failed")
                replace_active_payload(config.active_model_state_path, state)
                self._send_json(503, {"ok": False, "code": "business_runtime_start_failed"})
                return
            if profile.business_orchestration_eligible:
                identity = (state["selectedBusinessProfileId"], state["selectionRevision"], state["businessGeneration"])
                monitor = threading.Thread(target=monitor_business_ready, args=(config, identity, profile), daemon=True)
                _business_monitors[config.active_model_state_path] = (identity, monitor)
                monitor.start()
            self._send_json(200, {"ok": True, "action": "start", "backend": profile.backend,
                                  "modelProfile": active_model_state_to_api(active)})

        def log_message(self, fmt: str, *args: object) -> None:
            sys.stderr.write("[dgx-llm-runtime-control] " + (fmt % args) + "\n")

    return Handler


def main() -> None:
    config = load_config_from_env()
    require_env(config)
    httpd = ThreadingHTTPServer((config.host, config.port), make_handler(config))
    print(f"[dgx-llm-runtime-control] listening on http://{config.host}:{config.port}", file=sys.stderr)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
