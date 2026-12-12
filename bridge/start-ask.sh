#!/bin/sh
# Play Lists 문답 브릿지 시작 (Linux/VM 용). 이미 떠 있으면 그대로 둔다.
set -eu
cd "$(dirname "$0")/.."
mkdir -p .runtime

if curl -s -m 2 http://127.0.0.1:1457/health 2>/dev/null | grep -q japis-music-ask-bridge; then
  echo "Play Lists 문답 브릿지가 이미 실행 중입니다."
  exit 0
fi

# npm 으로 설치한 최신 Codex 가 있으면 그걸 쓴다 (jadenainews start-news.sh 와 같은 규칙).
if [ -z "${JADEN_CODEX_BIN:-}" ] && [ -x "$HOME/.local/codex/bin/codex" ]; then
  JADEN_CODEX_BIN="$HOME/.local/codex/bin/codex"
  export JADEN_CODEX_BIN
fi

nohup node bridge/ask-bridge.mjs >> .runtime/ask-bridge.log 2>&1 &
echo "Play Lists 문답 브릿지를 시작했습니다. PID: $!"
echo "로그: .runtime/ask-bridge.log"
