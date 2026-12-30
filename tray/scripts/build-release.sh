#!/bin/sh
# Builds the tray app for the system that this runs on, and puts it into dist/: a .dmg on macOS, for Apple silicon and Intel, or an
# .AppImage and its .zsync file on Linux. Windows has build-release.ps1.
#
# Needs Rust (https://rustup.rs) and Node.js 22, for Tauri's own build program. macOS also needs the Xcode command line tools, and Linux the
# headers of its web view, see below.
set -eu

main() {
  cd "$(dirname "$0")/.."
  case "$(uname -s)" in
    Darwin)
      rustup target add aarch64-apple-darwin x86_64-apple-darwin
      set -- --bundles dmg --target universal-apple-darwin
      ;;
    Linux)
      if [ "${1:-}" = --container ]; then
        if command -v podman >/dev/null; then engine=podman; else engine=docker; fi
        if ! command -v "$engine" >/dev/null; then
          echo "Install Podman or Docker to build in Ubuntu 22.04." >&2
          exit 1
        fi
        mkdir -p dist
        exec "$engine" run --rm --cpus=4 -e CARGO_BUILD_JOBS=4 -v "$PWD:/source:ro" -v "$PWD/dist:/out" \
          docker.io/library/ubuntu:22.04 sh /source/scripts/ubuntu.sh
      fi
      # The icon needs no appindicator, but Tauri's build program doesn't make an .AppImage with a tray icon without it.
      if ! pkg-config --exists webkit2gtk-4.1 librsvg-2.0 ayatana-appindicator3-0.1; then
        echo "Some headers are missing. On Debian and Ubuntu:" >&2
        echo "  sudo apt install build-essential file libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev" >&2
        exit 1
      fi
      # linuxdeploy passes this to appimagetool -u, which also writes the .zsync file.
      arch=$(uname -m)
      if [ "$arch" = x86_64 ]; then arch=amd64; fi
      export LDAI_UPDATE_INFORMATION="gh-releases-zsync|Keven-Crick|hardwire|latest|Hardwire_*_$arch.AppImage.zsync"
      set -- --bundles appimage
      ;;
    *)
      echo "This script is for macOS and Linux." >&2
      exit 1
      ;;
  esac
  target="${CARGO_TARGET_DIR:-target}"
  cargo test --locked
  # Tauri leaves the installers of older versions in its folder.
  rm -rf dist "$target/release/bundle" "$target/universal-apple-darwin/release/bundle"
  npx --yes @tauri-apps/cli@2.13.1 build "$@" -- --locked
  mkdir dist
  find "$target" -path '*/release/bundle/*' \( -name 'Hardwire_*.dmg' -o -name 'Hardwire_*.AppImage' \) -exec cp {} dist/ \;
  cd dist
  if [ -z "$(ls)" ]; then
    echo "The build has left no installer." >&2
    exit 1
  fi
  # zsyncmake writes to Tauri's working directory, not the bundle folder.
  if [ "$(uname -s)" = Linux ]; then
    for image in Hardwire_*.AppImage; do mv "../src-tauri/$image.zsync" .; done
  fi
  if command -v sha256sum > /dev/null; then sha256sum -- *; else shasum -a 256 -- *; fi
}

main "$@"
