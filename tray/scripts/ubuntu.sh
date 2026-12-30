#!/bin/sh
# Inside a clean Ubuntu 22.04 container. Build away from the host's target folder and its libraries.
set -eu
mkdir /build
cd /build
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends build-essential file curl ca-certificates pkg-config patchelf xz-utils zsync \
  libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev libgtk-3-dev libssl-dev

case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "Use a computer with an x86-64 or ARM64 processor." >&2; exit 1 ;;
esac
node=node-v22.24.0-linux-$arch.tar.xz
curl -fsSLO "https://nodejs.org/dist/v22.24.0/$node"
curl -fsSLO https://nodejs.org/dist/v22.24.0/SHASUMS256.txt
awk -v file="$node" '$2 == file' SHASUMS256.txt | sha256sum -c -
tar -xJf "$node" -C /usr/local --strip-components=1
curl -fsSL https://sh.rustup.rs -o rustup.sh
sh rustup.sh -y --profile minimal --default-toolchain 1.101.0
. "$HOME/.cargo/env"

cp -r /source/Cargo.* /source/LICENSE /source/THIRD_PARTY_TRAY.md /source/hardwire-supervisor /source/scripts /source/src-tauri /source/ui .
node --version
rustc --version
ldd --version | head -1
APPIMAGE_EXTRACT_AND_RUN=1 sh scripts/build-release.sh
cp dist/*.AppImage dist/*.AppImage.zsync /out/
