# AILA backend + worker container.
#
# Multi-stage build:
#   1. node   -- pinned Node.js runtime for the Promptfoo runner
#   2. base   -- Python 3.12-slim with system libs the runtime needs
#                (libmagic for python-magic, libpq for psycopg, build
#                tools for native wheel fallbacks).
#   3. deps   -- installs the package into a venv so the final stage
#                can copy a clean tree without keeping the build chain.
#   4. pentest-deps -- installs Garak and PyRIT into separate virtualenvs
#                and Promptfoo into its pinned pnpm workspace.
#   5. runtime -- minimal image with the main venv, isolated engines, Node,
#                and source. ENTRYPOINT imports deployment CA/Git
#                configuration and drops privileges before invoking aila's
#                typer CLI; CMD is the API server. Override CMD to run a
#                worker (e.g. ``CMD ["worker","-q","vr"]``).
#
# Build:
#   docker build -t aila:7.0.0 .
# Run API:
#   docker run -p 8000:8000 --env-file .env aila:7.0.0
# Run worker (override CMD):
#   docker run --env-file .env aila:7.0.0 worker -q vr
#
# This image does NOT bundle the frontend -- the frontend is a separate
# Vite build served as static assets (use the dedicated frontend
# Dockerfile under frontend/ or serve via a CDN). The API container
# only serves the FastAPI app + workers.

# ── Stage 1: pinned Node runtime for Promptfoo ─────────────────────
ARG NODE_VERSION=22.22.0
ARG PNPM_VERSION=10.30.3
FROM node:${NODE_VERSION}-bookworm-slim AS node-deps
ARG PNPM_VERSION
RUN npm install --global pnpm@${PNPM_VERSION} \
    && npm cache clean --force

# ── Stage 2: base system ────────────────────────────────────────────
FROM python:3.12-slim-bookworm AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# System packages:
#   libmagic1   -- python-magic file-type detection
#   libpq5      -- psycopg connection layer
#   curl, ca-certificates -- runtime HTTP + TLS
#   git, openssh-client -- source/report Git transport
#   gosu, openssl    -- entrypoint privilege drop + trust diagnostics
#   build-essential, libpq-dev, libffi-dev -- for native wheel fallbacks
#                                            (cryptography, argon2-cffi)
RUN apt-get update && apt-get install -y --no-install-recommends \
        libmagic1 \
        libpq5 \
        curl \
        ca-certificates \
        git \
        gosu \
        openssh-client \
        openssl \
        build-essential \
        libpq-dev \
        libffi-dev \
    && rm -rf /var/lib/apt/lists/*

# ── Stage 3: install dependencies into venv ────────────────────────
FROM base AS deps

WORKDIR /build

# Copy only manifests first so dep changes don't bust the source layer.
COPY pyproject.toml README.md ./
COPY src/aila/__init__.py src/aila/__init__.py

# Create a venv so the final stage can copy /opt/venv only -- no build
# artifacts, no pip cache, no setuptools history.
RUN python -m venv /opt/venv \
    && /opt/venv/bin/pip install --upgrade pip wheel setuptools

# Install the package + its dependencies. Editable install would
# require the full source; we install non-editable so the venv is
# fully self-contained.
COPY src/ src/
RUN /opt/venv/bin/pip install ".[server]"

# ── Stage 4: install isolated AI assessment engines ─────────────────
FROM base AS pentest-deps

COPY --from=node-deps /usr/local/ /usr/local/

WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY scripts/install_pentest_frameworks.py ./scripts/
COPY tools/pentest/dependency_policy.json \
     tools/pentest/requirements-garak.txt \
     tools/pentest/requirements-pyrit.txt \
     ./tools/pentest/
COPY tools/promptfoo-runner/package.json ./tools/promptfoo-runner/
RUN python scripts/install_pentest_frameworks.py --framework all

# ── Stage 5: minimal runtime ───────────────────────────────────────
FROM base AS runtime

# Copy the populated main and engine environments. The engine virtualenvs
# stay outside /opt/venv and retain the paths used by runtime_probes.py.
COPY --from=deps /opt/venv /opt/venv
COPY --from=node-deps /usr/local/ /usr/local/
ENV PATH="/opt/venv/bin:$PATH"

# Source tree -- needed because alembic migrations + module entry
# points are loaded by path at startup. Application code remains read-only;
# only the data/report/backup directories and the service user's home are writable.
WORKDIR /app
COPY src/ ./src/
COPY pyproject.toml README.md CHANGELOG.md package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY docs/ ./docs/
COPY scripts/ ./scripts/
COPY infra/ ./infra/
COPY tools/pentest/dependency_policy.json \
     tools/pentest/requirements-garak.txt \
     tools/pentest/requirements-pyrit.txt \
     ./tools/pentest/
COPY --from=pentest-deps /app/.venv/ ./.venv/
COPY --from=pentest-deps /app/node_modules/ ./node_modules/
COPY --from=pentest-deps /app/tools/promptfoo-runner/ ./tools/promptfoo-runner/

RUN groupadd --gid 10001 aila \
    && useradd --uid 10001 --gid aila --create-home --home-dir /home/aila \
        --shell /usr/sbin/nologin aila \
    && mkdir -p /app/data/secrets /app/reports /app/backups /etc/aila/ca \
    && chown -R aila:aila /app/data /app/reports /app/backups \
    && chmod 0755 /app/scripts/docker-entrypoint.sh

# AILA reads PYTHONPATH-aware imports from /app/src.
ENV PYTHONPATH=/app/src

# The entrypoint imports enterprise trust anchors as root, writes persistent
# system Git config, then drops to uid/gid 10001 before invoking the AILA CLI.
USER root

# Default port for the FastAPI app. Override via -p / -P at run time.
EXPOSE 8000

# Healthcheck hits /health. The endpoint returns 200 even when
# downstream subsystems are degraded -- that's the right answer for
# k8s liveness (the container itself is alive). Readiness probes
# should check /health AND parse the JSON body to gate traffic.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/health || exit 1

# ENTRYPOINT imports deployment trust/credential configuration and then runs
# the aila CLI as the unprivileged service user. Override CMD to run a worker:
#   CMD ["worker", "-q", "vr"]
ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8000"]
