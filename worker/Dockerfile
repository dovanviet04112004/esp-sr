# What the web's jobs run in, without their code (KEHOACH 10.13): Ubuntu 24.04 and its own Python, so that glibc is the
# dev machine's and the bit-exact mirrors build the same shards, with one environment a lock file under /opt/venv.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

# The compiler makes pesq's wheel; pgrep tells make worker-up of a job in hand.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates g++ gcc git libc6-dev make procps python3 python3-dev python3-venv python3-yaml tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.12.7 /uv /usr/local/lib/uv
ENV UV_PYTHON=/usr/bin/python3 UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1

# The largest first: an update of a small lock leaves the gigabytes of ml/ as they are.
WORKDIR /locks
COPY ml/pyproject.toml ml/uv.lock ml/
RUN --mount=type=cache,target=/root/.cache/uv \
    cd ml && UV_PROJECT_ENVIRONMENT=/opt/venv/ml /usr/local/lib/uv sync --frozen --all-extras --no-install-local
COPY host/pyproject.toml host/uv.lock host/
RUN --mount=type=cache,target=/root/.cache/uv \
    cd host && UV_PROJECT_ENVIRONMENT=/opt/venv/host /usr/local/lib/uv sync --frozen --no-install-local
COPY worker/pyproject.toml worker/uv.lock worker/
RUN --mount=type=cache,target=/root/.cache/uv \
    cd worker && UV_PROJECT_ENVIRONMENT=/opt/venv/worker /usr/local/lib/uv sync --frozen --no-dev --no-install-local
RUN sha256sum ml/uv.lock host/uv.lock worker/uv.lock > /opt/locks.sha256

# tools/ and its tests run on the system's Python; after the environments, which a package more here leaves as they are.
RUN apt-get update && apt-get install -y --no-install-recommends python3-jsonschema && rm -rf /var/lib/apt/lists/*

COPY worker/uv.sh /usr/local/bin/uv
# uv runs what is here and fetches nothing; ONNX Runtime reports its use to its maker unless told not to.
ENV UV_NO_SYNC=1 UV_OFFLINE=1 UV_FROZEN=1 HOME=/tmp LANG=C.UTF-8 ORT_DISABLE_TELEMETRY=1 WORKER_LOCKS=/opt/locks.sha256
CMD ["/opt/venv/worker/bin/python", "-m", "srworker"]
