#!/bin/bash
# Builds the programs for test_wifi_espnow.mjs. Run it in the root of the repository, with arduino-cli and version 3.3.11 or 4.0.0 of its core esp32:esp32.
set -eu
out=${1:?pass an output directory}
for chip in esp32 esp32s3 esp32c3; do
  for sk in wifi apwifi now ble; do
    if [[ "$sk" == ble && "$chip" != esp32 ]]; then continue; fi
    arduino-cli compile --jobs 3 --fqbn esp32:esp32:$chip --output-dir "$out/$chip/$sk" "tests/radio/$sk"
  done
done
