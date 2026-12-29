#!/bin/sh
# Release a version of Hardwire on GitHub.
#
#   scripts/release.sh --dry-run v1.2.3 notes.md      only look whether it could be released
#   scripts/release.sh v1.2.3 notes.md                release it
#
# notes.md says in plain English what is new. Before that, set the version in hardwire/__init__.py, bring README.md and docs/ up to date,
# commit and push. Needs python3, node, git, and gh with your sign-in.
set -eu

stop() { echo "Not released: $1" >&2; exit 1; }

dry=
if [ "${1:-}" = --dry-run ]; then dry=yes; shift; fi
[ $# = 2 ] || stop "usage: scripts/release.sh [--dry-run] vX.Y.Z NOTES.md"
tag=$1
[ -s "$2" ] || stop "$2 is missing or empty."
notes="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
cd "$(dirname "$0")/.."

version="$(python3 -B -c 'import hardwire; print(hardwire.__version__)')"
[ "$tag" = "v$version" ] || stop "hardwire/__init__.py says $version, not $tag."
[ -s README.md ] || stop "README.md is missing or empty."
[ -z "$(git status --porcelain)" ] || stop "some changes are not committed."
git fetch --quiet --tags origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse '@{upstream}')" ] || stop "this commit is not the newest one on GitHub. Push it, or pull."
[ -z "$(git tag --list "$tag")" ] || stop "$tag has been released already."

for test in tests/test_*.py; do echo "== $test"; python3 -B "$test"; done
for test in tests/*.test.mjs tests/test_analog_mna.mjs tests/test_logic.mjs tests/logic-worker.mjs tests/test_kicad.mjs; do echo "== $test"; node "$test"; done

if [ -n "$dry" ]; then echo "All is well. Without --dry-run, $tag would be out now."; exit; fi
git tag --annotate "$tag" --message "Hardwire $version"
git push --quiet origin "$tag"
gh release create "$tag" --verify-tag --title "Hardwire $version" --notes-file "$notes"
