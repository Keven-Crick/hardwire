# How Hardwire works

Hardwire is one small Python program on your own computer. It puts an AI agent, your microcontroller boards and a set of
virtual boards into one browser page. It needs Python 3.11 and, only on Windows, pyserial.

```
browser page <── one WebSocket + REST ──> hardwire (127.0.0.1) <── ACP over stdio ──> agent program, one per chat
     │                                       │      │                                      │
     └ virtual boards that                   │      └ log of every chat (SQLite)            └── MCP: find, run ──┐
       run in the page                       │                                                                 │
                                             └── verbs: probe build flash monitor reset ... <──────────────────┘
                                                   │
                                                   ├── tools you installed: esptool, arduino-cli, picotool, ... ── USB
                                                   └── virtual boards: the page, QEMU or Renode
```

The wire format is in [`hardwire/contracts/api-contract.json`](../hardwire/contracts/api-contract.json). The server loads
that file and checks requests against it, so the file and the program can't drift apart.

This page describes the design. [Status](#status) says what has been run so far.

## Parts

| File | Job |
|---|---|
| `__main__.py` | the command `hardwire`, with `--check` and `update` |
| `server.py`, `websocket.py` | HTTP, WebSocket, routes, access |
| `contract.py`, `contracts/*.json` | the wire format, one file per part |
| `store.py` | the log, settings, keys and firmware images |
| `db.py` | SQLite for many agents at once |
| `media.py` | attached files and pictures, each stored once |
| `chat.py` | one chat: its agent program, its queue, its questions to the user |
| `acp.py`, `rpc.py` | the Agent Client Protocol, and the JSON-RPC under it |
| `agents.py` | which agents there are, where they are, whether they are signed in |
| `agent_loop.py` | our own small ACP agent, for API keys and local models |
| `tool_router.py` | `find`, `run`, argument checks, jobs |
| `verbs.py` | what each verb does |
| `adapters.py` | how each build and flash tool is called |
| `boards.py`, `boards/*.json` | board files, board cards, matching USB ids to boards |
| `probe.py` | what is plugged in, which tools are installed |
| `bench.py` | what the user has on the desk, such as a 3D printer: what agents hear about it, and opening a case in the slicer |
| `serial_port.py` | serial ports |
| `sim_runner.py` | virtual boards |
| `crashes.py` | finds a crash in serial output and the line of code it came from |
| `programs.py` | starts and stops other programs |
| `skills.py`, `skills/*.md`, `registers/*.json` | know-how that an agent loads when it needs it |
| `outside.py`, `rea.py`, `sculta.py` | pass calls on to [REA](#rea) and [Sculta](#sculta), if the user has them |
| `wiring.py`, `contracts/wiring.schema.json` | the wiring plan and what is wrong with it |
| `inventory.py` | the parts the user owns, and parts lists |
| `documents.py`, `pdf_text.py` | open a dropped file and give its tables and text |
| `importers.py`, `facts.py` | which rows of a file are parts, and what a name says about a part |
| `enricher.py` | pictures, datasheets and buses from the web |
| `drawings.py` | which of our own pictures shows a part that has no photo. They are in `static/parts/`, made from the 3D models by `scripts/pictures.mjs` |
| `inventory_export.py` | CSV, Markdown and HTML |
| `updates.py` | a newer version of Hardwire, and how it starts again |
| `schema.py` | checks a value against a JSON Schema and reports every problem at once |
| `static/` | the page |

## A turn

1. The page sends `prompt`. Hardwire logs it and passes it to the agent program with ACP `session/prompt`.
2. The agent streams `session/update` messages. Each gets the next number, is saved, and goes to the page unchanged.
3. The agent calls `find` or `run`. Hardwire does the work and returns the result.
4. The model stops, so the turn stops. Hardwire logs `stop`.

That is the whole loop. No second agent checks the first.

**The page is a function of the log.** It opens a chat with the last number it has seen and gets the rest. First load,
refresh and reconnect are the same code. "Worked for 14 s" and every drawer are worked out from the log, not stored.

**A chat has one queue.** Messages, model changes and agent changes that arrive during a turn wait for its end, in order.
Stop sends ACP `session/cancel` and stops the builds and monitors of that turn, and the next message waits until they have
ended. A flash that is already writing finishes first, because half a flash is worse than a late stop. An agent that ignores
the cancel for 30 seconds is restarted.

**Many chats at once.** Each has its own agent program, log, queue, board and virtual board; the wiring plan belongs to the
folder. The page shows one of them: chat on the left, its workbench on the right.

**Helpers.** An agent starts another one with `run("helper", {title, task})`, like itself or with another `model`. It is a chat like
any other, with `parent` set, so the user can open it, read along and stop it. It starts with a clean context, in the same folder, with
a virtual board of its own. The agent that started it goes on, or ends its turn and is `waiting`: the answers wake it, and those that
come together are one message. If it needs an answer within its turn, `wait` brings it.

A helper can have helpers of its own, three levels deep. Four of them work at the same time; the next ones wait in line, and so does one
that wants a real board while another helper has it. Both numbers are in Settings. Agents that a CLI runs inside itself are shown the
same way, to read along only. Stopping a chat stops its helpers, and deleting it deletes them.

**Names.** Every chat has a readable name: the one the user gave it, else the one its agent suggests, else what its first message asks
for, in a few words. Until then it is a new chat. A helper is named by the agent that starts it.

**Archive.** The user can put a chat away. It keeps its log and goes on with what it does, and the page lists it apart from the others. If it needs an
answer it stands among them again until it has one, and a message to it brings it back for good.

**Changing agents** starts the other program and gives it a summary of the chat in plain sentences, at most 16 KB. Old tool
calls are described, never written out as calls: models copy that format and then make up results.

## Data

Everything is in `~/.hardwire` (or `HARDWIRE_HOME`), readable only by the user.

| Path | What |
|---|---|
| `hardwire.sqlite3` | chats, their logs, settings |
| `inventory.sqlite3` | the parts the user owns, and lists. A file of its own, so a long import never waits for a chat, or a chat for it |
| `media/ab/<sha256>.<ending>` | attached files, pictures of parts, datasheets. Of a photo above 2 MB also a smaller copy, which the page makes for the agent |
| `artifacts/` | the latest 40 firmware images, with their ELF files |
| `keys.json` | API keys |
| `boards/`, `registers/` | the user's own board and register files |
| `history/` | what our own agent needs to go on with a chat |
| `build/`, `logs/` | work of the build programs, and the full output of the last 100 |
| `rp2040-bootrom.bin` | the boot ROM of the RP2040, from the first time that a virtual Pico needed it |

Both databases use WAL: readers never wait, writes take turns and are short. Files are never stored in a database.

The wiring plan is `wiring.json` in the project folder, next to the code, so it can go into git. The file is the truth: the 3D
view, the build guide and the agent all read it, and the page is told when it changes, whoever changed it.

`.hardwire/refs/` in a project folder holds open-source projects that an agent fetched to learn from, as the skill `github-leapfrog` tells it
to. Nothing else uses that folder, so it can be deleted at any time.

## Agents

| Kind | What runs | Who holds the sign-in |
|---|---|---|
| Your CLI: Codex, Antigravity, Grok Build, Claude | the program you installed, found on `PATH`, in `~/.local/bin`, `~/.grok/bin` or where you say. Codex and Claude speak no ACP themselves, so for them it is an adapter: `codex-acp` and `claude-agent-acp` | that program |
| API key: Anthropic, OpenAI, xAI, Google | `agent_loop.py` | the key is in Hardwire's settings file |
| Local: Ollama, LM Studio, any OpenAI-compatible server | `agent_loop.py` | nobody |

All of them speak ACP over stdio, our own agent too. So there is one way to run an agent, and the menus for model, effort and
mode come from what the agent reports. Where the programs differ, `acp.py` evens it out: some put a call of our tools into an envelope of
their own, and the page gets all of them in one form.

An agent program lives as long as its chat. If it crashes, what it was doing with a board ends, and on Linux and macOS so does everything
else that it has started. Its helpers go on, and their answers start it again. While a verb such as `flash` uses a board, nothing else can open or close the
serial port of that board.

If your CLI is already signed in, it just works. If not, Hardwire asks Codex or Antigravity to start its own sign-in, or shows
the command to run in a terminal. Hardwire never reads, copies or refreshes a CLI's credentials, and it doesn't install CLIs.
A CLI doesn't get the API keys of other providers from your environment.

## Two tools for the model

The model sees `find` and `run`, less than 2,400 characters in all, however many boards there are. The list never changes during a
chat, so the prompt cache stays valid.

- `find("board:esp32-s3")` returns one screen: how to build and flash it, pins, traps.
- `find("part:max98357a")` returns a part for the wiring plan: its pins, its size, its traps.
- `find("boards")` and `find("parts")` return short lists of all of them, for a request that names none.
- `find("verb:flash")` returns the fields of a verb.
- `find("skill:bare-metal")` lists sections; `find("skill:bare-metal/swd")` loads one.
- `find("reg:esp32-s3 GPIO.OUT")` returns one register: address, bits, meaning.
- `find("rea: mmio")` searches the tools of [REA](#rea), `find("rea:inspect_firmware_mmio")` shows one, and `run` uses it by the same name.
- `run(name, arguments)` does something. The verbs are the same for every board. Its description lists every verb with its required fields
  and the first two optional ones, so put the fields that matter most first.

The buttons on the page call the same verbs through `POST /api/run`, so a button and the agent can't behave differently.

A call whose meaning is clear just runs, whatever its form: with the fields of the verb beside its name, or with a name that is slightly
off. The answer then says in `ran` what was run. For what can't be undone nothing is guessed. Any other wrong call comes back with every
wrong field, what is accepted, and a corrected call if there is one. A failed build comes back with the first compiler error, the last
lines and the path of the full log. If a build program is missing, the answer has the command that installs it, and the first message of
a chat tells an agent with a terminal to run it.

A verb that takes longer than 50 seconds returns a job, and `wait` picks it up again. Agent programs cut long tool calls off at
different times; this stays below all of them.

## Adding a part of the program

`wiring` and `inventory` are built this way. `<name>` needs two files, and nothing else has to change:

**`contracts/<name>-api.json`** has the same shape as `api-contract.json` and is merged into it: `rest`, `verbs`,
`ws.from_server`, `$defs`. A verb has a `hint` (up to 45 characters; the model always sees it), `does`, `arguments` and `returns`.
A `$ref` can point to anything in the merged file.

**`<name>.py`** has the code, under the same names:

```python
ROUTES = {"GET /api/inventory": show}       # f(request) -> dict, or File(path or bytes, name, type)
VERBS = {"inventory_search": search}        # f(call) -> dict

def start(app): ...                         # optional; runs once, before the first request
def stop(app): ...                          # optional; runs when Hardwire ends
```

| `request` | | `call` | |
|---|---|---|---|
| `.app` | the server | `.app` | the server |
| `.params` | `{id}` from the path | `.args` | the arguments, already checked |
| `.query` | dict of strings | `.session` | the chat's row, or None |
| `.body` | JSON, already checked | `.folder` | its folder, or None |
| `.data` | the raw body, if `raw_body` is true | `.path(text)` | a file in that folder, or an attached file; refuses anything else |
| | | `.by` | `user` (a button on the page) or `agent` |
| | | `.say(line, progress)` | shown on the page while it runs |
| | | `.stopped` | a threading.Event; set when the user stops it |
| | | `.on_stop(do)` | `do()` is called when the user stops it, for example to end a program |
| | | `.last_step()` | from here on it can't be stopped; False if it has been stopped already |

`app` has `.folder` (the data folder), `.media`, `.store`, `.send(message)` to every open page, `.chat(id)` (its `.row` has the
folder as `cwd`), and `.jobs.run(chat, name, arguments)` to use another verb.

To refuse something: `raise Refused("not_found", "There is no list called Robot.", 404)`. Any other exception is a bug and is shown
as one. `Refused` and `File` are in `contract.py`.

`db.py` is for tables, `media.py` for files. `wiring.py` also has two functions that Hardwire itself calls: `read(path) -> (plan or
None, problems)` when `wiring.json` appears or changes, and `parts(plan) -> {part id: one line}` for the board card of a virtual
board.

## Skills

One Markdown file per skill. An agent sees only the name and the `When:` line until it asks for more.

```markdown
# Bare metal
When: registers, linker scripts, DMA, interrupts, SWD and JTAG, bus sniffing, radio receive tuning

Two or three lines that every section needs. They are part of each answer, so keep them short.

## swd: Read a chip over SWD
Needs: tools
One task, complete in itself. {dir} becomes the folder skills/<name>, for scripts and data files.
```

`find("skill:bare-metal")` lists the sections with their size. `find("skill:bare-metal/swd")` returns the short lines, the sections
it needs, and the section. A short skill has no sections. Code belongs in scripts, not in the text. Registers belong in `registers/<chip>.json`; the format is in
`skills.py`.

## REA

[REA](https://github.com/morluto/rea) takes firmware, libraries and programs apart: what is in a flash dump, which registers an image uses, what
a function in a vendor's library does. It is a program of its own that the user installs with `npm i -g rea-agents`. Without it, everything else
in Hardwire works the same.

REA is an MCP server. Version 7.2.0 has 288 tools, and their descriptions are half a megabyte, far too much for the context of a model. So the model
has one line about REA. `find` searches the list and shows one tool, and `run("rea:<tool>", arguments)` passes the call on and the answer back. REA
checks the arguments itself and says what is wrong with them.

- **Every chat has its own.** REA holds one opened file and its findings per process, so two chats would take each other's file away. A chat's REA
  starts with its first call, which takes a few seconds and about 300 MB of memory, and ends with the chat.
- **Paths** may be relative to the folder of the chat, as everywhere in Hardwire.
- **Decompiling** needs a decompiler: Ghidra, Hopper, IDA or Kuna. REA says which ones it can use here, and Settings shows that. REA finds Ghidra if
  it is on the `PATH`; `rea doctor` says what is missing.
- **It is never installed by itself.** `npx` could do that, but it would fetch 50 MB and unpack 200 MB in the middle of a tool call, and take a new
  version whenever there is one.

## Sculta

[Sculta](https://github.com/wrong-nebula/sculta) makes 3D parts from a short text, such as a case for a board, and says whether they can be printed.
It works like REA: a program of its own that the user installs, with an MCP server that `find("sculta")` explains and `run("sculta:eval", ...)` uses.
Each chat has one, and it reads and writes only in the folder of that chat. Sculta is under the GPL-3.0; nothing of it is part of Hardwire.

Another program like these two is a class in a file of its own, with its name, how to install it and how to start it. The rest is in `outside.py`.

## Boards

A chip is a JSON file; a board is an entry in it that says what differs. `find`, `build`, `flash` and the USB matching all read
the same file. A file can name a tool and its settings, never a command.

USB ids answer "which board is this?" only sometimes:

| Id belongs to | Confidence |
|---|---|
| one board | exact |
| a chip that several boards carry | likely |
| several chips, or a serial adapter such as CP210x or CH340 | guess |

`probe` with a device asks the chip itself. That can reset the board, so it only happens when someone asks for it. If that
doesn't settle it, the user or the agent says which board it is, and Hardwire remembers.

**A new flash tool** is one function in `adapters.py` that returns the argument list.

**Before a flash** the image is read once. Its length, SHA-256 and chip are checked, and exactly those bytes go to the tool.

## Virtual boards

`sim:uno` is a device like any other: `flash`, `monitor`, `reset`, `pins` and `screenshot` work on it. The firmware is the real
image, executed instruction by instruction.

| Runs in | Boards |
|---|---|
| the page (avr8js) | Arduino Uno, Nano and Mega |
| the page (rp2350js, with our own Arm processor) | Raspberry Pi Pico, Pico 2, Pico W and Pico 2 W; XIAO RP2040 and RP2350, Waveshare RP2040-Zero, Adafruit Feather RP2040 |
| the page (our own engine, from the real boot ROM on) | ESP32-S3 and C3: processor, memory, timers, flash, both serial ports, pins, SPI, I2C, analog inputs, PWM, NeoPixels, sound over I2S; on the S3 both cores, displays on 8 lines, and PDM microphones |
| the page (our own engine) | XIAO CH32X035: processor with its interrupt controller, timers, DMA, serial ports, pins, SPI, I2C, analog inputs, PWM, NeoPixels |
| Espressif's QEMU, if installed | ESP32, C5, C6, C61, H2, P4: processor, memory, timers, flash, serial port |
| Renode, if installed | STM32F4 Discovery: processor, memory, timers, serial port |

No virtual board has Wi-Fi or Bluetooth: a program that switches them on stops with a message that says so. The ESP32 boards also lack cameras,
displays on an RGB bus, touch pins, SD cards on SDMMC, the motor unit MCPWM and USB as a device. A program that waits for one of these hangs or starts again.

Each `flash` and each change of the wiring starts a virtual board with an empty memory. What a program has stored with `Preferences`, `EEPROM` or LittleFS is gone
then. `reset` keeps it, and on a real board it stays.

What can be wired to a board in the page, by its driver chip:

| | |
|---|---|
| Colour displays | ST7735, ST7789, ILI9341 with the touch chip XPT2046, and GC9A01, also with the touch chip CST816S |
| Other displays | OLEDs with SSD1306 or SH1106, e-paper with SSD1680 or SSD1681, character LCDs with 16x2 or 20x4 letters, TM1637, plain 7-segment digits |
| Light and sound | LEDs, NeoPixels, relay, buzzer, the amplifier MAX98357A, the microphones INMP441 and PDM |
| Input | buttons, switches, knobs, light sensor, soil moisture sensor, TMP36, BME280, MPU-6050, ADS1115 |

Boards with a screen of their own bring what is soldered to them: an ILI9342C, a GC9107, a CO5300 on four data lines or an ST7789 on eight, and the touch chips
FT6336, CST816S and CST820.

Any other part can be in the wiring plan and in the 3D view, as a `module` with pins of its own. What its outputs give can be set by hand, in the page or by an
agent. The virtual board doesn't imitate more of it: a module on a bus never answers, and `pins` lists it under `not_emulated`.

Resistors, capacitors, LEDs, buttons, switches, knobs and analog sensors of a wiring plan are calculated as the circuit that they are, in `js/sim/analog-mna.js`: a
knob gives less when something takes a current from it, a capacitor needs its time, and an LED is as bright as its current makes it. If an LED gets too much current,
or if there is a short circuit, the page says so, and agents find it under `warnings` in `pins`. What hangs together with any other part, such as a buzzer or a display
on a bus, has plain high and low levels instead.

To save a battery, a sensor or a knob can get its power from a pin of the chip. It works while the program holds that pin high, and each time it starts anew.

In QEMU the watchdogs are off, as in Espressif's own `idf.py qemu`. The emulator isn't exact enough in time, and with them a harmless program
restarts at random. A program that hangs just goes silent there.

It has no USB port either. On a XIAO, for example, `Serial` is the USB port. So a board file can say under `sim.build` what a build for the virtual
board does differently: there `Serial` goes to the pins. `build` and `flash` take care of it. The virtual ESP32 needs flash mode DIO in the same way.
With Arduino's usual QIO a program can't read or write its flash there, and `Preferences` and `LittleFS` lose everything.

QEMU has no other hardware than the table says. We tried 25 calls of the Arduino core there one by one, on every chip that Arduino builds for. An input never
changes, interrupts from pins never come, I2C finds no part, and I2S sends nothing. `analogRead`, `rgbLedWrite`, Wi-Fi, Bluetooth and both kinds of sleep never return
or crash. On most chips a program that has `analogRead` in it doesn't even get to its first line. What is true for one chip only, for example that nothing you send
reaches a virtual C5 or C6, stands among the traps in its board file. The board card says all this, so that an agent leaves these calls out of a test build.

The agent tests on the same virtual board you are looking at: Hardwire passes its calls to the open page. What is wired to it
comes from the chat's `wiring.json`. Without that file it has the parts listed in the board file: a screen, buttons, lamps, a knob.
A board with a screen of its own, such as the T-Display-S3, always has that one, and a plan adds to it.
Either way the board card shows them, so the agent knows the pins.

## Protections

- It listens on 127.0.0.1 only and checks `Host`, `Origin` and a cookie on every request, the WebSocket too. Otherwise any web
  page you have open could drive your boards.
- Hardwire's own `erase` and `fuses` commands ask you first every time, because erasing a board or burning its fuses can't be undone. An ordinary build, flash or reset
  doesn't ask, and an agent with its own terminal can still run flash or fuse tools directly under its own permission mode.
- Every program is started with an argument list, never through a shell.
- "Open in" below a case starts a slicer that Hardwire has found itself. The page can only choose one of those, and hand over a .3mf file with nothing in it but the case:
  one with settings could bring a script along that the slicer runs. The file goes into the folder of the chat.
- Keys are in a file that only you can read. They never go to the page, the log or an agent that doesn't need them.
- The microphone of your computer is on only while you have switched it on for a virtual microphone, and goes off as soon as that one is out of sight or its
  program stops. The virtual chip in the page hears it, and nobody else.
- Looking up a part sends its name to The Pi Hut, Pimoroni, AZ-Delivery, Wikipedia and Wikimedia Commons, and to M5Stack or LILYGO for their own products.
  Nothing else is sent. A switch in Settings turns it off.
- Once a day it asks GitHub for the number of the latest release, unless you turn that off. It takes nothing else from the answer: the address of the new
  version is fixed in `updates.py`. Only you can start an update. uv builds the new version and starts it once beside the old one, and only if that works
  does it take its place.
- A file that you drop is read in a process of its own, for 30 seconds at most, because a file of a few KB can ask for hours of work. On Linux it
  also gets 1 GB of memory at most. macOS and Windows have no such limit.
- The first program for a virtual Pico makes Hardwire fetch the 16 KB boot ROM of its chip from Raspberry Pi's page on GitHub. Its licence keeps it
  out of Hardwire.

**The project folder is where an agent starts, not a wall around it.** What a CLI may do without asking is its own permission
mode, which the page shows. A build runs the build scripts of the project on your computer. Our own agent has no shell. It
writes only inside the project folder, and reads only there and what you have attached.

**REA goes further than all of that.** If you install it, every agent can use it. Its tools read any file that you can read, and some start other
programs, attach to running ones or change files. A CLI's permission mode doesn't cover them, because for the CLI they are a call of `run`.
A switch in Settings turns REA off.

## Not here, on purpose

Token storage for CLIs, account switching, a sandbox of our own, a plugin framework, retries that hide errors, a second agent
that checks the first.

## Status

What has been run, as of 29 December 2026. Everything else on this page is written but not tried.

| | Run and seen | Not tried |
|---|---|---|
| Systems | Linux (x86-64 and ARM), macOS 26 (Apple silicon, with Python 3.13 to 3.15). Windows 11 in a virtual machine (x86-64, without a graphics card): `install.ps1` took 90 seconds and no administrator; a new terminal found `hardwire`, and Edge opened by itself; the 3D view with a case; 18 parts from an order, a mail and a spreadsheet; arduino-cli and the core of the Uno, installed while Hardwire ran; a sketch that an agent with a scripted model wrote, built and put on the virtual Uno; lines from a USB serial adapter; the end with Ctrl+C; and the tests, except for those that need a shell script, a pseudo terminal or Node.js. Windows' own Python 3.11 and 3.14 under Wine 11: an agent program from npm. Linux without a screen: started over `ssh -L` with `--no-open`, and its link opened in Chromium at the other end | a Raspberry Pi; Windows with a real board, with a graphics card, or on ARM |
| Updates | with the real uv (0.9 and 0.14) and releases from a server on the same computer: a newer version, a broken one that changed nothing, a restart, another port, the end, and `hardwire update`; on Linux (x86-64 and ARM), on macOS 26, and on Windows 11 in a virtual machine, there without the other port. Updating an older version from the public v1.0.0 release on GitHub worked on Linux and macOS | updating from GitHub on Windows |
| The app for the tray, in `tray/` | on Linux, Ubuntu 24.04 on x86-64 and on ARM, each with its `.AppImage` on a virtual screen: in a home folder with neither uv nor Hardwire, one item of its menu got uv from astral.sh and installed Hardwire, once with curl and once with only wget. Then it opened Hardwire, stopped it, and started it again and updated it to a 1.0.1 when that was pressed in the page. It left Hardwire alone while a flash was played and while Hardwire stood still, and left nobody behind at Quit and at the end of the session. A script played GitHub | a release on GitHub, a desktop on a real screen, KDE. On macOS and Windows nobody has linked or started it, and there is no ready-made app for them: only the compiler and its lints have accepted the code |
| Set up by an agent, with `SETUP_WITH_AGENT.md` | on Linux (x86-64), in an empty home folder, with Codex and Node.js there but not the adapter: GPT-6.2 Sol installed Hardwire, the adapter, arduino-cli and the core of the Uno, asked one question in between, and built a first program. 4 minutes. And without that: with Hardwire, Codex and its adapter, but no build program, "Make the LED blink, and show me the serial output." led to arduino-cli, the core and a blinking LED on the virtual Uno, four times in 72 to 99 seconds. On a new Mac with Apple silicon, the commands that Hardwire names led to a program for the Pico in 64 seconds, and for the Uno to the hint that Rosetta is missing. The repository came from a web server on the same computer, because it wasn't public yet | macOS, Windows, another agent |
| Browsers | Chromium on Linux; Firefox 162 and WebKit 27.2, the engine of Safari, on macOS: virtual Uno and Pico with display and button, every tab. Firefox 162 and WebKitGTK 2.52.6 on Linux: the first start, every dialog, the 3D view with two builds and their cases, the build guide, the parts, and all demos of the Uno, Nano, Mega, Pico, Pico W, Pico 2, of the ESP32-S3 and C3 as DevKit and as XIAO, and of the XIAO CH32X035 | Safari itself, phones |
| Agents | Codex, with GPT-6.3 Astra and GPT-6 Luna, from one request each: planned the wiring, wrote and built the program, turned the knobs, pressed the button and read the screen of the virtual board, on the Uno and on the ESP32-C3; found and fixed the cause of a crash; read a PDF invoice into the parts list; let helpers write and test two programs on two virtual boards at once; said what is in an unknown flash dump; took a game from an open-source project on GitHub, fitted it to the Uno and kept its licence. With GPT-6.2 Sol, from "I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty." and nothing else: chose the parts, wired, programmed and tested a gadget on the virtual XIAO ESP32-S3, and then moved it to Waveshare's AMOLED board, once to the virtual one and twice to a real one. Claude with Opus 5.6 and Antigravity with Gemini 4 Neon did the same, from the same two messages, on the virtual XIAO and on the real AMOLED board. Claude, with Opus 5.5 on macOS: the first of these tasks, on the virtual Pico. The real Grok Build, 2.0.30 from its maker's script and 1.0.121 from npm, but with a scripted model in place of Grok: a whole task on the virtual Uno, from the plan to a picture of the display, then another model, a stop, a crash and a restart of Hardwire. Grok Build 2.0.30 with Grok 4.7 itself: the sentence about the plant on the virtual XIAO ESP32-S3, where it built three times, dried the soil, looked at its own screen five times and was done after 6 minutes; a small face for the desk that shows how warm and how humid it is, in 4 minutes, moved to the virtual AMOLED board in another 4; what is in a photo; a helper; a stop; and going on in the same session after a restart of Hardwire. And a blinking LED on the virtual Uno in 75 seconds, for which it installed the missing core by itself | what Grok made on a real board |
| API keys, local models | our agent against a scripted model server; with a real Ollama 0.40.26 the list of models, the start of an answer, and a clear error when the server ended in the middle of it. Muse Glimmer 1.5 with 30 billion parameters, on a test version of our own model server: the first task above, on the virtual Uno, from one message. OpenRouter's own server refused a wrong key, and the page said so | a real API key |
| Building | arduino-cli for AVR, RP2040, RP2350, ESP32 (versions 3.3.12 and 4.0.0 of its core), ESP8266, STM32 and nRF54L15, with libraries; PlatformIO for the Uno, the ESP32-C3, the ESP32-S3, the micro:bit V2, the XIAO SAMD21 and the XIAO RP2040; ESP-IDF 6.1.1 for the S3, C2, C3, C5, C61, H4, P4 and S31; Pico SDK 2.2.0 for the Pico and the Pico 2. The programs then ran on virtual boards, except the ones for chips that have none, such as the C2, H4 and S31, and the ones from PlatformIO for the Uno | ESP-IDF 5 |
| `.elf` files | on Linux (x86-64): dropped on the page in Chromium, programs for the virtual Uno, Mega, Pico, Pico 2, ESP32-C3 and S3 ran, and after a reload the one on the Uno ran again. By `flash`: on the virtual ESP32 and C6 in QEMU and the STM32F4 Discovery in Renode. Files for another processor or chip, damaged ones and the usual one of an ESP32, which has no boot loader in it, were refused with the reason | a real board; macOS, Windows; for nRF52840, SAMD21, RA4M1, Teensy and CH32V the image was only compared with that of objcopy, not run |
| STM32WB07 | without the chip, on Linux (x86-64): the `.elf`, `.hex` and `.bin` file of ST's UART example for the Nucleo-WB07CC gave the same image, and a Bluetooth program of 227 KB passed the check before a flash. Files that are too large, and an `.elf` for another address or processor, were refused. probe-rs 0.32 and st-flash 1.9 understood their commands and then looked for a debug probe. OpenOCD 0.12 loaded its scripts for the chip. Hardwire found STM32CubeProgrammer 2.24, whose help has every option that it uses | a real chip: flashing, reading, erasing and debugging it |
| Virtual boards | Uno, Mega, Pico, Pico 2, Pico W, Pico 2 W, ESP32, S3, C3, C5, C6, C61, H2, P4, STM32F4 Discovery: flash, serial output, restart; on the S3 and C3, in QEMU and in Renode also halt, registers and memory. QEMU also has an H4, but FreeRTOS doesn't get past its start there, so Hardwire doesn't offer it | |
| Other boards with an S3 or a Pico chip in the page | in Chromium on Linux, with Arduino programs: Nano ESP32, S3-Zero, ESP32-S3 SuperMini, Feather S3, XIAO RP2040, XIAO RP2350, RP2040-Zero and Feather RP2040 with an ST7789, an SSD1306, NeoPixels, two buttons and a knob; AtomS3, Cardputer and Heltec with their own screens, through the libraries that their cards name | a real ESP32-S3 SuperMini; the Cardputer's keyboard, which is missing |
| ESP32-S3 and C3 in the page | in Chromium: Arduino sketches with an ST7789, an SSD1306, 16 NeoPixels, two buttons and a knob; the T-Display-S3, the CoreS3 and Waveshare's AMOLED board with their own screens, the last one also with LVGL 9.6.1 and touch; a gadget that goes into deep sleep and wakes up by its button and by the clock. The files of four plant gadgets for the AMOLED board ran on the virtual and on the real one, and printed the same, except that one of them finds no sound chip on the virtual one. In Node: our examples and seven plant gadgets with the newest libraries, built with version 4.0.0 of the Arduino core; 40 calls of the core, which gave the same with 4.0.0 as with 3.3.12; an ESP-IDF 6.1.1 program prints the same as in QEMU | any other program on a real board beside it, and the two pictures side by side; ESP-IDF in the page |
| XIAO CH32X035 in the page | in Chromium, Firefox 162 and WebKitGTK 2.52.6 on Linux: our demo with an OLED, LEDs, a buzzer, a button and a knob. In Node.js also a display on SPI, a BME280 on I2C, and Seeed's own Blink and boot loader | a real board; a program built with the Arduino core for it |
| Case | the .stl file for every board and for six builds has two closed bodies, the base and the lid, and no part is inside another or in a wall. In Chromium on Linux: planned for a keychain with six parts, shown in all four ways, made larger for a battery, saved; and for a plant gadget with a soil sensor, whose cable leaves through a notch. The .3mf file: lib3mf 2.5.0 reads it in strict mode without a warning. Bambu Studio 2.9.2 and OrcaSlicer 2.5.3 sliced two cases for a P1S with PETG, and SuperSlicer 2.5.59 sliced one. In Chromium on Linux, *Open in Bambu Studio* opened a case in the real Bambu Studio, with both parts on the plate | printing one; the numbers for other nozzles and filaments; a slicer on macOS and Windows; OrcaSlicer, PrusaSlicer, Cura and SuperSlicer started by the button |
| Wires in a case | in Chromium on Linux (x86-64, without a graphics card): 21 builds with 398 wires, in the closed and in the exploded case. None goes through a part, a wall or the lid. A case with a wall between its two parts shows its wires as dashed lines | Firefox and WebKit; whether a real wire is soft enough for the way in the picture |
| The parts you own | GPT-6.2 Sol, from one message with an order as PDF, an Excel list, a mail, a photographed receipt, a photo of six boards (5 MB) and a sentence: 32 kinds of parts, every number right, in 60 and 62 seconds. Then it built something for the desk from them, and as a new agent something for the kitchen, both on the virtual XIAO ESP32-C3. Five other files, with a note and a photo of an Arduino kit: 33 entries in 56 seconds, all 27 numbers on the papers right, and then a gadget for a plant from these parts. A scan of four orders: 39 seconds, all right. Without an agent: order papers in nine layouts; on a tenth, a very narrow one, the numbers are right but the names garbled. The smaller copy of a photo in Chromium, Firefox and WebKitGTK | another model with these files; photos in the format of an iPhone (HEIC) |
| The circuit of a wiring plan | in Chromium, Firefox 162 and WebKitGTK 2.52.6 on Linux: volts and milliamps in the 3D view while a program dims an LED on the virtual Uno, and the warning for an LED with a resistor that is too small. In Node.js, compared with formulas: dividers, LEDs, a capacitor that fills, on the Uno, the Pico and the ESP32-S3 | the same circuit with real parts beside it |
| E-paper, sensors, sound | in Chromium on Linux: the weather station with e-paper, BME280, MPU-6050 and ADS1115, and the parrots with INMP441 and MAX98357A on the Pico and the ESP32-S3, which hear a recorded voice through the microphone of the page | real parts beside them |
| Crashes | the right line of code on virtual ESP32, S3, C3, C5, C6, C61, H2 and P4, and on a real S3 | |
| Sculta 0.5.1 | on Linux: made a case, showed it, saved it as .stl, and refused a path outside the folder | macOS, Windows |
| REA 7.2.0 | on Linux and macOS: what is in an ESP32-C3 flash image and the registers it uses; on Linux also: Codex found and used it unasked; two chats at once; decompiling with Ghidra 12.2, where setup() from the dump of a virtual C3 came out with the same calls and numbers as its source | decompiling on macOS, Windows |
| Real boards | Waveshare's ESP32-S3-Touch-AMOLED-1.8, on Linux: `probe`, `dump` of the whole flash, `flash`, `monitor`, `reset` also into the boot loader, `fuses` (reading), `erase`; the old flash then went back without a difference. Codex found out why the board kept restarting, repaired the program and watched 121 readings come in. Codex, Claude and Antigravity also built four plant gadgets for this board, flashed them and read that their displays had started, and in Claude's that the touch and sound chips had, too. The soil sensor wasn't connected, and nobody has reported on touch and sound | `debug`, burning fuses, every other board |

The tests: `python3 tests/test_core.py`, the same for `test_wiring.py` and `test_inventory_concurrency.py`, and
`node tests/sim.test.mjs`. They need no board and no network.
