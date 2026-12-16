FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HUB_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# fastembed (0.8.0 / 0.9.0) caps pillow<13, but the Pillow CVEs are fixed only in 13.0.0.
# Text embedding does not use Pillow; the model warm-up below imports fastembed as a smoke test.
RUN pip install --no-cache-dir "pillow==13.0.0"
RUN python -c "from fastembed import TextEmbedding; TextEmbedding('sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2', cache_dir='/opt/models', threads=2)"
RUN chmod -R a+rX /opt/models
ENV HF_HUB_OFFLINE=1
RUN apt-get update && apt-get install -y --only-upgrade --no-install-recommends \
    login.defs passwd gzip libc6 libc-bin libpcre2-8-0 libsqlite3-0 perl-base libssl3t64 openssl openssl-provider-legacy zlib1g libzstd1 \
    && zlib_version="$(dpkg-query -W -f='${Version}' zlib1g)" \
    && dpkg --compare-versions "$zlib_version" ge '1:1.3.dfsg+really1.3.1-1+deb13u1' \
      || { echo "zlib1g is below the required fixed version: $zlib_version" >&2; exit 1; } \
    && for package in libssl3t64 openssl openssl-provider-legacy; do \
      version="$(dpkg-query -W -f='${Version}' "$package")"; \
      dpkg --compare-versions "$version" ge '3.5.10-1~deb13u1' \
        || { echo "$package remains below the CVE-2026-107494/CVE-2026-124709 fixed version: $version" >&2; exit 1; }; \
    done \
    && for package in libc6 libc-bin; do \
      version="$(dpkg-query -W -f='${Version}' "$package")"; \
      dpkg --compare-versions "$version" ge '2.41-12+deb13u6' \
        || { echo "$package remains below the CVE-2026-136270 fixed version: $version" >&2; exit 1; }; \
    done \
    && rm -rf /var/lib/apt/lists/*
RUN python -m pip uninstall --yes pip setuptools wheel
RUN useradd --uid 10001 --create-home cache && mkdir /data && chown cache:cache /data
COPY server.py sources.py experience.py maintenance.py runtime.py facts.py embedding.py preparation.py .
USER cache
ENTRYPOINT ["python", "server.py", "--host", "0.0.0.0", "--catalogue", "/catalogue/reviewed.json", "--data-dir", "/data", "--model-dir", "/opt/models"]
