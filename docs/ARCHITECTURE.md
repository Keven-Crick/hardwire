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
| `voice.py` | [voice calls](#voice-calls): what goes on between the page, the voice and the chat |
| `speech.py` | how each provider hears and speaks, and what of an answer can be said aloud |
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
| `wiring.py`, `contracts/wiring.schema.json` | the wiring plan: reading, completing and changing it |
| `catalogue.py`, `static/parts.json` | what the parts are, where their pins are, and how they lie on a breadboard |
| `names.py` | what the name of a part says about its volts, its value and its size |
| `circuit.py`, `checks.py` | the plan as a circuit, and the rules that find what is wrong with it |
| `case.py` | the printed case for an agent |
| `files.py` | the files that a plan names, all of them in the project folder |
| `schematic.py` | [a schematic becomes a wiring plan](#from-a-schematic-to-holes), with a hole for each leg |
| `guide.py` | [a build guide that somebody has saved as one file](#a-build-guide-as-one-file) becomes a plan again, and what of a project may go into such a file |
| `discreet.py` | takes passwords, keys and the names of networks out of a program before it goes into such a file |
| `inventory.py` | the parts the user owns, and parts lists |
| `matching.py` | which of them can be the one that a plan needs: not one that would get too hot, has other volts or has no legs. The build guide asks for it, and so does each parts list that was saved from there |
| `documents.py`, `pdf_text.py` | open a dropped file and give its tables and text |
| `importers.py`, `facts.py` | which rows of a file are parts, and what a name says about a part |
| `enricher.py` | which of our boards a name means, and pictures, datasheets and buses from the web |
| `drawings.py` | which of our own pictures shows a part that has no photo. They are in `static/parts/`, made from the 3D models by `scripts/pictures.mjs`. A number on one of them is always that of the part: a TL082 gets no picture of a TL072, and where one stands for all transistors, nothing is printed on it |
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

**A message during a turn steers it.** Hardwire offers it to the agent with `_session/steering`, an extension of ACP that our own
agent, Claude's adapter and Codex's adapter announce in `initialize`. Our own takes it in after the tools that run, before it asks the
model again. If the model is only thinking or writing, that answer ends there, and what it has written stays in the conversation. If
the message is taken back at that moment, the model goes on with its answer. The log has the message where the agent said that it took
it. With other agents it waits for the end of the turn.

**A chat has one queue.** Messages that no agent has taken in yet, model changes and agent changes wait there, in order. A message that
waits can be taken back or sent now, which stops the turn. Stop sends ACP `session/cancel` and stops the builds and monitors of that
turn. A flash that is already writing goes on, because half a flash is worse than a late stop. The next message waits for its end, and
the agent hears how it ended. An agent that ignores the cancel for 30 seconds is restarted.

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
| `artifacts/` | the latest 40 firmware images, with their ELF files. The verb `build` also puts its image into the project: into `build/`, or with ESP-IDF into `firmware/`, because `idf.py` neither cleans nor changes the chip if there is a `build` folder that it hasn't made |
| `keys.json` | API keys |
| `boards/`, `registers/` | the user's own board and register files |
| `history/` | what our own agent needs to go on with a chat |
| `build/`, `logs/` | work of the build programs, and the full output of the last 100 |
| `board-locks.json` | which files other programs lock while they use a board, see [Boards](#boards). Always in `~/.hardwire` |
| `rp2040-bootrom.bin` | the boot ROM of the RP2040, from the first time that a virtual Pico needed it |

Both databases use WAL: readers never wait, writes take turns and are short. Files are never stored in a database.

The wiring plan is `wiring.json` in the project folder, next to the code, so it can go into git. The file is the truth: the 3D
view, the build guide and the agent all read it, and the page is told when it changes, whoever changed it. The build guide can also save it
for KiCad: see [KICAD.md](KICAD.md), or [as one file](#a-build-guide-as-one-file) that anybody can open.

What a plan leaves out about a part is filled in by `filled()` in `names.py`, and nowhere else. People and agents often give no more than a name, so what the name
says counts: a BC547B, a 10k, a 3S LiPo, a common anode, 60 LEDs. Only if it says nothing, the part gets what is usual. If it says two things, or something that
a plan can't have, such as 120 V, the plan gets what is usual and a line in `unresolved`, which stays until somebody settles it, also if what is usual is one of the two.
Most parts have no name, only an id. What that says counts as well, such as psu_12v or q1_bc547, and if both say different things, that is a line, too. A bare number as in PSU 12 or v12 can be volts or the twelfth one, so that only gets a line.
12V to 5V is one thing: what goes in doesn't count. Nor do 110V/220V next to 12V, unless they are in one list with it, or come out, as from an inverter.
The words in a name only decide that. They never decide whether anybody hears of it: AC and more than 60 V that the plan leaves out always get a line in `unresolved`, so no list of
words has to be complete. A setting that is given always wins, and then there is no such line. The import of schematics reads numbers and batteries with the same functions,
and so do the look-up in shops and the list of parts that somebody owns. So if a name is read wrongly, mend it in `names.py`, in the table for it: `VOLTS` for volts, `SIZED` and `MADE_OF` for the cells of a battery, `ZENER` for zener
diodes. What a net is called and the description of a product are other kinds of text, with rules of their own in `schematic.py` and `facts.py`.

`plainly()` goes over each name first, because agents like to write narrow spaces and other hyphens. In a Chinese name such as 12V电源 the numbers and a few words count, too. And quantities get a
space between them if they have none, as in 12V7Ah.
A mere guess isn't saved as if somebody had chosen it, so a later version can read more in the same name.

The holes of a breadboard are called in the plan as on a real one that lies with column 1 on the left: the upper half of column 12 has `12t.j` to `12t.f`, the lower one `12b.e` to `12b.a`.
Up to version 1.2 the rows were the other way round. Such a plan is still read, and gets the new names when it is saved.

A socket for a Qwiic or STEMMA QT cable has the contacts `QWIIC_GND`, `QWIIC_3V3`, `QWIIC_SDA` and `QWIIC_SCL`. A wire from `mcu:QWIIC` to `air:QWIIC` is the whole cable, and `complete()` makes its four wires
of it. So the circuit, the schematic and the virtual boards don't have to know about cables. The number in `air:QWIIC_SDA.2` only says which wires are in one socket: inside both are the same, so the page lets each
cable go into the nearer one. In the build guide and its steps the four wires are one thing again, see `cableOf()` in `netlist.js`. A part of the catalogue gets these contacts from a row of the kind `qwiic`, and a
module or board of the user's own from `qwiic` in the plan. Both makers use the same plug, but SparkFun's boards take 3.3 V only, and Adafruit's 3 to 5 V.

A chat works with the board that somebody has picked for it. Until then it is the virtual one that its plan is made for, also if that plan
only comes later, and without a plan the one it began with. The server decides this (`board_of` in `server.py`), so the page, the tools and
what the agent is told always mean the same board.

`.hardwire/refs/` in a project folder holds open-source projects that an agent fetched to learn from, as the skill `github-leapfrog` tells it
to. Nothing else uses that folder, so it can be deleted at any time.

## Agents

| Kind | What runs | Who holds the sign-in |
|---|---|---|
| Your CLI: Codex, Antigravity, Grok Build, Claude | the program you installed, found on `PATH`, in `~/.local/bin`, `~/.grok/bin` or where you say. Codex and Claude speak no ACP themselves, so for them it is an adapter: `codex-acp` and `claude-agent-acp` | that program |
| API key: OpenAI, Anthropic, Google, xAI, OpenRouter, DeepSeek, Qwen (Alibaba Cloud Bailian) | `agent_loop.py` | the key is in Hardwire's settings file (Qwen also lets you change its HTTPS `base_url` for international regions) |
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

## Voice calls

The telephone in the message box calls the chat. Each call is a WebSocket of its own, `/ws/voice`; what goes over it is in `contracts/voice-api.json`. There are two kinds:

| | Who hears and speaks | What the agent of the chat gets |
|---|---|---|
| Native Realtime | a live voice: one model of OpenAI, xAI, Google or Qwen, or of a local server that has `/v1/realtime` | what the live voice asks for. It has three tools: `ask_agent`, `chat_status` and `stop_agent`. What comes out of a turn is told to it, and it tells the user |
| Voice Loop | speech to text and text to speech of one of them, or the browser | what the user said, as a message. Its answer is read aloud, sentence by sentence, without code, tables and addresses |

**Any voice goes with any agent.** Hardwire takes the live voice that belongs to the agent, such as xAI for Grok Build, else the first one with a saved key, else a loop with the agent's own
server, else the browser. Settings can say otherwise, for all agents or for one. A model on your own computer has only the voice of its own server or the browser's until you choose another one
there, because what is in its chat would leave your computer.

**You see who will hear you before you call.** The telephone names them and can't be pressed before that is known. The page sends that name with the call as `way`, and the call goes there or ends.
So nobody else gets it if a key, a server or the settings have changed since then.

**Talking over it** silences the voice in the page at once. OpenAI and xAI are then told how much of the answer was heard. In a loop, a word such as stop ends the turn. Anything else goes to the
agent as a message: it can steer the turn, and a build or a flash goes on.

**The chat has all of it.** What the user and a live voice say is logged as `voice`, an answer that was cut off only up to there, and the agent gets it with its next message. A question of the
agent, such as whether it may erase a board, is answered on the page and never by voice, because anybody in the room could say yes.

**A call that goes wrong ends and says why:** a refused key, too many requests, a line that breaks, a microphone that is gone. It goes on with the browser's voice only if Settings allow that,
and only at its beginning. After ten minutes without a word it ends too, because a live voice costs money by the minute.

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

## From a schematic to holes

`schematic.py` turns a file of KiCad, LTspice or SPICE into a wiring plan, in four steps that know nothing of each other:

1. **Read.** `kicad()`, `ltspice()` and `spice()` give the same kind of netlist: parts, and which of their pins are joined. The first two work that out from the places in the file. What KiCad doesn't join, such as a line that ends at another one
   without a dot, isn't joined here either, and `review_items` says so. LTspice keeps its symbols in files of its own, so `DRAWN` has the places of the pins of the common ones.
   A pin that KiCad calls "not connected" is in no net, whatever touches it.
2. **Translate.** `Bill` turns each symbol into a part of `parts.json`, by its name, its pins and its value, or else into a `chip` or `module` with the pins that it has. To teach it a symbol, add a word to `KINDS`, or `called` to the part. The order of a transistor's legs follows from what is printed on it, see `LEGS`.
   A net such as `+5V` that nothing feeds gets a power supply. `supplies()` knows what feeds it: a battery, a board, a socket for USB or a regulator, also through a switch, a fuse or a diode.
   `live()` keeps what is at mains or at more than 60 V off the breadboard. For that, `rises()` adds up the lowest and the highest volts of batteries, sources and signals along them. What doesn't stand on ground can stand on the highest of the others.
   Whatever somebody has to look at goes through `tell()`. What the plan assumes although nobody has said it, or what it lacks, goes through `ask()` instead. It is saved in the plan as `unresolved`, and `unsettled()` in `checks.py` makes a warning of each line.
3. **Place.** `Bench` puts the chips over the gap and then one part after the other where it needs the fewest wires, because a leg in a strip of its own net needs none. Never do two nets share a strip, and each strip keeps a hole for its wire. Then each
   part may move once more. Of several such tries the cheapest wins. The same file always gives the same plan.
4. **Compare.** `equivalence()` takes the finished plan, follows its copper from hole to hole, and compares that with the netlist of step 1. If they differ, nothing is saved. What step 2 has changed on purpose, or couldn't read, is in `Bill.differs`, and then
   nobody hears that both are the same. A part that is missing in the plan without a reason gets in there by itself.

*Build steps* in the 3D view and the build guide go through a build in the same order, which both get from `buildSteps()` in `static/build_guide.js`: the parts on the breadboard as the plan lists them, then the wires for power and ground, then those for
signals, and at the end those of a battery or a power supply. The 3D view always draws the whole plan and only hides what comes after the current step, so no wire looks for another way and the camera doesn't jump. A step that is done is kept in the browser as
`place <id> <on> <turn>` or the id of its wire, and goes through `ticks` in `js/store.js`, so both views show it at once.

Above the wires the guide says what comes first, such as to unplug the USB cable, and what the catalogue has in `about` of a board: what can break it, and where its pins are. The `about` of any
other part stands beside its first wire, also if that one is listed under another part, as all wires of a motor can be under its driver. A part in a breadboard without any wire has it where it goes in.
*Build steps* says the same: about a board with the first wire, and about another part when it goes in or, if it is in no breadboard, with its first wire. That text never takes more than half of the picture.
What only matters for the plan, the program, the case or the virtual board is in `planning`, and only the agent gets that.

A photo takes the same way. The skill `schematic-to-breadboard` tells the agent how to read it into a netlist, and from there on no AI is involved. What the agent misreads, step 4 can't find. So it writes down what is drawn, mistakes too, because the check
finds these. If it can't make out something that changes the circuit, it asks, and the title of the plan begins with Draft until that is settled. A part that Hardwire doesn't know gets its name, its volts and a note right in the netlist, so nobody has to
mend the plan afterwards.

*Check my build* puts two pictures into the message box: a photo from the user, and the same step from `expected()` in `static/workbench3d.js`, which draws the plan once more from straight above, as near as it goes, while the view on the screen stays where it is. With them go
the step and a list of all that has to be there by then, with the hole of each leg and each end of a wire, because the plan that an agent reads doesn't say into which holes the wires go. Hardwire compares nothing itself. The agent does, by the section `photo` of the skill `schematic-to-breadboard`, and that allows only advice: what a photo doesn't show stays open, and no photo says that it is safe to switch on.

## A build guide as one file

*Share* in the build guide saves a `.hardwire.html`. The page makes it, not the server, so the steps, the parts list and the picture come from the code that shows them anyway. `static/js/share.js` gathers what goes in, and `static/js/pack.js`
puts it together:

- **One script.** A page that is opened from a disk can't load modules. So `bundle()` begins at `static/js/viewer.js`, follows each `import`, and makes a function of each module. There is no build step and nothing to install, and the file always has
  the 3D view and the guide of the Hardwire that saved it. `bundle()` knows only the forms in which our modules import and export. Anything else it refuses, so if you write one in another way, `node tests/test_guide.mjs` says so.
- **One stand-in.** `static/js/api.js` is the only module that knows addresses of the server. In the file `static/js/packed.js` takes its place, and that of the catalogue, and gives out what is in the JSON block. What the two views can't do there they leave
  out, because their host has no `ask`, `run` or `share`.
- **One block of JSON,** `<script type="application/json" id="hardwire-guide">`, as `contracts/guide.schema.json` describes it: the plan with what is unresolved, the types of its parts, the steps and the parts list in words, what the check said, pictures and
  3D models, and the program and the schematic if the user has ticked them. `gathered()` in `guide.py` offers only files that fit this contract, because one that doesn't come back would keep the whole guide out of Hardwire.
- **The same once more as plain HTML,** for a program that runs no script. The viewer hides it as soon as it is there itself. It begins with a picture of the wiring, and the viewer shows that one where there is no WebGL. If the browser that
  saves the file has none either, the server draws the picture, as it does for an agent: in 3D with a browser of its own, or else as a diagram.

A Content Security Policy in the file lets only that one script run, by its SHA-256, and forbids every connection. So even a text in the plan that got out of its place could neither run nor send anything. All text goes into the page as text.

**What stays out:** `item`, which names a part in the inventory, and `sim`, which is JavaScript, are taken out of the plan, and the home folder becomes `~` in every text. `discreet.py` takes what looks like a secret out of a program before the page gets to
see it. For each string it asks what gets it: a variable, a `#define`, a function such as `WiFi.begin()`, or a name right before it. It also knows the form of common keys, long random words, and a key that is written as bytes, such as that of LoRaWAN. In a file such as
`arduino_secrets.h` every value goes. What only sounds like a secret has to stay, or the program wouldn't work for anybody else: `getenv("WIFI_PASSWORD")` only names it, and everybody may have a root certificate. Before you change it, try it on programs of others. Their authors
have left a placeholder wherever a secret goes. In 4,429 files out of 29 open projects it finds all of these.

**The way back** is `take()` in `guide.py`. It looks for the one block in the bytes of the file, and for nothing else in there. No browser opens it. The block has to fit the schema, the plan goes through `complete()` like one that an agent sends, and `check()` works
out again what is wrong with it. Programs, schematics and models go into a new folder such as `night-lamp-guide`, under names that every system can write. Only source code is taken: a `platformio.ini` or a `CMakeLists.txt` can start programs when
somebody builds it. If anything doesn't fit, nothing is written at all. An agent does the same with `import_file`.

## The printed case

`static/enclosure.js` builds a case around the parts of the wiring plan. The user sees it in the 3D view. An agent gets the same one from the verb `wiring`: `enclosure_preview` checks it and
returns a picture of it, and `enclosure_export` also saves it in the project folder.

**What lies inside:** all parts of the plan except breadboards. These stay outside, each at the end of a cable with a notch of its own: a servo, a motor, a soil sensor, a power supply, and what
`outside` in the enclosure names. The USB socket of the board is at the near wall. A part with a socket of its own, such as the LiPo charger, lies at the far wall, as high as the board needs it, because base and lid meet at the
middle of both sockets. Nobody but the plan knows how large a battery is: the case keeps a place free that is as large as its `mm`, or as the one in `bays` that is called a battery. If a board has a socket for a battery and the plan uses it, there is room for the plug as well.
A battery or a loudspeaker often comes with a short cable. If the plan says how long that is, with `cable_mm` at the part or `cable` at its place in `bays`, the check says if it doesn't get to its plug. Nobody knows on which side
it leaves, so the way counts from the middle of the part, as seen from above, and 10 mm more are for a bend.
At a USB socket the wall is thicker and holds the sleeve of the plug. Whoever plugs in a cable pushes the board back as far as the air around it allows, and the sleeve can follow it. So the plug still gets all the way in.
Nobody sees what is below a board with a screen. So a battery lies there, lengthwise or crosswise, if the case takes less plastic that way than with the battery behind the board. It may also be wider than the board. Of
all places it gets the best one: something still keeps the board from sliding, it is off the antenna, and posts carry the board. If the case gets much smaller with too few posts, the check asks for foam between the two.
Below a board without a screen a battery lies only if the whole case takes less room then, posts carry the board without foam, and nothing else suffers, such as a magnet that would have no place in the floor. `fit()` works out
both cases for that and compares them. The ends of what is soldered through a board are sharp. They are in its model, so a battery stays clear of them, and no post stands on one.
The 3D view shows the battery in that place, with its two wires. Some boards run from a battery only after a press on a button at their edge, `starts` in `parts.json`. Then the case has an opening for it, as wide as a pencil.
If that wall would be too far away, the board lies at it. And if the button is across from the USB socket, the other parts lie beside the board instead of behind it, as long as all of them have room there.
An SD card is out of reach in a closed case, unless the plan says `sd`. Then a notch for a finger goes through wall and floor, up to the slot on the back of the board, and a battery below the board stays out of its way. To a slot on the
front there is a window in the wall. Where each slot is says `sd` in `parts.json`. If a card goes in far behind the edge of its board, nothing helps, and the agent hears that.

`mounting` in the enclosure of the plan says where the four screws are:

- `board-holes`: they go through the holes at the corners of the board and hold it, so the case is hardly larger than the board.
- `corners`: each has a post in a corner of the case, and the board lies between them. This leaves room for plugs at the edges of the board. Pegs go through its holes, or short walls stand around its corners. A board with
  threaded spacers on its back stands on those, because a post elsewhere could meet one of the small parts there. Three are enough if its middle lies between them.
  If no peg fits and its USB socket is on its back, the base ends below it. Then the lid goes around its display and holds it.
- `auto`, the default: the case is made with `board-holes` and checked. If the board doesn't have four such holes, or something is wrong with the screws, such as a display in their way, it is
  made again with `corners`, and `mounting_reason` in the answer says why. Whoever asks for `board-holes` hears about the same problems as issues, with what to change.

`screw_head` says which heads they have: `countersunk`, the default, lies in a cone, and `cap` on a flat seat. That seat closes in two steps, a slot and then a square hole, so the printer draws straight lines
from one side to the other. `stl.py` checks the same for every flat ceiling: if there is no direction in which each line is held at both ends and at most 6 mm long, it counts as hanging in the air.

For an agent, `static/enclosure_job.js` runs that code where nobody looks at it:

1. in Node.js, if this computer has version 22.7 or newer. Then no page has to be open.
2. else in a worker of an open page. Hardwire sends the page a message of the kind `case`, and the worker answers with the file. Any page of this Hardwire will do, the user has nothing to
   do there, and the page doesn't stand still meanwhile.

With neither of them the call is refused before anything changes. The rest is Python: `stl.py` looks whether the parts are closed, `render.py` draws them, and what came from a page is only kept
if it is a plain case.

The shopping list in the build guide asks the same worker, without the file: `extrasOf()` in `static/enclosure.js` says which screws, inserts, wire and glue a case needs, and how many grams of plastic. The menu
beside the case has it from there, too. The list names them if the plan has an `enclosure`, also an empty one, or while the 3D view shows the device in its case.

A worker can't import JSON in Firefox and Safari. So the page gets `parts.json` and `bench.json` as scripts, under the names `parts.json.js` and `bench.json.js`.

## Sculta

[Sculta](https://github.com/wrong-nebula/sculta) makes 3D parts from a short text, such as a case for a board, and checks whether their surfaces are closed.
It works like REA: a program of its own that the user installs, with an MCP server that `find("sculta")` explains and `run("sculta:eval", ...)` uses.
Each chat has one, and it reads and writes only in the folder of that chat. Sculta uses the MIT license since v0.6.0; nothing of it is part of Hardwire.

With a terminal, try `sculta` first, then build123d or OpenSCAD. `probe.cad()` says what this computer has, and the skill `print3d-enclosure` how to use it. Three
scripts of that skill need nothing but Python: `stl.py` says whether a part can be printed, `render.py` draws it from all sides and cut open, and `pack3mf.py` puts several parts
into one .3mf file. A picture that a script draws in the folder of the chat comes with the answer of `run("script", ...)`, because not every
agent can open a file with one.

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

**One program at a time works with a board.** As long as Hardwire does, it holds a lock for that USB socket, so another Hardwire of
the same user leaves the board alone. If other programs use the boards of this computer too, `~/.hardwire/board-locks.json` says
which files they lock. Every Hardwire of this user reads it, whatever folder it keeps its data in. It then locks those files as well,
and if one of them is taken it says so and doesn't touch the board.

```json
{"*": ["/var/lock/board-{serial}.lock"], "10c4:ea60": ["/var/lock/esp32.lock", "/var/lock/{port}.lock"]}
```

In front is the USB serial number of a board, or its USB id, or `*` for all others. `{serial}` is that number in small letters and
without colons, and `{port}` the name of the port, such as `ttyUSB0`. A program that has locked a board itself and then starts
Hardwire puts the names of these files into `HARDWIRE_LOCKED`, separated as in `PATH`, or Hardwire would take it for somebody else.

**Before a flash** the image is read once. Its length, SHA-256 and chip are checked, and exactly those bytes go to the tool.

## Virtual boards

`sim:uno` is a device like any other: `flash`, `monitor`, `reset`, `pins`, `logic` and `screenshot` work on it. The firmware is the real
image, executed instruction by instruction.

| Runs in | Boards |
|---|---|
| the page (avr8js) | Arduino Uno, Nano and Mega |
| the page (rp2350js, with our own Arm processor) | Raspberry Pi Pico, Pico 2, Pico W and Pico 2 W; XIAO RP2040 and RP2350, Waveshare RP2040-Zero, Adafruit Feather RP2040, Arduino Nano RP2040 Connect |
| the page (our own engine, from the real boot ROM on) | ESP32, S3, C3 and C6: processor with its cores, memory, timers, flash, serial ports, pins, SPI, I2C, analog inputs, PWM, NeoPixels, SHA, AES and RSA; on the ESP32, S3 and C3 also [Wi-Fi inside the page](#wi-fi-inside-the-page); on the S3, C3 and C6 also the serial port on USB (`HWCDC`); on the S3 and C3 also sound over I2S; on the S3 also displays on 8 lines, PDM microphones and the motor unit MCPWM |
| the page (our own engine) | XIAO CH32X035: processor with its interrupt controller, timers, DMA, serial ports, pins, SPI, I2C, analog inputs, PWM, NeoPixels |
| Espressif's QEMU, if installed | ESP32-C5, C61, H2, P4: processor, memory, timers, flash, serial port |
| Renode, if installed | STM32F4 Discovery: processor, memory, timers, serial port |

No virtual board has Bluetooth, Thread or Zigbee, and apart from the ESP32, S3 and C3 none has Wi-Fi: a program that switches on what is missing stops with a message that says so. The ESP32
boards also lack cameras, displays on an RGB bus, touch pins, SD cards on SDMMC and USB as a device. The ESP32-C6 also lacks I2S0, MCPWM0, the unit for elliptic curves (ECC) and the LP core, so ESP-IDF programs with HTTPS need `CONFIG_MBEDTLS_HARDWARE_ECC=n` there. The first ESP32 has no I2S, DAC, pulse counter and MCPWM either, and it has
PSRAM only as an ESP32-CAM. On it only the clock ends a deep sleep, not a button. A program that waits for one of these hangs or starts again.

Each `flash` and each change of the wiring starts a virtual board with an empty memory. What a program has stored with `Preferences`, `EEPROM` or LittleFS is gone
then. `reset` keeps it, and on a real board it stays.

What can be wired to a board in the page, by its driver chip:

| | |
|---|---|
| Colour displays | ST7735, ST7789, ILI9341 with the touch chip XPT2046, and GC9A01, also with the touch chip CST816S |
| Other displays | OLEDs with SSD1306 or SH1106, e-paper with SSD1680 or SSD1681, character LCDs with 16x2 or 20x4 letters, TM1637, plain 7-segment digits |
| Light and sound | LEDs, NeoPixels, relay, SG90 servo, DRV8833 dual H-bridge, N20 DC motor, buzzer, a loudspeaker at a transistor, at a pin or at the amplifier MAX98357A, the microphones INMP441 and PDM |
| Power and wiring | bench power supply, batteries (LiPo, 18650, AA and 9 V), TP4056 1S LiPo charger breakout (with DW01A/FS8205A protection), voltage regulators in a TO-220 case (L7805, L7809, L7812, LD1117V33 and the adjustable LM317), resistors, fuses (glass and polyfuse), electrolytic and ceramic capacitors, diodes (1N5817, 1N4148, 1N4007 and zener diodes), BSS138 level shifter, breadboards with 170, 400 and 830 points |
| Switching and logic | NPN and PNP transistors, N-channel MOSFETs, the timer NE555, the shift register 74HC595, logic gates (74HC00, 02, 04, 08, 14, 32 and 86), the level shifters 74AHCT125 and 74HCT125, dual op-amps (LM358, MCP6002, TL072 and NE5532) |
| Input | buttons, switches, knobs, trimmers (3362P and 3296W), light sensor, phototransistor (TEPT5600), soil moisture sensor, TMP36, BME280, BMP280, MPU-6050, ADS1115, VL53L0X, HC-SR04, SHT40 |

Boards with a screen of their own bring what is soldered to them: an ILI9342C, a GC9107, a CO5300 or RM690B0 on four data lines, an ST7789 on SPI or eight data lines, the touch chips
FT6336, FT3168, CST816S, CST820 and CST9217 (16-bit I2C at 0x5A), the M5Stack Cardputer's 56-key 74HC138 keyboard matrix, and the M5Stack Cardputer-Adv's 56-key TCA8418 I2C keyboard (0x34 on GPIO8/9, INT on GPIO11). Compact boards like the ESP32-C3 SuperMini (`sim:esp32-c3-supermini`, 16 header pins, active-low blue LED on GPIO8, BOOT on GPIO9, 4 MB flash) and ESP32-S3 SuperMini carry their onboard LEDs and buttons too. The virtual DRV8833 and N20 DC motor implement the TI DRV8833 truth table, active-low `nSLEEP`, idle-high open-drain `nFAULT`, and both fast-decay (`PWM + LOW`) and slow-decay (`PWM + HIGH`) PWM speed/direction/brake/coast over shared part-to-part nets (`@`-wires); they do not model back-EMF, stall current, current chopping, mechanical inertia or thermal shutdown (thanks to [@r_davidjones](https://x.com/r_davidjones) for the rover testing and 20 kHz PWM bug report).

The shift register works by hand, as with `shiftOut()`, and over SPI, also several in a row. Its outputs are part of the circuit that is calculated, see below, and so is the whole timer. As a
blinker, a tone, a one-shot or a memory it keeps the times of the formulas in its datasheet to about 1 %. A tone above some kHz slows the virtual board down. All of this needs a board in the
plan: a timer alone with a battery has nothing to run it.

Any other part can be in the wiring plan and in the 3D view, as a `module` with pins of its own. What its outputs give can be set by hand, in the page or by an
agent. Without a simulator script, a module on a bus stays silent and `pins` lists it under `not_emulated`. For an I2C sensor that is not built in (such as a
16-bit command + CRC-8 sensor like Sensirion's SEN66 at `0x6B`, or a 9-byte framed sensor like DFRobot's SEN0466 at `0x74`), add `address` and `"sim": "sim/my-sensor.js"`
on the `module` (or `chip`) in `wiring.json`. The server serves the ES module from `GET /api/wiring/sim` strictly inside the project folder (blocking `..` and escaping
symlinks), and the board's worker runs its `write(bytes)` and `read()` handlers on the virtual I2C bus and renders any exported `inputs` as sliders. (Life-safety note: a DIY
carbon monoxide monitor using a sensor such as the SEN0466 does NOT replace a certified carbon monoxide alarm.)

For battery-powered builds, any part in `wiring.json` can also carry optional `avg_ma`, `sleep_ma` and `duty` (0 to 1, default 1) alongside peak `ma`, and the plan can name
`"battery": {"mah": 2000, "efficiency": 0.85}`. `wiring.py` keeps the peak `ma` supply-pin safety check unchanged and reports average current (`duty * avg_ma + (1 - duty) * sleep_ma`),
`total_avg_ma`, `estimated_hours` and `estimated_days` in `power` (noting that real runtime also depends on temperature, regulator quiescent draw and discharge curve).

Resistors, capacitors, LEDs, diodes, transistors, MOSFETs, regulators, op-amps, logic gates, timers, buttons, switches, knobs and analog sensors of a wiring plan are calculated as the circuit that they are, in
`js/sim/analog-mna.js`: a knob gives less when something takes a current from it, a capacitor needs its time, and an LED is as bright as its current makes it. If an LED or a transistor
gets too much current, or if there is a short circuit, the page says so, and agents find it under `warnings` in `pins`. What hangs together with any other part, such as a display on a bus,
has plain high and low levels instead.

A transistor is calculated after Ebers and Moll and a MOSFET with the square law, both with typical values from datasheets. So two transistors can also blink by themselves, or remember
something. Of 13 usual circuits, 12 have currents within 3 % of what ngspice says with the makers' models, and an amplifier stage is 6 % off. A zener diode keeps to the ranges in the datasheet
of the BZX84C, so below 5 V it is as soft as a real one: one of 3.3 V holds 2.6 V with 1 mA and 3.9 V with 20 mA. A fuse is a wire there, because on a virtual board none blows. A motor or a buzzer that a transistor switches
takes a current there like a resistor of 60 or 167 ohms. For a motor that is a guess, because no plan says what it takes. Its start and the spike when it is switched off are not part of that.
A loudspeaker has 8 ohms. It plays how often its current rises by more than 1 mA, so it can be wired either way round and behind a capacitor. How loud it is, and the sound of several notes at once, isn't calculated.
With fewer volts it turns slower: behind an NPN transistor as a follower it gets 3.5 of 5 V, and runs at 70 %.

A regulator loses as much as its datasheet says: from 6 V an L7805 gives 4.5 V, and an LD1117V33 still 3 V from 4 V. An LM317 gives what its two resistors say, also while somebody turns one of
them. Nothing comes back through a regulator, and what it gives it takes from its supply. `checks.py` also works out how hot it gets, and so it does for each
resistor, but the virtual board doesn't. From how many mA on a pin gives too much, `strength()` in there says for an LED, a resistor and a buzzer alike.
What a supply pin has to give is in `supplied()`: the `ma` of all parts on it, and what goes through resistors, LEDs and diodes, which `flows` in `circuit.py` works out.
A power supply or a battery can give 2 A, unless its name or its id says another number, such as 5V 10A, 12V 60W or psu_5v_10a.
A 9V block, AA cells and a coin cell give less: in `SIZED` of `names.py` each has the largest current for which a maker still shows a curve. What hangs on the pins of a board also counts at the battery or supply that feeds the board,
but not at one that only keeps its clock running (`clock` in `parts.json`) or only charges its battery (`charges`).
Many boards make their 5 V from VIN with a small linear regulator, which turns the rest into heat. In `parts.json` such a board has `linear`: the pin where more volts come in, and how many watts that regulator can take.
ST allows its Nucleo boards 450 mA at 9 V, so 1.8 W, and that is the number for all of them. Boards with a converter, such as an Uno R4, don't have it.
For the Nucleos ST also says how much may come in with other volts, only 250 mA above 9 V. These numbers are in `lets_in`, and the lower one counts.

The same sums say what a button, a switch, a relay, a fuse or a diode in the line of a supply has to carry. `past()` in `circuit.py` finds what only this part joins with the supply or with its ground, also through
more parts in a row, and `lined()` adds up what hangs there. What the name or the id of the part says counts first, such as Rocker switch 6A. Else it is `carries` in `parts.json`: 50 mA for a small button, 500 for a slide switch,
10 A for a relay. Of two parts side by side nobody knows how they share, so these stay quiet.
What hangs on the two sides of a changeover switch or a relay is never on together. So all sums are worked out for each way that these can stand, `stands` in `circuit.py`, and the largest one counts.

`carried()` asks the same of each transistor, and `opened()` whether enough gets to its base for that. Of one type some amplify two or three times as much as others.
So there the highest number in the datasheets counts, `amplifies` in `parts.json`, and only what surely is too little gets a warning.
`gated()` does the same for the gate of a MOSFET: many of them need 10 V there, `gate` in `parts.json`, and a board gives 3.3 or 5.
If a resistor from the base to E takes so much that the pin has too little left for the base, that one has to be larger, too.

`withstood()` compares what a capacitor gets with the volts in its name or its id. Only numbers for which capacitors are sold count (`RATED` in `names.py`): `c_12v` says to which supply it belongs, and not what it can take.
From a schematic these volts stay in the plan, in KiCad from any field of the capacitor and in LTspice from `V=25`.

Some chips also name a limit for all pins together, 50 mA for that of a Pico. `TOGETHER` in `checks.py` has the numbers, and `shining()` compares them with what surely is on at once, such as the segments of a digit.
A chip that is a part of its own, such as a 74HC595, has `together` in `parts.json`.
How many volts an LED needs is an estimate. So there is a warning if it is too much even with `VARIES`, 0.3 V, more for each of them, and the suggested resistor is enough also with 0.3 V less.
Each of these limits says which resistors it means and how many ohms they need at least (`advised()`). More ohms never break another limit, so `settled()` gives each resistor the most that anything asks for, and writes that into all warnings about it. If other resistors at these pins take more than half of what the chip may give, the warning names them, because then no resistor of an LED can help.

The check of a plan solves the same circuit in Python, in `currents()` of `circuit.py`, because it also has to work where there is no Node.js. There it is only about what goes through LEDs, resistors
and pins once everything has settled. Both have the same numbers for an LED, a diode and a pin. If you change one, change the other: `test_currents_are_those_of_the_virtual_board` holds them together.

An op-amp amplifies what is between its inputs 20,000 times, and its output gets as far as in the datasheet: with 5 V an LM358 ends 1.1 to 1.5 V below its supply, and an MCP6002 reaches both
ends. So amplifiers, comparators, triggers and oscillators work, also with a transistor in the loop. How fast a real one is and which voltages its inputs can take are not part of that. But
`checks.py` warns if those of a TL072 or an NE5532 can't get as far above its GND as they have to, such as with one battery and an input at ground.

An output of a logic gate has 45 ohms, as in the datasheet, and it turns when an input passes half of the supply. That of a 74HC14 turns at 55 % on the way up and at 35 % on the way down. So
adders, latches, flip-flops and oscillators work. How long a signal needs through a gate is not part of that.

A 74AHCT125 makes 5 V out of 3.3 V and lets go of its wire while `OE` is high. As long as `OE` is at ground, what only listens behind it counts as wired to the pin of the board itself: so it gets
what the SPI unit sends, too, and a strip of LEDs takes no more time than without the chip.

A character display without a backpack is as readable as its `V0` makes it: clear at 0.3 to 0.6 V, with empty boxes at 0 V, and with nothing on it from about 1.3 V on. That follows from the 4.5 V
that most datasheets have between its supply and `V0`, and how fast it fades is an estimate. If nobody can read it, the text for agents says so, and also what the program has written.

A knob or a trimmer can stand anywhere, such as at a sound or as the resistor that sets the gain of an op-amp. The check looks at both ends of its way: how many volts can come out there, and whether it
joins two supplies.

The contacts of a relay are part of the circuit: what hangs on them runs or stands still. A bare relay switches on at 75 % of its volts and off at a quarter. The contact of a relay module needs 5 ms to
get to its other side.

A phototransistor lets 0.33 mA through at 100 %, which is a light of 100 lx. Its resistor turns that into volts.

What a sensor or a module gives goes into the circuit behind it, too: a motion sensor can switch a transistor or a gate. What the outputs of a module give is set by hand.

A sensor, a display, a strip of NeoPixels, a servo, a relay, a driver or a `module` can get its power through a transistor, a switch, a button or a regulator. There it takes its `ma`, and it works while at
least the volts are left for it that it `takes`. Without power a strip and a display are dark, a sensor doesn't answer, and all of them forget what the program has told them. So a display that
the program sets up only at the start stays dark when its power is back, as a real one does. Electronic paper keeps its picture, a servo stays where it is, and a relay opens. The light of a
character display has pins of its own, A and K, so it can also be switched alone. Power and gaps of less than 0.1 ms don't count, because the capacitor beside each chip bridges them. So a strip
whose power comes in slow PWM stays dark. It counts with 1 mA for each pixel, what it takes when it is dark: what its light takes isn't part of that.

The supplies in that circuit keep their voltage. How far a real one sags when a motor starts is only estimated, to the first order: beyond what it is rated for in `parts.json`, a supply gives
no more current but less voltage. The page shows that beside the calculated values and calls it an estimate. If less than three quarters are left for the chip, the virtual board restarts
as a real one does. It names volts only if it knows what the parts take. For a DC motor nobody can say, so there it says no more than that the supply sags. What a real supply does within
microseconds, its capacitors, the length of the wires and disturbance from the motor are not part of it, and a board without a rating gets no estimate.

To save a battery, a sensor or a knob can get its power from a pin of the chip. It works while the program holds that pin high, and each time it starts anew.

In QEMU the watchdogs are off, as in Espressif's own `idf.py qemu`. The emulator isn't exact enough in time, and with them a harmless program
restarts at random. A program that hangs just goes silent there.

It has no USB port either. On a XIAO, for example, `Serial` is the USB port. So a board file can say under `sim.build` what a build for the virtual
board does differently: there `Serial` goes to the pins. `build` and `flash` take care of it.

QEMU has no other hardware than the table says. We tried 25 calls of the Arduino core there one by one, on every chip that Arduino builds for. An input never
changes, interrupts from pins never come, I2C finds no part, and I2S sends nothing. `analogRead`, `rgbLedWrite`, Wi-Fi, Bluetooth and both kinds of sleep never return
or crash. On most chips a program that has `analogRead` in it doesn't even get to its first line. What is true for one chip only, for example that nothing you send
reaches a virtual C5 or C6, stands among the traps in its board file. The board card says all this, so that an agent leaves these calls out of a test build.

The agent tests on the same virtual board you are looking at: Hardwire passes its calls to the open page. What is wired to it
comes from the chat's `wiring.json`. Without that file it has the parts listed in the board file (a screen, buttons, lamps, a knob), unless *Empty board* is switched on in the Virtual Screen strip to hide the standard demo parts and leave only the board's own soldered parts (`OWN[id]`) so breakout pins have no collisions.
A board with a screen of its own, such as the T-Display-S3, always has that one, and a plan adds to it.
Either way the board card shows them, so the agent knows the pins. Flashed or uploaded firmware (including files dropped on Virtual Screen, which upload to `/api/artifacts`) is remembered by `/api/artifacts` URL in `localStorage` by chat and board and reloads while its saved artifact remains available (Hardwire keeps the latest 40). Raw in-memory `{ name, bytes }` sources without a server URL are persisted in browser IndexedDB (`hardwire/firmware`, cleaned up when replaced, unloaded, or when the chat is deleted). If a remembered image cannot be reloaded (for example after a saved image is evicted), the board stays unloaded and shows the reason instead of silently booting a demo (thanks to [@r_davidjones](https://x.com/r_davidjones) for the feedback).

### Wi-Fi inside the page

The program talks to the registers of its radio as on a real board, and Espressif's own Wi-Fi software runs unchanged. What it hears comes from `js/sim/wifi/`: an access point with
WPA2, a guest who joins the network that a program opens, DHCP, DNS, the time, and a partner for ESP-NOW that sends back what it gets. The access point and the guest are ported from
[esp32sim](https://github.com/mikroverk/esp32sim). All of that runs in the worker of the board and opens no connection. A program that asks for anything outside is refused.

The user types the name and the password into the panel on the Virtual Screen. They stay in the worker until another program is loaded, and they are never read from the program. The
panel also asks the program for a page on port 80 and shows it in a frame without scripts, links and pictures. TLS, encrypted ESP-NOW and more than one partner are missing.

### Logic analyzer

`js/sim/logic.js` records the edges of up to eight pins, for the next 1 to 2000 ms of the chip's time, and keeps 65,536 of them. A program that moves a pin by itself is measured; Lazy edges from LEDC (on ESP32, C3, S3 and C6) and MCPWM (on ESP32-S3, the emulated family with MCPWM) are interleaved chronologically across all active channels and pulse units and are not collapsed into synthetic mega-pulses during a Logic capture, keeping multi-channel 20 kHz PWM frequency and duty steady across the full window. What a
hardware unit sends, such as SPI or a serial port, is worked out from its transfers and named in `reconstructed`, so its edges are exactly on time and never ring. The page draws them and
saves a `.vcd` file; an agent gets the events, the first error and a warning from the verb `logic`, and can pass `vcd: true` or a relative `.vcd` path to save the raw timestamped edges directly into the chat's project folder (returning `vcd_path` and `vcd_bytes` without inlining the VCD in JSON, while strictly blocking `..`, external paths and symlinks; suggested by [@r_davidjones](https://x.com/r_davidjones)). An error on I2C is an address or a written byte that nobody acknowledges. Whoever reads ends with a NACK too, and that is none. A probe knows only high and low, SPI is read on one data line in each direction, and of the
chip's serial ports it sees only the first one.

When an `.elf` file is present, agents and the Logic panel can also jump from an event to the source (idea from [jumperwire.dev](https://jumperwire.dev) by [@ullnorse](https://x.com/ullnorse), thanks!). Three things stay apart: what the bus did, such as a NACK; `where`, the line that touched the hardware, often in a driver; and `caller`, the project's own line that led there. Why it went wrong is none of these, and Hardwire doesn't guess it.

`js/sim/calls.js` follows the calls at the moment of each edge. On an Xtensa (ESP32 and S3) the register windows and the stack are enough. RISC-V (C3, C6 and CH32X035) and Arm (Pico and Pico 2) take a table of how each function goes back to its caller. `crashes.py` makes it from the debug information with the toolchain's `readelf`, and the page loads it together with the program. Each step has to come to the place right behind a call, or the list ends there. `crashes.py` then looks up all addresses at once with `addr2line`, including functions that the compiler has put into others. Code that was fetched into the project, in folders such as `.pio`, `managed_components` or `libraries`, doesn't count as the project's own. What isn't certain is left out:

* An interrupt handler or a task of a library has no caller in the project. The same goes for a transfer that a driver starts from there, such as queued SPI with DMA. Then `caller` is null, and `calls` shows the way that is known.
* What a button, a sensor or a unit of the chip does by itself has no `pc`: PWM, for example, or the next byte from a FIFO of the Pico's SPI.
* On RISC-V and Arm, a function whose last act is a call leaves by a jump, and the stack forgets it. It is still named if only one jump can have led on. Behind a call through a pointer it can be missing: when an Arduino interrupt handler on a C3 ends with `digitalWrite()`, its `caller` is null, too.
* AVR has `where` but no calls. On an Uno the `Wire` library sends from its own interrupt anyway. The RISC-V processors of an RP2350 have no calls either.
* On `CH32X035` all this covers pins that the program moves itself, because its hardware I2C, SPI and UART lanes are not reconstructed in `logic.js` yet.
* It takes `addr2line` and `readelf` of the toolchain. Without debug information there are names of functions at most, and on RISC-V and Arm few calls or none.

## Protections

- It listens on 127.0.0.1 only and checks `Host`, `Origin` and a cookie on every request, the WebSocket too. Otherwise any web
  page you have open could drive your boards.
- Hardwire's own `erase` and `fuses` commands ask you first every time, because erasing a board or burning its fuses can't be undone. An ordinary build, flash or reset
  doesn't ask, and an agent with its own terminal can still run flash or fuse tools directly under its own permission mode.
- Every program is started with an argument list, never through a shell.
- "Open in" below a case starts a slicer that Hardwire has found itself. The page can only choose one of those, and hand over a .3mf file with nothing in it but the case:
  one with settings could bring a script along that the slicer runs. The file goes into the folder of the chat.
- Keys are in a file that only you can read. They never go to the page, the log or an agent that doesn't need them.
- In a call, the sound goes from the page to Hardwire, and from there to whoever hears it. The page gets neither a key nor an address, and can only choose among the ways that Hardwire offers.
  The addresses of OpenAI, xAI and Google are fixed in `speech.py`, and those of Qwen and of local servers are the ones in Settings. Cloud providers are reached over TLS only. No redirect is
  followed, and no address in an answer is ever fetched. A live voice also gets the last 4,000 characters of the chat, the names of your boards and what the agent answers. From a
  chat with a model on your own computer, a provider gets that only if you have chosen its voice in Settings. If the browser itself hears, the sound doesn't go to Hardwire: Chrome and Edge
  send it to their maker, unless they have your language on your computer.
- The virtual Wi-Fi has no way out: it is a part of the emulator, not a proxy. A page that a program serves there is shown in a sandboxed frame, as text with a few plain tags.
- The microphone of your computer is on only during a call, while you dictate, or while you have switched it on for a virtual microphone. A call belongs to one chat: if you open another one
  or close the page, it ends and the microphone is off. The one for a virtual microphone goes off as soon as that one is out of sight or its program stops, and only the virtual chip in the
  page hears it.
- The camera of your computer is on only while you take a photo for *Check my build*. It goes off as soon as you have taken it, go back, or close the dialog or the page, and the photo stays in the page until you send the message.
- Looking up a part sends its name to The Pi Hut, Pimoroni, AZ-Delivery, Wikipedia and Wikimedia Commons, to M5Stack or LILYGO for their own products, and to GitHub
  when an agent searches for its size or a CAD model. Product pages, datasheets, pictures and files on GitHub are opened by their address, and with the
  page of a project there comes the list of its files. Nothing else is sent. A switch in Settings turns it off.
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

What has been run, as of 31 December 2026. Everything else on this page is written but not tried. Version 1.1 as a whole was run on Linux on both x86-64 and ARM64 (Python 3.11, 3.12 and 3.14; Node 22; Chromium and Chrome).
On macOS only a part of it was run, see the first row, and on Windows nothing. A row that doesn't name 1.1 is from an earlier version, and only [the tests](#the-tests) were run again.

| | Run and seen | Not tried |
|---|---|---|
| Systems | Linux (x86-64 and ARM), macOS 26 (Apple silicon, with Python 3.13 to 3.15). 1.2.0 on a Mac with macOS 26.6 and Chrome 159, without Node.js: `install.sh`, `hardwire mcp` with a picture of the wiring in 3D, the virtual Uno, a case that the page made for an agent, and the work mat as a PDF for A4 and US Letter. The page for voice calls opened there, but nobody called. Windows 11 in a virtual machine (x86-64, without a graphics card): `install.ps1` took 90 seconds and no administrator; a new terminal found `hardwire`, and Edge opened by itself; the 3D view with a case; 18 parts from an order, a mail and a spreadsheet; arduino-cli and the core of the Uno, installed while Hardwire ran; a sketch that an agent with a scripted model wrote, built and put on the virtual Uno; lines from a USB serial adapter; the end with Ctrl+C; and the tests, except for those that need a shell script, a pseudo terminal or Node.js. Windows' own Python 3.11 and 3.14 under Wine 11: an agent program from npm. Linux without a screen: started over `ssh -L` with `--no-open`, and its link opened in Chromium at the other end | a Raspberry Pi; 1.2.0 on macOS with a real board, with a call, or with a build program; Windows with a real board, with a graphics card, or on ARM |
| Updates | with the real uv (0.9 and 0.14) and releases from a server on the same computer: a newer version, a broken one that changed nothing, a restart, another port, the end, and `hardwire update`; on Linux (x86-64 and ARM), on macOS 26, and on Windows 11 in a virtual machine, there without the other port. Updating an older version from the public v1.0.0 release on GitHub worked on Linux and macOS | updating from GitHub on Windows |
| The app for the tray, in `tray/` | on Linux, the `.AppImage` is built in Ubuntu 22.04 so that the app and its libraries work with glibc 2.35. Without a tray host (`StatusNotifierWatcher`), the window stays open and appears in the taskbar even when it loses focus. On x86-64 and ARM64 it opened a window offline without a tray or a session bus, and quit on a signal. Earlier builds: Ubuntu 24.04 on x86-64 and on ARM, each with its `.AppImage` on a virtual screen: in a home folder with neither uv nor Hardwire, one item of its menu got uv from astral.sh and installed Hardwire, once with curl and once with only wget. Then it opened Hardwire, stopped it, and started it again and updated it to a 1.0.1 when that was pressed in the page. It left Hardwire alone while a flash was played and while Hardwire stood still, and left nobody behind at Quit and at the end of the session. A script played GitHub | a release on GitHub, a desktop on a real screen, KDE. On macOS and Windows nobody has linked or started it, and there is no ready-made app for them: only the compiler and its lints have accepted the code |
| Set up by an agent, with `SETUP_WITH_AGENT.md` | on Linux (x86-64), in an empty home folder, with Codex and Node.js there but not the adapter: GPT-6.2 Sol installed Hardwire, the adapter, arduino-cli and the core of the Uno, asked one question in between, and built a first program. 4 minutes. And without that: with Hardwire, Codex and its adapter, but no build program, "Make the LED blink, and show me the serial output." led to arduino-cli, the core and a blinking LED on the virtual Uno, four times in 72 to 99 seconds. On a new Mac with Apple silicon, the commands that Hardwire names led to a program for the Pico in 64 seconds, and for the Uno to the hint that Rosetta is missing. The repository came from a web server on the same computer, because it wasn't public yet | macOS, Windows, another agent |
| Browsers | Chromium on Linux; Firefox 162 and WebKit 27.2, the engine of Safari, on macOS: virtual Uno and Pico with display and button, every tab. Firefox 162 and WebKitGTK 2.52.6 on Linux: the first start, every dialog, the 3D view with two builds and their cases, the build guide, the parts, and all demos of the Uno, Nano, Mega, Pico, Pico W, Pico 2, of the ESP32-S3 and C3 as DevKit and as XIAO, and of the XIAO CH32X035 | Safari itself, phones; in Firefox and WebKit, what is new in 1.1 |
| Agents | Codex, with GPT-6.3 Astra and GPT-6 Luna, from one request each: planned the wiring, wrote and built the program, turned the knobs, pressed the button and read the screen of the virtual board, on the Uno and on the ESP32-C3; found and fixed the cause of a crash; read a PDF invoice into the parts list; let helpers write and test two programs on two virtual boards at once; said what is in an unknown flash dump; took a game from an open-source project on GitHub, fitted it to the Uno and kept its licence. With GPT-6.2 Sol, from "I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty." and nothing else: chose the parts, wired, programmed and tested a gadget on the virtual XIAO ESP32-S3, and then moved it to Waveshare's AMOLED board, once to the virtual one and twice to a real one. Claude with Opus 5.6 and Antigravity with Gemini 4 Neon did the same, from the same two messages, on the virtual XIAO and on the real AMOLED board. Claude, with Opus 5.5 on macOS: the first of these tasks, on the virtual Pico. The real Grok Build, 2.0.30 from its maker's script and 1.0.121 from npm, but with a scripted model in place of Grok: a whole task on the virtual Uno, from the plan to a picture of the display, then another model, a stop, a crash and a restart of Hardwire. Grok Build 2.0.30 with Grok 4.7 itself: the sentence about the plant on the virtual XIAO ESP32-S3, where it built three times, dried the soil, looked at its own screen five times and was done after 6 minutes; a small face for the desk that shows how warm and how humid it is, in 4 minutes, moved to the virtual AMOLED board in another 4; what is in a photo; a helper; a stop; and going on in the same session after a restart of Hardwire. And a blinking LED on the virtual Uno in 75 seconds, for which it installed the missing core by itself | what Grok made on a real board |
| API keys, local models | our agent against a scripted model server (including OpenRouter, DeepSeek and Qwen / Alibaba Cloud Bailian presets: `/models` discovery, streaming tool calls with `reasoning_content`, `401` key rejection, and Qwen HTTPS `base_url` override and fail-closed validation); with a real Ollama 0.40.26 the list of models, the start of an answer, and a clear error when the server ended in the middle of it. Muse Glimmer 1.5 with 30 billion parameters, on a test version of our own model server: the first task above, on the virtual Uno, from one message. OpenRouter's own server refused a wrong key, and the page said so | a real API key (including live paid DeepSeek or Alibaba Cloud Bailian keys) |
| Voice calls | new, on Linux (x86-64), with sentences that a synthetic voice had spoken and an agent with a scripted model. With real keys: the live voices of xAI (`grok-voice-latest`), Google (`gemini-live-1`) and OpenAI (`gpt-realtime-2.1-mini`) heard the sentence, gave it to the agent, told its answer, and went silent when they were talked over. Their first sound came 0.5 to 2.7 seconds after the end of the sentence. Their text to speech and speech to text worked, too. The voice of xAI also from the page, in Chromium. Without a key, in Chrome 158: its own speech recognition and voice, hands-free and with the space bar, and the word stop in the middle of an answer. With a made-up key, OpenAI, xAI, Google and Qwen said no, and Hardwire said that the key was refused. Qwen and a local server with a live voice: against a scripted provider | Qwen with a real key; `gpt-realtime-2.1`, which calls with OpenAI use; a real local server that can hear and speak; a real microphone beside real loudspeakers, where the voice comes back in; Edge, Safari, Firefox and phones; macOS and Windows |
| Building | arduino-cli for AVR, RP2040, RP2350, ESP32 (versions 3.3.11, 3.3.12 and 4.0.0 of its core), ESP8266, STM32 and nRF54L15, with libraries; PlatformIO for the Uno, the ESP32-C3, the ESP32-S3, the micro:bit V2, the XIAO SAMD21 and the XIAO RP2040; ESP-IDF 6.1.1 for the S3, C2, C3, C5, C61, H4, P4 and S31; Pico SDK 2.2.0 for the Pico and the Pico 2. The programs then ran on virtual boards, except the ones for chips that have none, such as the C2, H4 and S31, and the ones from PlatformIO for the Uno | ESP-IDF 5 |
| `.elf` files | on Linux (x86-64): dropped on the page in Chromium, programs for the virtual Uno, Mega, Pico, Pico 2, ESP32-C3 and S3 ran, and after a reload the one on the Uno ran again. By `flash`: on the virtual C6 in QEMU, on the ESP32 when it still ran there, and on the STM32F4 Discovery in Renode. Files for another processor or chip, damaged ones and the usual one of an ESP32, which has no boot loader in it, were refused with the reason | a real board; macOS, Windows; for nRF52840, SAMD21, RA4M1, Teensy and CH32V the image was only compared with that of objcopy, not run |
| STM32WB07 | without the chip, on Linux (x86-64): the `.elf`, `.hex` and `.bin` file of ST's UART example for the Nucleo-WB07CC gave the same image, and a Bluetooth program of 227 KB passed the check before a flash. Files that are too large, and an `.elf` for another address or processor, were refused. probe-rs 0.32 and st-flash 1.9 understood their commands and then looked for a debug probe. OpenOCD 0.12 loaded its scripts for the chip. Hardwire found STM32CubeProgrammer 2.24, whose help has every option that it uses | a real chip: flashing, reading, erasing and debugging it |
| Virtual boards | Uno, Mega, Pico, Pico 2, Pico W, Pico 2 W, ESP32, S3, C3, C5, C6, C61, H2, P4, STM32F4 Discovery: flash, serial output, restart; on the ESP32, S3 and C3, in QEMU and in Renode also halt, registers and memory. QEMU also has an H4, but FreeRTOS doesn't get past its start there, so Hardwire doesn't offer it | |
| Other boards with an S3 or a Pico chip in the page | in Chromium on Linux, with Arduino programs: Nano ESP32, S3-Zero, ESP32-S3 SuperMini, Feather S3, XIAO RP2040, XIAO RP2350, RP2040-Zero and Feather RP2040 with an ST7789, an SSD1306, NeoPixels, two buttons and a knob; AtomS3, Cardputer (screen plus 56-key 74HC138 keyboard), Cardputer-Adv (screen plus 56-key TCA8418 I2C keyboard at 0x34 on GPIO8/9 with GPIO11 interrupt, both Cardputer models verified in Node.js and Chrome SwiftShader with the official M5Cardputer Arduino library) and Heltec with their own screens, through the libraries that their cards name. In Node.js, with MicroPython 1.30.0: the Nano RP2040 Connect with the same parts | a real ESP32-S3 SuperMini, Cardputer or Cardputer-Adv; Cardputer-Adv's ES8311 audio codec and BMI270 IMU are not simulated |
| ESP32-S3 and C3 in the page | in Chromium: Arduino sketches with an ST7789, an SSD1306, 16 NeoPixels, two buttons and a knob; the T-Display-S3, the CoreS3 and Waveshare's AMOLED board with their own screens, the last one also with LVGL 9.6.1 and touch; a gadget that goes into deep sleep and wakes up by its button and by the clock. The files of four plant gadgets for the AMOLED board ran on the virtual and on the real one, and printed the same, except that one of them finds no sound chip on the virtual one. In Node: our examples and seven plant gadgets with the newest libraries, built with version 4.0.0 of the Arduino core; 40 calls of the core, which gave the same with 4.0.0 as with 3.3.12; an ESP-IDF 6.1.1 program prints the same as in QEMU | any other program on a real board beside it, and the two pictures side by side; ESP-IDF in the page |
| ESP32-C6 in the page | in Chrome (SwiftShader) and Node.js on Linux x86-64: real boot ROM (`esp32c6-20220919`) with the freestanding face demos on `esp32-c6-devkitc-1` and `xiao-esp32-c6`, plus compiled Arduino 3.3.11 sketches exercising UART0, native USB Serial/JTAG (`HWCDC` including `while(!Serial)` and lines over 64 bytes), MNA LED and RC-capacitor ADC reads, LEDC PWM, hardware I2C0 (`BME280`, `SSD1306`, absent `0x55` NACK with Causal Logic Analyzer ELF resolution), SPI2 displays (240x240 and Waveshare 172x320 ST7789), RMT NeoPixels, NVS persistence, `tone()`, PMU light sleep (timer, GPIO and UART wakeup) and deep sleep (timer and `EXT1` wakeup with `LP_AON.GPIO_HOLD0`), `ESP.restart()`, and fail-closed stop on radio access | a real ESP32-C6 board beside it; Wi-Fi 6, BLE, Thread, Zigbee, I2S0, MCPWM0 and the LP core are not simulated |
| ESP32 in the page | new in 1.1; before, it ran in QEMU. In Chromium on Linux: the demo with an ST7789, 16 NeoPixels, two buttons and a knob, and a sketch that Hardwire built with arduino-cli, flashed and read, and whose crash it explained with the function and the line. In Node.js, with programs of the Arduino core: a timer, an OLED on I2C, stored values, light and deep sleep until the clock ends it, a servo, and each speed of the processor from 10 to 240 MHz. Also Tasmota 16.1.0 on the ESP32-CAM: it found the 4 MB of PSRAM and switched the flash LED | a real board beside it, ESP-IDF |
| Wi-Fi and ESP-NOW in the page | new in 1.1, on the ESP32, S3 and C3 with programs of the Arduino core (versions 3.3.11 and 4.0.0). In Node.js: one program joined a WPA2 network, got an address and the time, got no connection to example.com, and served a page with a button that switched its lamp; another opened a network, and a guest joined it and got its page; a third sent a message over ESP-NOW and got it back. A wrong password, damaged frames and Bluetooth were refused. In Chromium on Linux, 1280 x 800 and 1440 x 900: the panel while the board changes, a program on an S3 that joined, served its page and printed ten lines a second meanwhile, and on a C3 a network of its own with a guest, and ESP-NOW | a real radio beside it; other programs with Wi-Fi, such as one with MQTT, and ESP-IDF |
| Logic analyzer | new in 1.1. In Node.js: I2C of an OLED and a BME280, SPI of displays on the Pico, ESP32, S3 and C3, the serial port of the Uno, and that of the three ESP32 chips from the first letter of their boot ROM on, PWM, and a sensor that isn't there. PyVCD read the `.vcd` files. In Chromium on Linux: recorded, zoomed, measured and saved on the virtual Uno; the serial port of an S3 while it was in the virtual network. The verb `logic`: the serial port of an ESP32. With 1.1.20 on Linux x86-64: closed-loop causal I2C diagnosis on virtual `waveshare-s3-amoled-1-8` captured `0x35 WRITE NACK` with batched ELF resolution (`i2c_ll_start_trans at i2c_ll.h:640`) in Node.js and Chrome SwiftShader, verified the 1-line fix (`0x34` ACK, `PMIC_ID=0x4A`) virtually, and flashed the identical binary onto the physical Waveshare board via Hardwire (reading `PMIC_ID=0x4A` over USB, 20.55 s end-to-end) | a real analyzer beside it, the files in PulseView or GTKWave, an unscripted agent session finding a mistake with it, or call-stack unwinding past ESP-IDF HAL frames |
| XIAO CH32X035 in the page | in Chromium, Firefox 162 and WebKitGTK 2.52.6 on Linux: our demo with an OLED, LEDs, a buzzer, a button and a knob. In Node.js also a display on SPI, a BME280 on I2C, and Seeed's own Blink and boot loader | a real board; a program built with the Arduino core for it |
| Case | the .stl file for every board and for six builds has two closed bodies, the base and the lid, and no part is inside another or in a wall. In Chromium on Linux: planned for a keychain with six parts, shown in all four ways, made larger for a battery, saved; and for a plant gadget with a soil sensor, whose cable leaves through a notch. The .3mf file: lib3mf 2.5.0 reads it in strict mode without a warning. Bambu Studio 2.9.2 and OrcaSlicer 2.5.3 sliced two cases for a P1S with PETG, and SuperSlicer 2.5.59 sliced one. In Chromium on Linux, *Open in Bambu Studio* opened a case in the real Bambu Studio, with both parts on the plate | printing one; the numbers for other nozzles and filaments; a slicer on macOS and Windows; OrcaSlicer, PrusaSlicer, Cura and SuperSlicer started by the button |
| Your own STL part | On Linux, the wiring and case tests measured binary and ASCII files and checked the fit. Chromium with software rendering showed a 28 × 28 × 15.5 mm dial on the desk and in the translucent, solid and exploded views. A damaged file left the built-in drawing in place. No physical print. |
| Wires in a case | in Chromium on Linux (x86-64, without a graphics card): 21 builds with 398 wires, in the closed and in the exploded case. None goes through a part, a wall or the lid. A case with a wall between its two parts shows its wires as dashed lines. With 1.1, six of these builds again, on ARM | Firefox and WebKit; whether a real wire is soft enough for the way in the picture |
| The 3D view on a slow computer | new in 1.1, in Chromium on Linux, without a graphics card and with only two cores of the processor: the picture has half the pixels along each side while you turn it, and all of them when it rests | a laptop with a small graphics chip, a phone |
| The printed case for an agent | new, on Linux (x86-64): a case for the Hosyond ES3C35P with room for a battery and a pocket for a magnet. Hardwire found no Node.js and asked its open page, in Chromium, Firefox 162 and WebKit 27.2. All three made the same file as Node.js 22, byte for byte. Node.js 22.7 and 24 could make a case too, 22.6 and 20.19 could not. Stopping it, and closing the page meanwhile. On macOS 26.6 without Node.js, in Chrome 159: the picture, and a `.3mf` file whose two parts are closed | printing one; Safari itself; macOS with Node.js; Windows |
| A part of any shape | new in 1.1, on Linux (x86-64): a stand for a XIAO ESP32-S3 and an OLED, which leans back and has a front that snaps on, drawn with build123d 0.13 and 0.15. Both its parts are closed, no part of it is where a board, the display or the plug is, and it stood around their models in the 3D view in Chromium. lib3mf 2.5.0 reads the .3mf file of `pack3mf.py` in strict mode without a warning, and Bambu Studio 2.9.2 and OrcaSlicer 2.5.3 sliced it without supports. The examples of the skill with build123d, with OpenSCAD 2021.01 and 2026.12.29, and with plain Python. `stl.py` read .3mf files of build123d, OpenSCAD, Bambu Studio and OrcaSlicer. On ARM the three scripts gave the same files, byte for byte | printing one; an agent that does all of it from one message; macOS and Windows |
| A Raspberry Pi in a wiring plan | new in 1.3, on 1 January 2027, on Linux: the 3 B+, the 4, the 5 and the Zero 2 W. The 40 pins of the header have the numbers that they have in the symbol of KiCad, and sizes and sockets are from the drawings of the maker. The template of KiCad for a board on top of a Raspberry Pi became a plan with one. In Chromium: the 3D view with the numbers beside the header, the build guide, and a parking helper with a display, a button and a distance sensor in its case. In Node.js: plugs get into every socket of its cases, but how large a plug for HDMI can be, we could only guess | wiring a real one after such a guide; printing such a case, and how warm it gets in there |
| Schematics from others | new in 1.3, on 1 January 2027, on Linux. 290 schematics in the formats of KiCad 6 to 10 that both can read, out of 93 open projects: in 282 Hardwire found the same nets as the command line of KiCad 10.0.9. The other eight have buses, which it doesn't follow and names. 411 files of KiCad and 1,410 of LTspice, one after the other: none crashed it, and 1,744 became a plan. 874 of these are exactly the circuit in the file. For the other 870 the answer names what is left out, changed or guessed, which is mostly the pins of an LTspice symbol. 77 had no parts, more than 76, or were none of these formats. On a Raspberry Pi 5, with 882 of them, it typically took a quarter of a second, and 2.5 seconds at most. 16 examples exported to KiCad came back with the same parts, settings and warnings. In Chrome: an NE555 blinker dropped as `.kicad_sch` and as `.asc`, and a picture of it handed to the message box | a breadboard that somebody has built from one; the file of an LTspice newer than those in open projects |
| Photos of drawn circuits | new in 1.3, on 1 January 2027, on Linux. 21 photos of circuits that nine people have drawn by hand, from the [CGHD dataset](https://huggingface.co/datasets/lowercaseonly/cghd): blinkers with an NE555 or two transistors, relays with a transistor, an Uno with a level shifter, a button at a Raspberry Pi, and a motor bridge with 22 parts. Nine of them were taken at an angle, in the shade or of creased paper. GPT-6.3 Astra in Codex, and Claude Opus 5.6 and Gemini 4 Neon with the same instructions and tools in another agent program, read them 107 times in all, in part while we still worked on the instructions. Compared pin by pin with netlists that we had written for them, no part, no line, no crossing and no polarity was misread. One number was read in two ways, a 300 that looks like a 360, and each answer that took 360 said that it is unclear. In three photos we had built in a mistake: an electrolytic capacitor the wrong way round, 12 V at a pin for 3.3 V, and an LED without a resistor. All 21 answers to these named it. Where an agent had corrected such a mistake in the plan, it said so | drawings with more than 22 parts; small models; a breadboard that somebody has built from a photo |
| Circuits that nobody had used before | new in 1.3, on 1 January 2027, on Linux. A second round, after the instructions in the row above were done: eight other circuits, chosen before anybody read them. Five are photos of hand-drawn ones from the same dataset, by lot, one of them among those with a MOSFET. One is a quick sketch there on crumpled paper. Two are printed: a [USB power supply](https://web.archive.org/web/20130206115414/http://www.sparkfun.com/datasheets/Prototyping/USB-Breadboard-PowerSupply.pdf) with a resettable fuse that is drawn like a resistor, and a lamp dimmer from the textbook [Lessons In Electric Circuits](https://www.ibiblio.org/kuphaldt/electricCircuits/). Besides the power supply they have 4 to 15 parts, and one of them has a microcontroller with 40 legs and a display. The same three models read each of them once, so 24 first readings (excluding two later retries), compared pin by pin with netlists that we had written before. Our exception-adjusted recognition score was 23 of 24, with three named exceptions: on the high-voltage generator all three intentionally omitted the transformer and high-voltage side, on the microcontroller board all three inferred undrawn chip power connections, and on the USB power supply the importer itself needed follow-up cleanup (it added extra power supplies beside those in the drawing, warned of potentiometers that need no supply on two others, and refused a 1-pin part). In the remaining reading, of a mixer, an electrolytic capacitor was flipped: the agent wasn't sure about its symbol, took what works, called the plan a draft and asked. In the sketch, a knob turned to zero destroys the transistor. All three said so, and asked before adding a resistor. All of this is fixed, and the instructions explain that symbol now. Then GPT read the mixer and the USB power supply once more, and both plans were as drawn | badly scanned schematics, and sheets of a service manual; small models |
| *Check my build* | new in 1.5, on 2 January 2027, on Linux. In Chromium 161 and Firefox 162, with a camera that the browser only pretends to have: it went off each time that it had been on, also when the dialog or the page was closed in between. In WebKit 27.2, the engine of Safari, everything but the camera: without one, the dialog says so and takes a file. After 40 openings each, without a photo and with one from a file, from the camera or dropped, Chromium had no more of the dialog in its memory than after 5. Then the answers, for four pictures of a finished build with 31 steps. We had drawn them to look like photos, with grain and in warm light, two of them at an angle. Two have three mistakes: a wire one hole beside its own, a missing ground wire, and an LED the wrong way round. GPT-6.3 Astra, through Hardwire and Codex, gave 2 answers, in 61 and 67 seconds. With the same message and instructions, but in another agent program, Claude Opus 5.6 gave 9 and Gemini 4 Neon 8, in 7 to 38 minutes, in part while we still worked on the instructions. All 10 answers about the pictures with mistakes named the wire and the missing one. Which way round the LED is can't be seen in them, and all 10 said so. In 3 of its first 4 answers about these pictures, Gemini also called something wrong that is right, each time with high certainty: twice a resistor, once the ground wire of the board. So the instructions now say that it is certain only where it sees the foot of a plug, and that you count the holes, or read the name of the pin, before you move anything. With them it read both pictures once more, without a false alarm. The 9 answers about the pictures without mistakes raised no false alarm, and none of the 19 said that a build is safe. Before the message had its list of holes, no attempt got as far as an answer, and later at least three looked on until our limit of 60 or 70 steps | a photo of a real breadboard; a real camera or a phone; Safari on a Mac or an iPhone; small models; Claude with the last wording of the instructions |
| KiCad | new in 1.1. The command line of KiCad 8.0.8 and 9.0.8 read 21 schematics with 284 parts, 15 of our 16 examples among them, and found the same nets as Hardwire. KiCad 10.0.9 opened, printed and saved 4 schematics with 49 open points, and all of these came back into the plan. In Chromium on Linux: the schematic and the netlist saved from the build guide | a circuit board made from one, the netlist in KiCad itself |
| A build guide as one file | new, on Linux, with the processor drawing the 3D view: four builds with 3 to 13 parts, one of them with a printed case and one with 3D models of its own, saved in Chromium 161 (x86-64 and ARM). Each file has 1.8 to 1.9 MB. From the disk they opened in 3D in Chromium 161, Firefox 162 and WebKit 27.2, asked for nothing, and reported no error. In each of these browsers: a step in 3D, a tick that was still there after opening it again, the page on a screen as narrow as a phone, the schematic for KiCad, the .stl of the case, and the whole guide where no script may run. In Chromium also as a PDF, with a picture where there is no WebGL, and two of the files dropped back into Hardwire. Saved in a Chromium without WebGL, three builds had a diagram of the wiring in them, or a picture in 3D if the server had a Chromium of its own | Safari itself, a real phone, Windows, macOS |
| The parts you own | GPT-6.2 Sol, from one message with an order as PDF, an Excel list, a mail, a photographed receipt, a photo of six boards (5 MB) and a sentence: 32 kinds of parts, every number right, in 60 and 62 seconds. Then it built something for the desk from them, and as a new agent something for the kitchen, both on the virtual XIAO ESP32-C3. Five other files, with a note and a photo of an Arduino kit: 33 entries in 56 seconds, all 27 numbers on the papers right, and then a gadget for a plant from these parts. A scan of four orders: 39 seconds, all right. Without an agent: order papers in nine layouts; on a tenth, a very narrow one, the numbers are right but the names garbled. The smaller copy of a photo in Chromium, Firefox and WebKitGTK | another model with these files; photos in the format of an iPhone (HEIC) |
| The circuit of a wiring plan | in Chromium, Firefox 162 and WebKitGTK 2.52.6 on Linux: volts and milliamps in the 3D view while a program dims an LED on the virtual Uno, and the warning for an LED with a resistor that is too small. In Node.js, compared with formulas: dividers, LEDs, a capacitor that fills, on the Uno, the Pico, the ESP32, S3 and C3 | the same circuit with real parts beside it |
| Fast games and animation | the guide `fast-graphics` that an agent opens, built from exactly its code. On a real XIAO ESP32-S3 and an ESP32-C3, with nothing connected: how long drawing and sending take, for example 84 pictures a second of a race with 240 x 240 pixels and 58.7 with 368 x 448. In Node.js on virtual boards, with a look at the picture: the ESP32-S3 with an ST7789, ILI9341, GC9A01 and with the displays of Waveshare's AMOLED 1.8, the Hosyond ES3C35P and the T-Display-S3; ESP32, C3, C6, Pico, Pico 2 and Uno; tilt, buttons and sound. No picture is torn when a panel reads its rows 60 times a second | a real display, its TE pin, a real motion sensor; STM32F4, CH32, ESP32-S2, C5, H2 and P4 were only compiled |
| E-paper, sensors, sound | in Chromium on Linux: the weather station with e-paper, BME280, MPU-6050 and ADS1115, and the parrots with INMP441 and MAX98357A on the Pico and the ESP32-S3, which hear a recorded voice through the microphone of the page | real parts beside them |
| VL53L0X ToF distance sensor | I2C 0x29 register model (paged bank 0xFF, NVM strobe, single/continuous/timed ranging, out-of-range 8190, default offset 0 mm because measured offsets varied between units (two boards: +7.16 mm and −6.20 mm at 200 mm; set offset to match the board), distance-dependent Gaussian noise (sigma = 1.58 + 0.0000056 × d² mm, scaled by the noise control), runtime 0x8A address change) on virtual ESP32-C3 checked in Node.js (contributed by `@juice1492`, tested with Pololu 1.3.1 and Adafruit 1.2.5 sketches) | a real sensor; XSHUT and GPIO1 pins, real NVM/SPAD calibration and non-fixed signal/ambient rates |
| HC-SR04 ultrasonic distance sensor | TRIG/ECHO pulse model: a TRIG pulse of 10 us starts a measurement (9 us are enough, because a wait of 10 whole microseconds can be that short), ECHO goes high about 450 us later for the round-trip time (2 x distance / speed of sound, 343 m/s at 20 degrees C, adjusted by an air temperature control), and stays high about 38 ms below 20 mm or beyond 4000 mm. Controls for distance, offset, noise scale (distance-dependent Gaussian noise, sigma = 0.47 + 0.0000023 x d^2 mm, fitted to one unit from 50 to 1000 mm) and temperature. Wiring check: ECHO is a 5 V output, so ECHO straight to a 3.3 V pin is an error, and VCC below 4.5 V is a warning. Checked in Node.js with pulseIn and NewPing 1.9.7 sketches on virtual ESP32-C3, with pulseIn on a virtual ESP32, and with a program that waits as `busy_wait_us(10)` does on a virtual Pico | measurements beyond 1 m, a second unit, the echo delay and the no-echo pulse (typical values); side reflections, beam width and the uneven clustering of readings about 4 mm apart that one unit showed are not modeled |
| SHT40 temperature and humidity sensor | I2C 0x44 command model (also 0x45 and 0x46; SHT41 and SHT45 use the same commands): 0xFD, 0xF6 and 0xE0 measure with high, medium or low repeatability and answer after at most 8.3, 4.5 and 1.6 ms, the six heater commands (0x39, 0x32, 0x2F, 0x24, 0x1E, 0x15) after the heater time plus a high repeatability measurement, 0x89 reads a fixed serial number, 0x94 is a soft reset (0.5 ms). While it is busy it doesn't answer, so a read gets a NACK. Every 16-bit word has the Sensirion CRC-8 (0x31, start 0xFF), and an answer can be read only once. T = -45 + 175 x S / 65535, RH = -6 + 125 x S / 65535, cropped to 0 ... 100 %RH. Controls for temperature, humidity and noise scale (Gaussian noise of a third of the datasheet repeatability: 0.04, 0.07 and 0.1 degrees C and 0.08, 0.15 and 0.25 %RH for high, medium and low, Sensirion SHT4x datasheet v7.3). Checked in Node.js with Adafruit SHT4x 1.0.5 sketches on a virtual ESP32 | a real sensor; the warming of the heater, the general call reset, and the accuracy of a unit (SHT40 typically +/-0.2 degrees C and +/-1.8 %RH) |
| BMP280 pressure and temperature sensor | The BME280 model without humidity: chip id 0x58 at 0xD0, I2C 0x76 or 0x77, the same temperature and pressure calibration, compensation, modes, oversampling, standby and filter. The reserved humidity registers 0xF2, 0xFD and 0xFE and the humidity calibration registers read as 0. Only the control registers 0xF4 and 0xF5 and the reset 0xE0 can be written, several in one transfer as pairs of number and value. Controls for temperature and pressure, as for the BME280, and no noise, as for the BME280. I2C only, as the BME280 model. Checked in Node.js with Adafruit BMP280 3.0.0 on a virtual ESP32 at 0x76 and 0x77 | a real sensor; SPI |
| Crashes | the right line of code on virtual ESP32, S3, C3, C5, C6, C61, H2 and P4, on a real S3 (XIAO ESP32-S3 and Hosyond ES3C35P: 15 ways to crash, among them a null pointer, an empty function pointer, a full stack, a failed `assert`, `abort()`, an uncaught C++ exception and both watchdogs), on a real C3 (13 of these ways, with the calls that led there: all of them certain in 12 lists, while the program that overwrites its own stack has two that are only marked `possibly`), and on a real ESP32 (AITRIP ESP32-WROOM-32: captured a physical Core 1 `LoadProhibited` panic via Hardwire `monitor`, resolved `record_sample()` at `main.cpp:14` and `loop()` at `main.cpp:36` with `addr2line`, rebuilt and flashed the patched firmware via Hardwire, and observed 9 clean 1 s heartbeats) | real AVR, RP2040/RP2350, C6, STM32 or CH32 boards |
| Sculta 0.6.0 | on Linux x86-64 and ARM64: drew two cases with lids with byte-identical .stl and .3mf outputs across both architectures, checked them strictly, showed them in Chromium and Chrome and tried the chat tools, including path escapes outside the folder which Sculta refused | printing and fitting the parts, macOS, Windows |
| REA 7.2.0 | on Linux and macOS: what is in an ESP32-C3 flash image and the registers it uses; on Linux also: Codex found and used it unasked; two chats at once; decompiling with Ghidra 12.2, where setup() from the dump of a virtual C3 came out with the same calls and numbers as its source | decompiling on macOS, Windows |
| STM32U5 | manifest schema, build and flash cards for `find("board:stm32u5")`, `nucleo-u575zi-q` and `b-u585i-iot02a`, ARM `.elf` and `.bin` checks at `0x08000000`, tool versions checked against upstream sources | a real board: building, flashing, reading, erasing and debugging it |
| Waveshare ESP32-S3-Touch-AMOLED-2.41 | RM690B0, FT6336 and screen power through the TCA9554 checked in the simulator | a real board |
| Waveshare ESP32-S3-Touch-AMOLED-1.75C & 1.75 | Round 466x466 CO5300 QSPI display, CST9217 16-bit I2C touch (0x5A on GPIO15/14, INT GPIO11, RST GPIO2 on 1.75C / GPIO40 on 1.75, 180-degree touch mirror), AXP2101 (0x34), TCA9554 (0x20 on 1.75) and 32 MB / 16 MB flash checked in Node.js and Chrome SwiftShader with compiled Arduino sketches | a real board; ES8311, ES7210, QMI8658, PCF85063, battery telemetry, microSD and LC76G GNSS are not simulated |
| Waveshare ESP32-S3-Touch-AMOLED-1.43 | Round CO5300 and FT3168 checked in the simulator | a real board |
| Waveshare ESP32-S3-LCD-1.85 | A program with ESP-IDF 5.5 and Espressif’s `esp_lcd_st77916` runs in the simulator: picture, reset by the TCA9554 | a real board, its loudspeaker |
| Earlier hardware tests | Waveshare's ESP32-S3-Touch-AMOLED-1.8, on Linux: `probe`, `dump` of the whole flash, `flash`, `monitor`, `reset` also into the boot loader, `fuses` (reading), `erase`; the old flash then went back without a difference. Codex found out why the board kept restarting, repaired the program and watched 121 readings come in. Codex, Claude and Antigravity also built four plant gadgets for this board, flashed them and read that their displays had started, and in Claude's that the touch and sound chips had, too. The soil sensor wasn't connected, and nobody has reported on touch and sound | burning fuses |

### Physical boards and their limits

With 1.1.20 and, on 31 December 2026, 1.2.0 we tested these physical boards on Linux x86-64. On the Waveshare ESP32-S3-Touch-AMOLED-1.8 and AITRIP ESP32-WROOM-32 we ran Hardwire's own `probe`, full-flash `dump`, `build`, `flash`, `monitor`, `reset`, `erase` (during full restore on the ESP32) and `crashes.explain` verbs end-to-end. Two XIAO ESP32-S3 on one computer, a Hosyond ES3C35P and an ESP32-C3 development board went through all of these verbs, and through `debug` and `fuses` (reading). Hardwire's `build` made the programs for these four boards on another computer.

| Evidence | Board and card | What we saw |
|---|---|---|
| Physically verified with Hardwire | Waveshare ESP32-S3-Touch-AMOLED-1.8 (`waveshare-s3-amoled-1-8`) | With 1.1.20 on Linux x86-64: native `probe`, full 16 MB pre-flash `dump` matched the saved backup, `flash`, `monitor` and `reset` (7/7 clean 1 s heartbeats after Arduino 3.3.13 `HWCDC` initial flush; physical I2C0 found 6 onboard chips `0x15, 0x18, 0x20, 0x34, 0x51, 0x6b` vs 3 modeled in virtual), closed-loop virtual Causal Logic NACK (`0x35` -> `0x34`) to native physical flash reading AXP2101 ID `0x4A` in 20.55 s, full 16 MB byte-identical restore, and stock boot verified. No camera check on the AMOLED glass. |
| Physically verified with Hardwire | AITRIP ESP32-WROOM-32 (`esp32-devkitc`) | With 1.1.20 on Linux x86-64 (CP2102 bridge): native `probe`, full 4 MB pre-flash `dump` at Hardwire's default 115200 baud matched the saved backup, `flash`, `monitor` and `reset` (9/9 clean 1 s heartbeats), live physical `LoadProhibited` crash capture, ELF source-line resolution, patched rebuild and recovery (9/9 clean heartbeats), full 4 MB `erase` and byte-identical restore, and stock ROM boot verified. |
| Physically verified with Hardwire | Seeed Studio XIAO ESP32-S3 (`xiao-esp32-s3`), two of them at once | On 31 December 2026: native `probe`, full 8 MB pre-flash `dump` matched the saved backup, `build`, `flash`, `monitor` (2 MB of text without a lost line, 250 KB/s), `reset` also into the boot loader, `fuses` (reading) and `erase`. `debug` read and wrote a variable while the program ran, stopped the chip, stepped and let it go on, on the board that was meant while the other one kept running. Each of 15 kinds of crash was explained with the right line. `monitor` followed a program through 4 deep sleeps. A program with a USB port of its own (TinyUSB) could be read, restarted, copied and replaced without the boot button. 6 MB of PSRAM tested without an error. After `erase` and `flash` of the backup both boards were byte-identical, and the original program greeted us again. No sensor was connected. |
| Physically verified with Hardwire | ESP32-C3 development board, chip revision 0.4 (`esp32-c3`, the program was built for `xiao-esp32-c3`) | On 31 December 2026: native `probe`, full 4 MB pre-flash `dump` matched the saved backup, `build`, `flash`, `monitor` (2 MB of text without a lost line, 870 KB/s), `reset` also into the boot loader, `fuses` (reading) and `erase`. Each of 13 kinds of crash was explained with the right place. The calls that led there we took afterwards from what the chip had printed. They are certain where the compiler has noted how each function goes back, and that was so for every call in 12 of the 13 lists. The program that overwrites its own stack has two callers that are only marked `possibly`. Without these notes in the ELF file, every caller is. `debug` read and wrote a variable while the program ran, stopped the chip for 6 seconds, showed its registers, stepped and let it go on, with two other boards of the same USB id plugged in. A task that blocks all others stays silent there, because the Arduino core has no watchdog for that on this chip. After `erase` and `flash` of the backup the board was byte-identical, three times in a row, and the original program again reported `LCD init failed: -4`. No deep sleep and no sensor. The card names a compatible build target, not a confirmed board model. |
| Physically verified with Hardwire | Hosyond ES3C35P (`hosyond-es3c35p`) | On 31 December 2026: native `probe`, full 16 MB pre-flash `dump` (three times the same), `build`, `flash`, `monitor` (2 MB of text without a lost line, 636 KB/s), `reset` also into the boot loader, `fuses` (reading) and `erase`. Each of 15 kinds of crash was explained with the right line, and `monitor` followed a program through 4 deep sleeps. `debug` read memory while the program ran, stopped the chip for 6 seconds, stepped and let it go on, with three other boards of the same USB id plugged in. A program with a USB port of its own (TinyUSB) could be read, restarted, copied and replaced without the boot button. On I2C the ES8311 (`0x18`) answered, and once GPIO48 was high also the touch chip (`0x55` and `0x28`), which reported 320 x 480. 6 MB of PSRAM tested without an error. After `erase` and `flash` of the backup the board was byte-identical. Before that, its display program completed 30 transfers. No visual check or tap, and no sensor was connected. |
| Virtual | Browser, QEMU and Renode runs above | They test programs, not physical wiring or USB devices. |

On every flashed board we checked the entire flash against a saved backup before writing, restored it, verified every byte after restore and hard-reset the board into its original firmware. We did not exercise radios, external sensors, `debug` on a real chip other than the ESP32-S3 and C3, macOS or Windows physical USB paths, or visual/camera checks on the AMOLED glass.

### The tests

`python3 tests/test_core.py`, the same for `test_wiring.py`, `test_inventory_concurrency.py`, `test_voice.py`, `test_speech.py`, `test_schematic.py`, `test_guide.py` and `test_kicad.py`, and `node tests/sim.test.mjs`, the same for
`test_analog_mna.mjs`, `test_logic.mjs`, `logic-worker.mjs`, `test_kicad.mjs` and `test_guide.mjs`. They need no board and no network. `python3 tests/fake_voices.py PORT` is the scripted provider of `test_speech.py` by itself: a local server that hears, answers with a tone and has a live
voice. `test_kicad.py` also asks KiCad itself if `KICAD_CLI` names its program `kicad-cli`.
`node tests/test_wifi_espnow.mjs FOLDER` runs the programs that `tests/build_radio.sh FOLDER` has built with arduino-cli.
