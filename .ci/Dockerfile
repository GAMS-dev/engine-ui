FROM ghcr.io/astral-sh/uv:python3.13-trixie-slim

RUN apt-get update && apt-get install --no-install-recommends -y git

COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun

RUN uv pip install --system prek
