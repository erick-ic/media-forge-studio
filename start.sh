#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="${PYTHON_BIN:-python3}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

for command in "$PYTHON_BIN" node npm ffmpeg ffprobe; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "缺少依赖：$command" >&2
    exit 1
  fi
done

if ! "$PYTHON_BIN" -c 'import sys; assert sys.version_info >= (3, 11)' >/dev/null 2>&1; then
  echo "需要 Python 3.11 或更高版本" >&2
  exit 1
fi

if [[ ! -x .venv/bin/python ]]; then
  "$PYTHON_BIN" -m venv .venv
fi

.venv/bin/python -m pip install -e . --quiet

if [[ ! -d frontend/node_modules ]]; then
  npm --prefix frontend install --no-audit --no-fund
fi
npm --prefix frontend run build

URL="http://${HOST}:${PORT}"
SERVER_PID=""
BROWSER_PID=""

cleanup() {
  trap - INT TERM EXIT
  if [[ -n "$BROWSER_PID" ]] && kill -0 "$BROWSER_PID" 2>/dev/null; then
    kill -TERM "$BROWSER_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "正在停止 media-forge-studio..."
    kill -TERM "$SERVER_PID" 2>/dev/null || true
  fi
  if [[ -n "$BROWSER_PID" ]]; then
    wait "$BROWSER_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]]; then
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

echo "media-forge-studio 正在启动：${URL}"
echo "按 Ctrl+C 停止服务"
.venv/bin/python -m uvicorn backend.main:app --host "$HOST" --port "$PORT" &
SERVER_PID=$!

if [[ "${OPEN_BROWSER:-1}" == "1" ]] && command -v open >/dev/null 2>&1; then
  (sleep 2; open "$URL" >/dev/null 2>&1 || true) &
  BROWSER_PID=$!
fi

wait "$SERVER_PID"
