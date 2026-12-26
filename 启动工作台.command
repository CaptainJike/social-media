#!/bin/zsh
set -eu
cd "${0:A:h}"
# Finder may not inherit the shell's Node version manager.
export PATH="$HOME/.local/bin:$HOME/.local/share/fnm/aliases/default/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo '缺少 Node.js 22.19+ 或 npm。若已安装 Homebrew，可运行 brew install node uv ffmpeg。'
  exit 1
fi
exec node tools/start.mjs --open
