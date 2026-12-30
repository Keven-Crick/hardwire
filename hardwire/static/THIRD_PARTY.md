# What Hardwire contains from others

Hardwire itself is under the MIT License. These parts are not ours and keep their own licences.

| What | Version | Where | Licence |
|---|---|---|---|
| [avr8js](https://github.com/wokwi/avr8js), Uri Shaked | 0.21.2 | `hardwire/static/vendor/avr8js.js` | [MIT](vendor/avr8js.LICENSE) |
| [rp2350js](https://github.com/c1570/rp2350js), Uri Shaked and c1570, without its Arm processors | 52901bd1cb | `hardwire/static/vendor/rp2350js.js` | [MIT](vendor/rp2350js.LICENSE) |
| [Boot ROM of the RP2350](https://github.com/raspberrypi/pico-bootrom-rp2350), Copyright (c) 2020 Raspberry Pi (Trading) Ltd. | A3 | in `hardwire/static/vendor/rp2350js.js` | [BSD-3-Clause](licenses/raspberry-pi.txt) |
| [Boot ROMs of the ESP32 and ESP32-C3](https://github.com/espressif/esp-rom-elfs), revision 3, and the ESP32-S3 and ESP32-C6, revision 0, Copyright Espressif Systems (Shanghai) Co. Ltd. | 20260528 | `hardwire/static/vendor/rom/` | [Apache-2.0](licenses/Apache-2.0.txt), and those of [the software in it](licenses/esp-rom.txt) |
| Correction of the ADC of the ESP32-C3, C6 and S3, the factors in `curve_fitting_coefficients.c` of [ESP-IDF](https://github.com/espressif/esp-idf), Copyright 2019-2023 Espressif Systems (Shanghai) CO LTD | 5.5 | `hardwire/static/js/sim/esp32/chips.js` | [Apache-2.0](licenses/Apache-2.0.txt) |
| [three.js](https://github.com/mrdoob/three.js) | 0.188.0 | `hardwire/static/vendor/three.js` | [MIT](vendor/three.LICENSE) |
| [Inter](https://github.com/rsms/inter) | Fontsource 6.0.1 | `hardwire/static/vendor/fonts/inter.woff2` | [OFL 1.1](vendor/fonts/inter.LICENSE) |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) | Fontsource 6.0.1; its lines and blocks from 2.305 | `hardwire/static/vendor/fonts/jetbrains-mono.woff2`, `jetbrains-mono-lines.woff2` | [OFL 1.1](vendor/fonts/jetbrains-mono.LICENSE) |
| [Lucide](https://lucide.dev) icons | 1.96.0 | `hardwire/static/js/icons.js` | [ISC, and MIT for those from Feather](licenses/lucide.txt) |
| [LobeHub Icons](https://github.com/lobehub/lobe-icons), the marks of the AI providers | 1.107.0 | `hardwire/static/js/icons.js` | [MIT](licenses/lobehub-icons.txt) |

The marks of the providers belong to their owners. They only say which provider a chat uses.

## Photos

`examples/what-i-own/pile/IMG_4468.jpg` is the photo [Microcontroller collection](https://commons.wikimedia.org/wiki/File:Microcontroller_collection.jpg) by
Kleinesfilmröllchen, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), scaled down. `docs/parts.png` shows it, even smaller, and also
[USB-C cable 2017 A](https://commons.wikimedia.org/wiki/File:USB-C_cable_2017_A.jpg) by Fructibus, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
`examples/what-i-own/pile-in-the-film/IMG_2291.jpg` is [Arduino Uno Kit](https://www.flickr.com/photos/redcctshirt/10192467575/) by redcctshirt,
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). None of these is part of the installed program.

## Register descriptions

The files in `hardwire/registers/` were made from the chip makers' own description files. We shortened them, changed their form and corrected
some errors. Each file names its exact source, its version and every correction.

| Chip | From | Licence |
|---|---|---|
| ESP32, S3, C3, C6 | [espressif/svd](https://github.com/espressif/svd), Copyright Espressif Systems (Shanghai) PTE LTD | [Apache-2.0](licenses/Apache-2.0.txt) |
| ESP32-C2, C5, C61, H2, H4, P4, S31 | the headers of [ESP-IDF](https://github.com/espressif/esp-idf) 6.1.1, Copyright Espressif Systems (Shanghai) CO LTD; the list of blocks from [esp-pacs](https://github.com/esp-rs/esp-pacs), Copyright 2022 esp-rs | [Apache-2.0](licenses/Apache-2.0.txt) |
| STM32F4 | STM32F407.svd, Copyright (c) 2024 STMicroelectronics | [Apache-2.0](licenses/Apache-2.0.txt) |
| ATmega328P, ATmega2560, ATmega32U4 | ATmega_DFP device pack, Copyright Microchip Technology Inc. | [Apache-2.0](licenses/Apache-2.0.txt) |
| RP2040, RP2350 | [pico-sdk](https://github.com/raspberrypi/pico-sdk), Copyright (c) 2021, 2024 Raspberry Pi Ltd. | [BSD-3-Clause](licenses/raspberry-pi.txt) |
| CH32X035 | [ch32-data](https://github.com/ch32-rs/ch32-data), Copyright (c) 2023 Andelf | [MIT](licenses/ch32-data.txt) |
| nRF52840 | [nrfx](https://github.com/nordicsemi/nrfx), Copyright (c) 2010 - 2026 Nordic Semiconductor ASA | [BSD-3-Clause](licenses/nordic.txt) |

## Not included

- The boot ROM of the RP2040. Its licence allows the floating-point code only on a real RP2040 or under the GPLv2. Hardwire gets it from
  Raspberry Pi's own release the first time that you use a virtual Pico, and keeps it in your data folder.
- The programs that Hardwire starts, such as arduino-cli, esptool, QEMU, Renode, [REA](https://github.com/morluto/rea), [Sculta](https://github.com/wrong-nebula/sculta) and
  the agents. You install those yourself, and each has its own licence.

Arduino, ESP32, Raspberry Pi, STM32 and the other names of boards and chips belong to their owners. Hardwire is not connected with them.

## Virtual Wi-Fi

Radio, access point, guest, DHCP and DNS ported from [mikroverk/esp32sim, commit 60e94fc](https://github.com/mikroverk/esp32sim/tree/60e94fc) in `hardwire/static/js/sim/esp32/wifi.js` and `hardwire/static/js/sim/wifi/`. Original license:

```
MIT License

Copyright (c) 2026 Joakim Eriksson (@joakimeriksson), Alice (@aliceisjustplaying) and Mattia Fiumara (@mfiumara)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Sculta (optional, not bundled)

[Sculta](https://github.com/wrong-nebula/sculta) is a separate program. [MIT license since v0.6.0](https://github.com/wrong-nebula/sculta/blob/v0.6.0/LICENSE).
Copyright (c) 2026 wrong-nebula and Sculta contributors.
