FROM node:22-bookworm-slim
ARG PI_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends git python3 python3-venv python3-pip build-essential ca-certificates curl ripgrep fd-find jq unzip && rm -rf /var/lib/apt/lists/* \
    && npm install -g "@earendil-works/pi-coding-agent@${PI_VERSION}" \
    && pi --version
WORKDIR /workspace
