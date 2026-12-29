# Hardwire

An AI agent, your microcontroller boards and virtual boards, in one page on your own computer.

<img src="docs/hardwire.gif" width="100%" alt="Four small plant monitors in clear cases on a dark table, built by Codex, Claude, Antigravity and Grok Build from one sentence each. Their faces are happy, then all of them get thirsty.">

<sub>Four builds as Hardwire shows them, put together on one table for the [launch film](docs/FILM.md). On their displays runs the real firmware, on virtual boards. [How they came about](#one-sentence-three-models)</sub>

**Hardwire is an alpha.** The [status table](docs/ARCHITECTURE.md#status) says what has been tried so far. Other things may break, and feedback is welcome so we
can fix all the broken shit: [open an issue](https://github.com/Keven-Crick/hardwire/issues).

Say what the board should do. The agent writes the firmware, builds it, puts it on the board, reads the serial output, looks at the screen, and
goes on until it works. You see every step, and the buttons on the page do the same things by hand. If you have no board, it works on a virtual
one that runs the same firmware image.

It builds from the parts that you own: toss it your orders, receipts and photos, and it knows what is in your drawers. The parts and their wires are
there in 3D. While a virtual board runs, you can measure in that picture: the volts at a wire, and the milliamps through an LED, with a warning if that is
too much. There is a build guide to print, and a case that fits itself around the parts and opens in the slicer of your 3D printer.

## Build from what you own

![The chat with two photos and three files, and what the user wrote: "Here's everything I have lying around: an order, the list of my boxes, a mail, a receipt and a photo of my boards." Beside it, the Hardware Explorer with the 33 entries that came out of them, and pictures of these.](docs/parts.png)

Toss everything you have about your parts into the chat, all at once: an order as a PDF, the spreadsheet of your drawers, a mail from the shop, a photo of a
receipt, a photo of the boards on your desk, and what you remember. The agent sorts it into the **Hardware Explorer**: what it is, how many there are,
which box it's in, and what is broken. Hardwire looks up a photo of each part, and has pictures of its own for the most common ones.

From then on, every new agent knows that you own parts, and where to look. Say "make me something fun for the kitchen", and it plans with what is in your
drawers. The build guide shows each part and marks those that you have, and what is missing becomes a shopping list.

In a test, GPT-6.2 Sol took five files and one sentence and entered 32 kinds of parts in a minute, every number right. (The picture says 33, because one of
the two distance sensors is broken and has an entry of its own.) From these it built a small night sky for the desk. A new agent, which had never seen the
files, made an egg timer for the kitchen. Neither needed anything that wasn't there.
The files and both builds are in [examples/what-i-own](examples/what-i-own), together with the pile from the launch film, so you can toss them in yourself.

It reads PDF, Excel, Numbers, Word, CSV, web pages, mails and text. You don't need an agent for that: drop a file on the Explorer and tick what is right.
Photos and scans need an agent that can see. You can search your parts (`oled i2c`, `box 3`), print them, or save them as CSV, Markdown or a web page.

<sub>The shops and orders in the picture are made up. The photo of the boards is by [Kleinesfilmröllchen](https://commons.wikimedia.org/wiki/File:Microcontroller_collection.jpg),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the one of the cable by [Fructibus](https://commons.wikimedia.org/wiki/File:USB-C_cable_2017_A.jpg),
[CC0](https://creativecommons.org/publicdomain/zero/1.0/), both scaled down. The other parts show pictures that come with Hardwire.</sub>

## One sentence, three models

![Three displays side by side, each with a plant that needs water. GPT-6.2 Sol: a small potted sprout with drooping leaves, "I'm thirsty! Water me, please." Claude Opus 5.6: a flower pot with a sad face, a tear and brown leaves, "Water me!" Gemini 4 Neon: a round face in tears with a sprout on its head, "WATER ME! 4%".](docs/three-plants.png)

Three AI models got the same vague sentence: "I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty." Each of them chose
its parts, planned the wires, wrote the program and tried it on a virtual XIAO ESP32-S3, in two and a half to seven minutes. After one more message it also ran
on a real board with another display, three to seven minutes later.

| | It built | When the soil gets dry |
|---|---|---|
| **GPT-6.2 Sol,** in Codex | Sprout Scout, a potted sprout on a small colour display | Its leaves droop, and it says "I'm thirsty!" |
| **Claude Opus 5.6** | Plant buddy, a sprout on a round display. A button shows how much water is left | Its leaves turn brown, it sheds a tear, and it plays a sad little tune every two hours |
| **Gemini 4 Neon,** in Antigravity | Sprout, a round face with a plant on its head. A button pets it | It cries "WATER ME!" and chirps every 15 seconds, until you pet it |

The fourth one in the picture at the top came a day later. **Grok 4.7,** in Grok Build, got the same sentence and built a flower pot with a face, in six minutes. It
has only been on the virtual board so far.

They look at what they make. Opus took a screenshot of its thirsty sprout and wrote: "The sad face works, but the wilted leaves look like a walnut. I'll make
them hang properly."

<img src="docs/walnut.png" width="500" alt="Two round displays with the same sad flower pot. On the left, its leaves are a brown lump that looks like a walnut. On the right, two brown leaves hang from a stem.">

The real board had no soil sensor yet, and none of them made up a reading: each shows a demo or a message that says so. But Sol's can't use a sensor there at
all, and Neon's has to be told by a tap that there is one now. Nobody has put one into real soil yet. The programs, the wiring plans, the times and the
mistakes are in [examples/thirsty-plant](examples/thirsty-plant). These are single runs, and Sol had already
tried it once on an earlier version of Hardwire, so they don't tell you which model is better.

## Install

macOS and Linux:

```sh
curl -LsSf https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.sh | sh
```

If there is no `curl`, as on a new Ubuntu: `wget -qO- https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.sh | sh`

Windows, in PowerShell:

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.ps1 | iex"
```

Open a new terminal and start it. It opens in your browser.

```sh
hardwire
```

Everything goes into your home folder, without `sudo`. When there is a newer version, a button in the page installs it, and so does `hardwire update` in a
terminal. `uv tool uninstall hardwire` removes it, and your chats and settings stay in `~/.hardwire`.

With Python 3.11 or later you can also run it from a copy of this repository, without installing anything: `python3 -m hardwire`. On Windows, USB ports then
need `python -m pip install pyserial`.

### Or from the tray, on Linux

If you'd rather not use a terminal, there is also a small app for Linux: an icon that installs Hardwire, starts it, opens it in your browser, keeps it up to date
and ends it. Before it ends Hardwire it asks, so it doesn't cut a flash in half. Get the `.AppImage` from the
[page of the latest release](https://github.com/Keven-Crick/hardwire/releases/latest), the one with `amd64` for a PC or the one with `aarch64` for ARM. Allow it to
run, in the properties of the file or with `chmod +x`, and open it.

macOS and Windows have no ready-made app: there the command above is the way. The source of the app is in [tray/](tray). The compiler accepts it for both systems, but
nobody has tried it there yet.

### Or let an agent do it

Paste this into any agent that can use a terminal on your computer. It installs Hardwire, looks at your boards, and gets the programs they need.

```text
Install and set up Hardwire on this computer for me.
Read https://raw.githubusercontent.com/Keven-Crick/hardwire/main/SETUP_WITH_AGENT.md and follow it.
```

### What to ask for

A sentence is enough, as you can see [above](#one-sentence-three-models). If you know what you want, say it.
[examples/pocket-synth](examples/pocket-synth) is what Codex made from one request, in four and a half minutes: a synthesizer on a virtual Pico 2, with a
knob, a button, the wave on a small display, and a case to print. You can hear it in the page. The request is in there too.

For a start without any hardware there are [six small projects](examples/README.md), each with its sentence, its wiring plan and its program: a snake game, a
Morse trainer, a drawing toy and more.

## What you need

**An agent.** One of these:

| | |
|---|---|
| A program you already use | Codex, Antigravity, Grok Build or Claude, with its own sign-in |
| An API key | OpenAI, Anthropic, Google, xAI or OpenRouter |
| A model on your computer | Ollama, LM Studio, or any server that speaks the OpenAI format. Give it a context of 32,000 tokens or more: without a graphics card, Ollama starts with 4,096 |

**To try it for free,** take one of these. You enter a key under *Settings*, in the list of agents.

- **Google Gemini:** make a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Google's [price list](https://ai.google.dev/gemini-api/docs/pricing)
  says which models are free and which aren't, so choose one of the free ones. In return, Google may use what you send to improve its products, and people may read it.
- **OpenRouter:** make a key at [openrouter.ai/keys](https://openrouter.ai/keys). The models with `(free)` in their name are at the top of the list. They answer 20 requests a
  minute and 50 a day, or 1,000 a day once you have bought credits for 10 dollars. Every step of an agent is a request. Some of these providers train on what you send.
- **A model on your computer,** in Ollama or LM Studio: no key, no limit, and nothing you write leaves your computer. It has to be one that can use tools.

Codex and Claude also need a small adapter between them and Hardwire. It comes from npm and needs [Node.js](https://nodejs.org) 22 or later. The sign-in that
you have in your terminal works there, too.

```sh
npm install -g @agentclientprotocol/codex-acp          # for Codex
npm install -g @agentclientprotocol/claude-agent-acp   # for Claude
```

**A build program** for your boards. For most of them that is [arduino-cli](https://arduino.github.io/arduino-cli/latest/installation/) with the core of the
board. PlatformIO, ESP-IDF and the Pico SDK work too. If arduino-cli or the core is missing, an agent with a terminal, such as Codex or Claude, installs it
when it needs it: for your user only, without `sudo`. On Windows its installer asks for an administrator. The core for the ESP32 is large: about 2 GB to
download, and 9 GB on the disk. On a Mac with Apple silicon, the compiler for the Uno, Nano and Mega also needs Apple's Rosetta. The ones for the Pico and
the ESP32 don't.

**REA, if you want to take things apart.** With [REA](https://github.com/morluto/rea) an agent can look into flash dumps, vendor libraries and
programs: partitions, registers, symbols, and with a decompiler such as Ghidra also readable code. It needs Node.js: `npm i -g rea-agents`.
Everything else works without it.

**Sculta, if you want a case of another shape** than the one that Hardwire makes by itself. With [Sculta](https://github.com/wrong-nebula/sculta) an agent
designs parts for a 3D printer and shows them to you. This is optional too.

**A slicer, if you want to print the case.** If OrcaSlicer, Bambu Studio, PrusaSlicer, Cura or SuperSlicer is on your computer, a button below the case opens
it there. Under *My Bench* in the settings you can say which printer, nozzle and filament you have. The case is then made for those, and agents know what is on
your desk.

**A current browser:** Chrome, Edge, Firefox or Safari.

`hardwire --check` shows what is there and how to get what is missing.

Hardwire runs locally and connects to whatever CLI tools, API keys, or local models you configure on your own machine; using a provider's CLI vs
API key is your choice under that provider's terms.

## Boards

| | Real | Virtual |
|---|---|---|
| Arduino Uno, Nano, Mega | yes | in the page, with screens, buttons, LEDs and sensors |
| Raspberry Pi Pico, Pico 2, Pico W, Pico 2 W; XIAO RP2040 and RP2350, Waveshare RP2040-Zero, Adafruit Feather RP2040 | yes | in the page, with screens, buttons, LEDs, sensors, loudspeaker and microphone; no Wi-Fi and no Bluetooth |
| ESP32-S3, C3 | yes | in the page, with screens, buttons, LEDs, sensors, loudspeaker and microphone; no Wi-Fi and no Bluetooth |
| XIAO CH32X035 | yes | in the page, with screens, buttons, LEDs and sensors; no USB, so its serial port is the one on D6 and D7 |
| ESP32, C5, C6, C61, H2, P4 | yes | processor and serial output, with [QEMU](https://github.com/espressif/qemu/releases) |
| STM32F4 Discovery | yes | processor and serial output, with [Renode](https://renode.io) |
| ESP32-S2, S31, C2, H4, ESP8266, Leonardo, Nano Every, SAMD21, Uno R4, STM32F1, F4, G4, L4 and H7, micro:bit V2, nRF52840, nRF5340, nRF54L15, Teensy 3 and 4, CH32V | yes | no |
| ATtiny85 (Digispark) | to build for; it is flashed from a terminal | no |

More than 80 boards have entries of their own, with their pins and their traps: the Nano, XIAO, Feather and Nucleo families, NodeMCU and D1 mini, and
boards with a built-in screen such as M5Stack CoreS3, StickS3 and Cardputer, LilyGO T-Display-S3, Heltec LoRa 32, the Cheap Yellow Display and four from
Waveshare. Six of them have a virtual one that shows its own screen: CoreS3, AtomS3, Cardputer (without its keyboard), T-Display-S3, Heltec, and
Waveshare's S3 with the 1.8 inch AMOLED.
If you have a finished program already, drop its file on *Virtual Screen*, and it runs there: a `.hex`, `.uf2` or `.bin`, or the `.elf` of an Arduino or Pico
project.

To add a chip or a board, add a JSON file: see [Boards](docs/ARCHITECTURE.md#boards).

Of the real boards, only one has been tried so far, Waveshare's ESP32-S3-Touch-AMOLED-1.8. The files of the others follow the documents of their makers.
[Status](docs/ARCHITECTURE.md#status) says what else has been run, and what hasn't.

## What it may do

- It listens on 127.0.0.1 only. No other computer and no other web page can use it.
- Building, flashing and resetting don't ask. Erasing a board and burning its fuses can't be undone, so that asks you first, every time.
- An agent can have rules of its own on top. Grok Build asks before each step until you press *always allow*: once for looking things up and once for everything that
  Hardwire does with a board. It remembers that for the folder.
- API keys stay in a file that only you can read. Your sign-ins stay in the programs they belong to.
- An agent starts in the folder you choose. That folder is not a fence: what a CLI may do without asking is up to its own permission mode, which
  the page shows.
- If you install REA, agents can use its tools too. They read any file that you can read, and some start other programs. They don't go through the
  permission mode of a CLI. You can turn REA off in Settings.
- For bigger projects an agent may look for something similar on GitHub and put it into `.hardwire/refs` in your project folder, to learn from it.
  If it builds such a project, the scripts in it run with your rights.
- *Open in* below a case starts a slicer that is on your computer, and puts the file of the case into the folder of the chat.
- The microphone of your computer is on only while you have switched it on, to talk to the agent or to a virtual microphone.
- What you put into the chat goes to your agent, and so to its provider: receipts and photos, too. A file that you drop on the Hardware Explorer is read on
  your own computer.
- Looking up a part of yours sends its name to a few shops and to Wikipedia, for its picture and datasheet. You can turn that off in Settings.
- Once a day Hardwire asks GitHub for the number of its latest version. You can turn that off in Settings. It installs nothing until you press the button.
- The first program for a virtual Pico makes Hardwire fetch the boot ROM of that chip, 16 KB, from Raspberry Pi's page on GitHub.

How it works inside: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Licence

[MIT](LICENSE), Copyright (c) 2026 [Keven Crick](https://kevencrick.com). What comes from others is listed in [THIRD_PARTY.md](hardwire/static/THIRD_PARTY.md).

Hardwire is my own project. It isn't a product of my employer or of any other company named here. The names and marks belong to their owners.
