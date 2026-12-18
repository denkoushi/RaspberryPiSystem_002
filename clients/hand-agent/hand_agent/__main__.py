import os

import uvicorn

from .config import AgentConfig
from .main import Stream, create_app

config = AgentConfig.load()
uvicorn.run(create_app(config, Stream(config)), host=config.rest_host, port=config.rest_port,
            log_level=os.getenv("LOG_LEVEL", "info").lower(), ws_per_message_deflate=False)
