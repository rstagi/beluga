#!/bin/sh
# Run tests on Linux, here, in Docker (node:24-bookworm): this checkout mounted at /work, its Linux
# node_modules kept in a named volume (installed again only when package-lock.json changes).
#
#   scripts/linux-test.sh                                   your computers' tests, a real headless Beluga's among them (BLG-783)
#   scripts/linux-test.sh tests/some.test.ts tests/other    any vitest files or folders
#   scripts/linux-test.sh --ubuntu                          Get Ready for real on a fresh Ubuntu, a user without sudo (BLG-842)
#   scripts/linux-test.sh --models                          a paired computer's Ollama on this side, Claude Code answering from it (BLG-1532)
#   scripts/linux-test.sh --ssh                             ssh and scp to a paired computer through Beluga, sshd on 127.0.0.1 only (BLG-1531)
#
# BELUGA_LINUX_VOLUME picks another volume (default beluga-linux-test-nm).
set -eu

cd "$(dirname "$0")/.."
volume="${BELUGA_LINUX_VOLUME:-beluga-linux-test-nm}"

# --ubuntu: Get Ready for real (BLG-842) on a fresh Ubuntu 24.04, as a user without sudo: only git,
# curl and the Node that runs the tests (24, copied in; the project asks for another). Uses the
# node_modules the default run installs (run that once first).
if [ "${1:-}" = "--ubuntu" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/ready-real.test.ts
  docker build -q -t beluga-ready-ubuntu - >/dev/null <<'DOCKERFILE'
FROM node:24-bookworm-slim AS node
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN useradd -m kay
DOCKERFILE
  exec docker run --rm \
    -v "$PWD":/work \
    -v "$volume":/work/node_modules:ro \
    -w /work \
    --user kay \
    -e CI=1 \
    -e BELUGA_READY_REAL=1 \
    beluga-ready-ubuntu \
    sh -c 'echo "$(. /etc/os-release && echo "$PRETTY_NAME"), $(id -un) (sudo: $(command -v sudo || echo none)), node $(node -v)"; node node_modules/vitest/vitest.mjs run --configLoader=runner "$@"' sh "$@"
fi

# --models: the test's container and an Ollama beside it in the same network namespace, so Ollama is
# on the computer's own 127.0.0.1:11434 (no port published). OLLAMA_TEST_MODEL picks the model (pulled
# once into the beluga-ollama-models volume). Uses the node_modules the default run installs.
if [ "${1:-}" = "--models" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/models-real.test.ts
  model="${OLLAMA_TEST_MODEL:-qwen2.5:0.5b}"
  box="beluga-models-test-$$"
  trap 'docker rm -f "$box" "$box-ollama" >/dev/null 2>&1 || true' EXIT
  docker run -d --name "$box" -v "$PWD":/work -v "$volume":/work/node_modules -w /work -e CI=1 -e KLAUD_TEST_SLOTS=1 \
    -e MODELS_REAL_TEST=1 -e OLLAMA_TEST_MODEL="$model" ${BELUGA_TEST_ENV:-} node:24-bookworm sleep infinity >/dev/null
  docker run -d --name "$box-ollama" --network "container:$box" -v beluga-ollama-models:/root/.ollama -e OLLAMA_CONTEXT_LENGTH=32768 ollama/ollama >/dev/null
  until docker exec "$box-ollama" ollama list >/dev/null 2>&1; do sleep 1; done
  docker exec "$box-ollama" ollama pull "$model" >/dev/null
  # LOCAL_AGENTS=1: Codex and OpenCode installed there too, for tests/machines/local-agents-real.test.ts (BLG-1533).
  if [ "${LOCAL_AGENTS:-}" = "1" ]; then
    [ "$1" != tests/machines/models-real.test.ts ] || set -- tests/machines/local-agents-real.test.ts
    docker exec "$box" sh -c 'npm i -g --silent @openai/codex opencode-ai >/dev/null 2>&1 && echo "codex $(codex --version), opencode $(opencode --version)"'
  fi
  docker exec -e LOCAL_AGENTS_REAL_TEST="${LOCAL_AGENTS:-}" "$box" sh -c 'echo "Linux $(uname -r), node $(node -v), Ollama $(curl -s 127.0.0.1:11434/api/version)"; npx vitest run "$@"' sh "$@"
  exit $?
fi

# --ssh: openssh in the container, its sshd on 127.0.0.1 only (no port opened), then the real ssh test.
ssh_setup=':'
if [ "${1:-}" = "--ssh" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/ssh-real.test.ts
  ssh_setup='apt-get update -qq >/dev/null && apt-get install -y -qq openssh-server openssh-client >/dev/null && ssh-keygen -A >/dev/null && mkdir -p /run/sshd && /usr/sbin/sshd -o ListenAddress=127.0.0.1 && export SSH_REAL_TEST=1'
fi

[ "$#" -gt 0 ] || set -- tests/machines/ tests/machines- tests/machine-

exec docker run --rm \
  -v "$PWD":/work \
  -v "$volume":/work/node_modules \
  -w /work \
  -e CI=1 \
  -e KLAUD_TEST_SLOTS=1 \
  -e SSH_SETUP="$ssh_setup" \
  node:24-bookworm \
  sh -c '
    set -e
    eval "$SSH_SETUP"
    want=$(sha256sum package-lock.json | cut -c1-64)
    if [ "$(cat node_modules/.lock-sha 2>/dev/null)" != "$want" ]; then
      echo "Installing Linux node_modules (once per package-lock.json)…"
      find node_modules -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
      npm ci --no-audit --no-fund --loglevel=error
      echo "$want" > node_modules/.lock-sha
    fi
    echo "Linux $(uname -r), node $(node -v)"
    npx vitest run "$@"
  ' sh "$@"
