from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv


def normalize_origin(value: str) -> str:
    origin = urlsplit(value.strip().rstrip("/"))
    if (
        origin.scheme not in {"http", "https"}
        or not origin.hostname
        or origin.username is not None
        or origin.password is not None
        or origin.path
        or origin.query
        or origin.fragment
        or any(char.isspace() for char in value)
    ):
        raise ValueError("Expected an HTTP(S) origin")
    host = origin.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    port = origin.port
    suffix = f":{port}" if port is not None and port != {"http": 80, "https": 443}[origin.scheme] else ""
    return f"{origin.scheme}://{host}{suffix}"


@dataclass(frozen=True)
class AgentConfig:
    rest_host: str
    rest_port: int
    device: str
    model_dir: Path
    model: str
    threads: int
    allowed_origins: tuple[str, ...]

    @classmethod
    def load(cls) -> AgentConfig:
        load_dotenv()
        model = os.getenv("HAND_AGENT_MODEL", "lite")
        threads = int(os.getenv("HAND_AGENT_THREADS", "2"))
        if model not in ("lite", "full") or threads < 1:
            raise ValueError("Expected lite/full and a positive thread count")
        return cls(
            os.getenv("REST_HOST", "127.0.0.1"),
            int(os.getenv("REST_PORT", "7074")),
            os.getenv("CAMERA_DEVICE", "auto"),
            Path(os.getenv("HAND_AGENT_MODEL_DIR", "/opt/models")),
            model, threads,
            tuple(normalize_origin(v.strip()) for v in os.getenv("ALLOWED_ORIGINS", "").split(",") if v.strip()),
        )
