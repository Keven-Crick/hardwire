#!/bin/sh
# Installs Hardwire on macOS or Linux, for your user only. No sudo.
#
#   sh install.sh          the latest version from GitHub
#   sh install.sh .        this copy of the repository
#
# It uses uv (https://docs.astral.sh/uv/), and installs that first if you don't have it. uv also brings a Python that is new enough.
# To remove Hardwire again: uv tool uninstall hardwire. Your chats and settings stay in ~/.hardwire.
set -eu

get() { if command -v curl > /dev/null; then curl -LsSf "$1"; else wget -qO- "$1"; fi; }     # a new Ubuntu has only wget

main() {
  bin="${XDG_BIN_HOME:-$HOME/.local/bin}"     # where uv puts itself and what it installs
  uv="$(command -v uv || echo "$bin/uv")"
  [ -x "$uv" ] || get https://astral.sh/uv/install.sh | sh
  [ -x "$uv" ] || { echo "  Hardwire needs uv, but there is no $uv. See above." >&2; exit 1; }
  "$uv" tool install --reinstall "${1:-https://github.com/Keven-Crick/hardwire/archive/refs/heads/main.tar.gz}"
  "$uv" tool update-shell || echo "  If a new terminal doesn't find hardwire, put $bin on your PATH."
  printf '\n  Hardwire is installed. Open a new terminal and start it with: hardwire\n  In this one: "%s"\n\n  Optional, to take firmware apart: npm i -g rea-agents\n\n' "$bin/hardwire"
}

main "$@"     # on the last line, so that half a download does nothing
