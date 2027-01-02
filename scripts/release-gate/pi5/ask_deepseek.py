#!/usr/bin/env python3
"""SSH forced command on Pi5 (through sudo): sends one question to DeepSeek and returns the answer.

Root is used only to take the lock and read the token; input and network run as nobody.
"""
from __future__ import annotations

import fcntl
import http.client
import ipaddress
import json
import os
import re
import select
import signal
import stat
import sys
import syslog
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

MAX_REQUEST = 400_000
MAX_FILE = 1024 * 1024
MAX_CONTENT = 2_000_000
MAX_LINE = 1024 * 1024
MODEL = "system-prod-primary"
TAILNET = ipaddress.ip_network("100.64.0.0/10")
# gateway の business 用 DeepSeek の profile ID。ほかのモデルが動いている時は質問を送らない。
DEEPSEEK_PROFILES = ("business_deepseek_v41_flash_tp2", "business_deepseek_v41_flash_1214_tp2")
NOBODY = 65534


class Refused(Exception):
    pass


class Expired(BaseException):
    """全体の時間切れ。通信部品の except に飲まれないよう BaseException にする。"""


def drop_privileges(system=os) -> None:
    if system.geteuid() == 0:
        system.setgroups([])
        system.setgid(NOBODY)
        system.setuid(NOBODY)


def write_log(message: str) -> None:
    syslog.openlog("deepseek-ask")
    syslog.syslog(message)


def connection(host: str, port: int, timeout: float) -> http.client.HTTPConnection:
    # http.client は転送を追わず、環境の proxy も使わない。
    return http.client.HTTPConnection(host, port, timeout=timeout)


@dataclass(frozen=True)
class Sources:
    # root だけが書けるフォルダ。接続先の gateway ファイルを置き、排他にも使う(プログラムを写し直しても変わらない)。
    config_dir: Path = Path("/etc/deepseek-ask")
    # 反映のたびに Vault の鍵が入る、業務 API と同じ鍵のファイル(root 0600)。infrastructure/docker/.env の鍵は古いことがある。
    env_file: Path = Path("/etc/raspi-business-hermes-chat/compose.env")
    connect: Callable[..., http.client.HTTPConnection] = connection
    drop: Callable[[], None] = drop_privileges
    log: Callable[[str], None] = write_log
    total_timeout: float = 310
    read_timeout: float = 130


def lock_entry(directory: Path) -> int:
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        raise Refused("not_configured") from None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise Refused("busy") from None
    return fd


def read_file(path: Path) -> str:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a regular file")
        data = stream.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise ValueError("file too large")
    return data.decode("utf-8")


def read_config(env_file: Path, gateway_file: Path) -> tuple[str, int, str]:
    """Return (host, port, token).

    Only the token comes from the env file. The destination comes from a separate root-owned file.
    """
    try:
        values = {}
        for line in read_file(env_file).split("\n"):
            key, separator, value = line.removesuffix("\r").partition("=")
            if separator:
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                    value = value[1:-1]
                values[key] = value
        url = re.fullmatch(r"http://([0-9.]+):38081/?", read_file(gateway_file).strip())
        token = values["LOCAL_LLM_SHARED_TOKEN"]
        if (url and ipaddress.IPv4Address(url[1]) in TAILNET
                and token and token.isascii() and token.isprintable()):
            return url[1], 38081, token
    except (OSError, ValueError, KeyError):
        pass
    raise Refused("not_configured")


def read_request(fd: int, timeout: float) -> bytes:
    deadline = time.monotonic() + timeout
    chunks, size = [], 0
    while size <= MAX_REQUEST:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise Refused("request_timeout")
        chunk = os.read(fd, MAX_REQUEST + 1 - size)
        if not chunk:
            return b"".join(chunks)
        chunks.append(chunk)
        size += len(chunk)
    raise Refused("request_too_large")


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def check_request(data: bytes) -> dict[str, object]:
    try:
        request = json.loads(data.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Refused("invalid_request") from None
    if (not isinstance(request, dict) or not {"schemaVersion", "prompt"} <= set(request)
            or not set(request) <= {"schemaVersion", "prompt", "system", "maxTokens", "thinking"}):
        raise Refused("invalid_request")
    if type(request["schemaVersion"]) is not int or request["schemaVersion"] != 1:
        raise Refused("unsupported_version")
    request = {"system": "", "maxTokens": 8192, "thinking": False, **request}
    if not (isinstance(request["prompt"], str) and request["prompt"] and isinstance(request["system"], str)
            and type(request["maxTokens"]) is int and 1 <= request["maxTokens"] <= 16384
            and type(request["thinking"]) is bool):
        raise Refused("invalid_request")
    return request


def read_stream(response: http.client.HTTPResponse, parts: list[str], state: dict[str, object]) -> None:
    size = 0
    while line := response.readline(MAX_LINE):
        if not line.endswith(b"\n"):
            return
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            state["complete"] = True
            return
        event = json.loads(data)
        if "error" in event:
            return
        if not event.get("choices"):
            continue
        choice = event["choices"][0]
        text = (choice.get("delta") or {}).get("content")
        if isinstance(text, str):
            size += len(text.encode("utf-8", "replace"))
            if size > MAX_CONTENT:
                state.update(complete=False, finishReason=None)
                return
            parts.append(text)
        if isinstance(choice.get("finish_reason"), str):
            state.update(complete=True, finishReason=choice["finish_reason"][:32])


def expire(signum: int, frame: object) -> None:
    raise Expired


def active_profile(client: http.client.HTTPConnection, token: str) -> tuple[int, object]:
    client.request("GET", "/system/model-profiles", headers={"X-LLM-Token": token})
    response = client.getresponse()
    if response.status != 200:
        return response.status, None
    return 200, json.loads(response.read(MAX_FILE)).get("activeProfileId")


def ask(sources: Sources, config: tuple[str, int, str], request: dict[str, object]) -> dict[str, object]:
    host, port, token = config
    messages = [{"role": "system", "content": request["system"]}] if request["system"] else []
    messages.append({"role": "user", "content": request["prompt"]})
    body = json.dumps({"model": MODEL, "messages": messages, "max_tokens": request["maxTokens"],
                       "temperature": 0.2, "stream": True,
                       "chat_template_kwargs": {"enable_thinking": request["thinking"]}}).encode()
    parts: list[str] = []
    state: dict[str, object] = {"complete": False, "finishReason": None}
    started, status, profile = time.monotonic(), None, None
    previous = signal.signal(signal.SIGALRM, expire)
    try:
        signal.setitimer(signal.ITIMER_REAL, sources.total_timeout)
        client = sources.connect(host, port, sources.read_timeout)
        try:
            status, profile = active_profile(client, token)
        finally:
            client.close()
        if status == 200 and profile not in DEEPSEEK_PROFILES:
            raise Refused("wrong_model")
        if status == 200:
            status = None
            client = sources.connect(host, port, sources.read_timeout)
            client.request("POST", "/v1/chat/completions", body=body,
                           headers={"Content-Type": "application/json", "X-LLM-Token": token})
            response = client.getresponse()
            status = response.status
            if status == 200:
                read_stream(response, parts, state)
            client.close()
    except (Expired, OSError, http.client.HTTPException, ValueError, LookupError, TypeError,
            AttributeError, RecursionError):
        pass  # 例外の文は外へ出さない。受け取れた所までで判断する。
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)
    if status != 200:
        # 鍵や経路の誤りを「長すぎる」と読み違えないように分ける。
        code = {400: "rejected", 413: "rejected", 401: "not_configured", 403: "not_configured",
                404: "not_configured", 429: "busy"}.get(status, "unavailable")
        raise Refused(code)
    content = "".join(parts)
    # 相手が token を返してきても PC へは渡さない(途中で切れた先頭だけの場合も含める)。
    if token[:8] in content or token[:8] in str(state["finishReason"]):
        raise Refused("unsafe_reply")
    if state["complete"] and not content.strip():
        raise Refused("empty")
    if not state["complete"]:
        return {"schemaVersion": 1, "error": "incomplete", "content": content}
    return {"schemaVersion": 1, "content": content, "finishReason": state["finishReason"],
            "seconds": int(time.monotonic() - started)}


def main(argv: list[str], sources: Sources = Sources(), input_fd: int = 0, input_timeout: float = 30) -> int:
    started, asked, lock = time.monotonic(), 0, None
    try:
        if argv:
            raise Refused("command_not_allowed")
        lock = lock_entry(sources.config_dir)
        config = read_config(sources.env_file, sources.config_dir / "gateway")
        sources.drop()
        request = check_request(read_request(input_fd, input_timeout))
        asked = len(request["prompt"]) + len(request["system"])
        reply = ask(sources, config, request)
    except Refused as error:
        reply = {"schemaVersion": 1, "error": str(error)}
    except BaseException:
        reply = {"schemaVersion": 1, "error": "internal_error"}
    try:
        sources.log(f"input={asked} output={len(reply.get('content', ''))} "
                    f"seconds={int(time.monotonic() - started)} result={reply.get('error', 'ok')}")
    except Exception:
        pass  # 記録の失敗で答えを失わない。
    if lock is not None:
        os.close(lock)  # 受け手が読まなくても次の質問を止めないよう、返事を書く前に放す。
    print(json.dumps(reply, separators=(",", ":")), flush=True)
    return 2 if "error" in reply else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
