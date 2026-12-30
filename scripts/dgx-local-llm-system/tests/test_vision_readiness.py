import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


MODULE_DIR = Path(__file__).resolve().parents[1]
if str(MODULE_DIR) not in sys.path:
    sys.path.insert(0, str(MODULE_DIR))

from model_profiles import load_model_profile_manifest  # noqa: E402
from vision_readiness import assess_runtime_readiness  # noqa: E402


class VisionReadinessTests(unittest.TestCase):
    def test_blue_declares_vision_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen36_27b_nvfp4",
                        "displayNameJa": "27B",
                        "backend": "blue",
                        "servedAlias": "system-prod-primary",
                        "declaredCapabilities": ["text", "vision"],
                    }
                ),
                encoding="utf-8",
            )
            profile = load_model_profile_manifest(manifest)
            ready, reason = assess_runtime_readiness(profile)
            self.assertEqual(ready, ("text", "vision"))
            self.assertEqual(reason, "blue_native_vlm")

    def test_blue_language_model_only_is_not_vision_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen36_27b_nvfp4",
                        "displayNameJa": "27B",
                        "backend": "blue",
                        "servedAlias": "system-prod-primary",
                        "declaredCapabilities": ["text", "vision"],
                        "runtimeProfile": {"engine": "vllm", "vllm": {"languageModelOnly": True}},
                    }
                ),
                encoding="utf-8",
            )
            profile = load_model_profile_manifest(manifest)
            ready, reason = assess_runtime_readiness(profile)
            self.assertEqual(ready, ("text",))
            self.assertEqual(reason, "blue_language_model_only")

    def test_green_without_mmproj_in_log_is_not_vision_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            log_path = Path(tmp) / "llama-server.log"
            manifest.write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen35_35b_gguf",
                        "displayNameJa": "35B",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "declaredCapabilities": ["text", "vision"],
                        "visionRequiresMmproj": True,
                    }
                ),
                encoding="utf-8",
            )
            profile = load_model_profile_manifest(manifest)
            for content in ("started pid=1\n", "mmproj=  \n", "no_mmproj=1\n"):
                with self.subTest(content=content):
                    log_path.write_text(content, encoding="utf-8")
                    self.assertEqual(
                        assess_runtime_readiness(profile, llama_log_path=str(log_path)),
                        (("text",), "mmproj_missing"),
                    )
            for unavailable in (Path(tmp), Path(tmp) / "missing.log"):
                with self.subTest(path=unavailable):
                    self.assertEqual(
                        assess_runtime_readiness(profile, llama_log_path=str(unavailable)),
                        (("text",), "mmproj_missing"),
                    )

    def test_green_with_mmproj_in_start_env_is_vision_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen35_35b_gguf",
                        "displayNameJa": "35B",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "declaredCapabilities": ["text", "vision"],
                        "visionRequiresMmproj": True,
                    }
                ),
                encoding="utf-8",
            )
            profile = load_model_profile_manifest(manifest)
            ready, reason = assess_runtime_readiness(
                profile,
                start_env={"LLAMA_SERVER_MMPROJ": "/srv/dgx/shared-models/llm/gguf/mmproj-F16.gguf"},
            )
            self.assertEqual(ready, ("text", "vision"))
            self.assertEqual(reason, "mmproj_configured")

    def test_launcher_separates_detected_mmproj_from_unfinished_log_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            log_path = root / "llama-server.log"
            log_path.write_text("unfinished", encoding="utf-8")
            mmproj = root / "mmproj-F16.gguf"
            mmproj.touch()
            subprocess.run(
                ["bash", str(MODULE_DIR / "start-llama-server.sh")],
                env={
                    "PATH": os.environ["PATH"],
                    "LLAMA_SERVER_BIN": "true",
                    "LLAMA_SERVER_MODEL": str(root / "model.gguf"),
                    "LLAMA_SERVER_LOG_PATH": str(log_path),
                    "LLAMA_SERVER_PID_PATH": str(root / "llama-server.pid"),
                },
                check=True,
                capture_output=True,
            )
            self.assertIn(f"mmproj={mmproj}", log_path.read_text(encoding="utf-8").splitlines())

    def test_green_with_mmproj_in_log_is_vision_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            log_path = Path(tmp) / "llama-server.log"
            log_path.write_text("mmproj=/srv/dgx/shared-models/llm/gguf/mmproj-F16.gguf\n", encoding="utf-8")
            manifest.write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen35_35b_gguf",
                        "displayNameJa": "35B",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "declaredCapabilities": ["text", "vision"],
                        "visionRequiresMmproj": True,
                    }
                ),
                encoding="utf-8",
            )
            profile = load_model_profile_manifest(manifest)
            ready, reason = assess_runtime_readiness(profile, llama_log_path=str(log_path))
            self.assertEqual(ready, ("text", "vision"))
            self.assertEqual(reason, "mmproj_detected")


if __name__ == "__main__":
    unittest.main()
