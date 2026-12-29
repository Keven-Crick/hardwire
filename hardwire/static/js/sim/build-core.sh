#!/bin/sh
# Makes a processor core from its C file: sh build-core.sh rv32
# Needs clang and wasm-ld with the target wasm32, for example those of the WASI SDK: CLANG=/path/to/clang sh build-core.sh rv32
set -e
cd "$(dirname "$0")"
"${CLANG:-clang}" --target=wasm32 -O3 -std=c11 -Wall -Wextra -Wno-missing-field-initializers -ffreestanding -mbulk-memory -msign-ext -mnontrapping-fptoint \
  -nostdlib -fvisibility=hidden -Wl,--no-entry -Wl,--export-dynamic -Wl,--export=__heap_base -Wl,--export-table -Wl,--growable-table -Wl,-z,stack-size=8192 -Wl,--strip-all -o "$1.wasm" "$1.c"
ls -l "$1.wasm"
