# Design system

How Hardwire looks, and what to use when you add something. The page is plain HTML, CSS and ES modules in `hardwire/static/`.
There is no framework and no build step: change a file and reload.

| File | Holds |
|---|---|
| `css/tokens.css` | colours, sizes, type, base elements. Start here |
| `css/ui.css` | controls that every tab shares: buttons, fields, menus, sheets, marks |
| `css/shell.css` `chat.css` `screen.css` `dialogs.css` | the frame, the chat, the Virtual Screen with its logic analyzer, launch menu and settings |
| `css/voice.css` | voice calls: the strip above the message box, what was said, the settings |
| `css/wifi-panel.css` | the panel of the virtual Wi-Fi, which is in a shadow root |
| `js/dom.js` | builds those controls, and writes numbers and times |
| `js/icons.js` | icons and provider marks |

## Principles

1. **Black, all of it.** The ground is `#000000` in every column. Areas are told apart by space, not by boxes or grey panels.
2. **Light means closer.** What is hovered, selected or pressed gets a white veil, `--lift-1` to `--lift-4`.
3. **Hairlines are rare:** around inputs, as dividers, and around layers that float. Never around a section.
4. **Colour is information.** Green, amber and red say how something is doing. The accent is platinum. No gradients for decoration.
5. **Show what is real.** A pin lights up because the chip drives it, a ring glows with the values the firmware sent. If something isn't
   emulated or isn't known, say so.
6. **One place for each thing.** A control on the page, the same control in 3D and an agent's call end in the same function, so they can't
   disagree.

## Tokens

Use the token, not its value. The contrast is against black, and in brackets on `--lift-2`.

| Token | Value | For | Contrast |
|---|---|---|---|
| `--bg` | `#000` | the ground | |
| `--lift-1` `-2` `-3` `-4` | white, 4.5 / 7.5 / 11 / 15 % | hover, quiet button, selected, pressed | |
| `--line` `--line-strong` `--hairline` | white, 8 / 14 / 4.5 % | inputs and dividers, floating layers, faint edges in drawings | |
| `--text` | `#e7e9ea` | headings, values, controls | 17.2 (15.3) |
| `--prose` | `--text` at 84 % | running text of an agent | 12.0 (10.6) |
| `--muted` | `#8a9099` | labels, second lines | 6.5 (5.8) |
| `--dim` | `#7d848f` | hints, times. The darkest that text may be | 5.6 (4.9) |
| `--accent` | `#e6e7ee` | the one main button, focus, choices | 17.0 with black on it |
| `--green` | `#5fcf8a` | ready, running, connected, a pin that is high | 10.8 |
| `--amber` | `#f5c97a` | needs you, a warning, a pin that changes fast | 13.5 |
| `--red` | `#ff6b7a` | failed, stop, delete, live microphone | 7.6 |
| `--chart-1` to `-8` | | lines in the plotter, in this order | |

What floats can lie over anything, a white breadboard too. So in menus, tips, sheets and messages `--muted` is `#b7bdc7` (11.1), `--dim` is `#9ea5b0` (8.5),
`--line-strong` is white at 20 %, and text is a little stronger. `css/ui.css` sets that in one place. Use the same tokens there as everywhere.

| Token | Value | For |
|---|---|---|
| `--r-composer` `--r-frame` `--r-panel` `--r-control` `--r-small` | 22, 16, 10, 8, 5 px | message box, sheets, menus and cards, buttons and fields, chips |
| `--fs-1` to `--fs-6` | 10, 11, 12, 13.5, 16, 18 px | mono details, second lines, controls, text, tab titles, page titles |
| `--hit` `--hit-small` | 30 and 26 px, and both 44 px for fingers | smallest height of a control, and of one inside another |
| `--ease` | `cubic-bezier(0.4, 0, 0.2, 1)` | every transition |

**Type.** Inter for everything people read, JetBrains Mono for what a machine reads or prints: pins, paths, code, serial output. Ligatures are
off, so `!=` stays `!=`. Numbers that change get `font-variant-numeric: tabular-nums`, so they don't jitter.

**Motion.** 120 to 200 ms, only for colour, opacity and transform. With `prefers-reduced-motion` nothing moves.

## Layout

| Width | What shows |
|---|---|
| over 1080 px | agents (200 to 440 px, start 268), chat, workbench (start 54 % of the rest). Both handles can be dragged, moved with the arrow keys, and reset with a double click |
| 761 to 1080 px | chat and workbench. The agents slide in over them |
| up to 760 px | one column at a time: Chat, Wiring, Screen, Guide, Parts |

The page itself never scrolls, columns do. On phones text fields use 16 px, because iPhones zoom into smaller ones, and the message box keeps clear
of the home bar with `env(safe-area-inset-bottom)`.

Tabs of the workbench stay alive once opened. A closed one is `inert` and not drawn, so a 3D view or an emulator is where you left it.

## Controls

Make them with `js/dom.js`. The classes work without it too. `h('div.card', child, ...)` builds an element and `fill(element, child, ...)` replaces
what it holds; both leave out a child that is `null` or `false`, so `isBusy && dot('working')` just works.

| What | How | When |
|---|---|---|
| Main button | `button('Launch', fn, { kind: 'primary' })` | one per view |
| Quiet button | `button('Copy', fn)` | everything else |
| Text button | `{ kind: 'ghost' }` | Cancel, More |
| Dangerous button | `{ kind: 'danger' }` | deletes or can't be undone, and only after a sheet has said what goes |
| Icon button | `iconButton('copy', 'Copy reply', fn)` | known actions in a header. The label is its tooltip and its name for screen readers |
| Switch between views | `segmented('View', [['text', 'Monitor'], ['plot', 'Plotter']], fn)` | two to five views |
| Menu | `openMenu(anchor, items)` | choices. Items are `{ label, detail, icon, selected, disabled, danger, pick }` or `{ heading }` |
| Menu at the pointer | `onContextMenu(element, (at) => openMenu(anchor, items, { at }))` | a right click. The same menu needs a button too: a finger has no right click |
| Sheet | `openDialog('small', title, fill)` | questions that need an answer. Escape closes it |
| Message | `notify(text)`, `notify(text, 'error')` | something happened that you can't see otherwise |
| Field, switch, slider | `.field`, `input.switch`, `input[type=range]` | |
| Dot | `dot('ready')`: `ready` `working` `attention` `failed` `off` | state of a chat, a board, a port |
| Pill, chip | `.pill[data-state]`, `.chip` | a state in a word, a fact in a few letters |
| Nothing here yet | `.empty` with an icon, a `strong`, a `p` and perhaps a button | say what will appear and how to get it |
| Names and values | `dl.facts` | before a flash, a permission, a fuse |

**What can be pressed has to stay.** The browser drops a click if the element under the pointer is replaced between pressing and letting go, and here
something changes all the time. So make a button once and change what is in it. Its content may be drawn again at any moment: a press always lands on the
`button` or `summary` itself.

Wrap what can fail in `attempt(async () => ...)`. It shows the server's own message. `howToGet(text)` turns the server's hint about a missing program
into a link or a command to copy.

## Calls

A call is not dictation. The microphone in the message box types, the telephone beside it calls. `js/voice.js` holds all of it, and a call looks like this:

| Part | Rule |
|---|---|
| Telephone | in the message box, with one word for who will hear the user: `xAI`, `Gemini`, `Browser`. The word stands beside it, and below it in a narrow chat for fingers. Pointing at it tells the rest. It can't be pressed before that is known |
| Strip | above the message box, on black, without a box around it. It is there only during a call, or after one that broke off, to say why. In a narrow chat its button to hang up is the only one, because the name of the model needs the room |
| Ring | goes with the real level: the microphone, or the voice while it speaks. Nothing heard, nothing moves. The browser's own voice gives no level, so the ring moves once with each word. With `prefers-reduced-motion` it gets brighter instead of larger |
| Colour | `--red` as long as somebody can hear the microphone, platinum while the voice speaks, grey if it is muted or waits for the key, `--amber` for the words "Needs you" |
| State | one word: Connecting, Listening, Thinking, Working, Speaking, Muted, Hold to talk, Needs you, Call ended. It says Speaking exactly as long as something is audible |
| Badge | `Native Realtime` or `Voice Loop`, and beside it whose voice it is |
| Line | the words that are heard or said right now. They pass by in one line, and those still to come are `--dim`. A question, a hint or an error may take more lines |
| Screen readers | hear of a new state once it has lasted a moment, and of an error at once. The words aren't read out, because the voice says them |

Hold to talk works with the space bar wherever that has no other meaning, and with the ring under a mouse or a finger. Whatever ends a call also lets go of the microphone:
`letGo()` in `js/voice.js` is the one place that does it.

In the chat, what was said in a call is a quiet line on the side of whoever said it. A message to the agent that came out of a call looks like any other and says so beside its time.

## Words

- Short sentences, plain words, sentence case. No exclamation marks.
- A button says what it does: "Use this folder", not "OK".
- An error says what happened and what to do next: "Arduino Uno takes .hex files."
- Say what a click includes: "Stop this agent and its helpers".
- What can't be undone says so before the button.
- A question shows everything the answer depends on. A command that needs permission is never cut off.

## Safety

The server sends a strict Content Security Policy, and text from agents, boards and files is never trusted.

- No inline scripts and no `style=""` in HTML. `element.style` in a script is fine.
- No `innerHTML`. Build elements with `h()` and `s()`; text goes in as text.
- Agents' Markdown is drawn by `js/markdown.js`, which never parses HTML and links only to `http` and `https`.
- Nothing is loaded from the internet. Third-party files are in `vendor/`, listed in `THIRD_PARTY.md`.
- A saved API key is never shown again, only that there is one.

## Keyboard and screen readers

Everything works without a mouse. Focus is a ring in the accent colour, or the border of a text field. Tabs, menus and handles take the arrow
keys, Escape closes what floats, and a virtual button can be held down with Space or Enter. An icon alone needs a label, and a state
that is only a colour needs a word beside it.

## Virtual boards

| Drawing | Where | Rule |
|---|---|---|
| Displays | `js/displays.js`, one canvas each | the picture is upright and has the pixels of the glass, one to one. The 3D view uses the same canvas, and agents also get it in words, from `inWords()` |
| E-paper | `js/sim/epaper.js` | carries out the program's waveform pulse by pulse, so it flashes, takes its time and shows traces as a real one, and it keeps its picture without power. Its controller can't turn the picture, so the page can hold it in four ways |
| Sound | `js/sound.js` | says how loud it is and its pitch, agents get the same in words. Nothing plays and no microphone listens before a click on that part |
| NeoPixels | `js/displays.js` | placed as `pixelsOf()` in `netlist.js` says, 2.15 px per mm, brightness as an eye sees it |
| Board | `js/board-art.js` | seen from above, pins where the real one has them (from `parts.json`), one trace per pin |
| Pins | `js/signals.js`, and `data-state` and `--glow` in `css/screen.css` | green is high, amber changes faster than you can see, grey is a bus, an analog input or idle. Amber glows evenly as long as the pin is busy and then fades, and PWM is as bright as an LED on it. A pin that blinks slowly shows each change at once. Point at one and it says what it does, such as "1 Hz, 50% high". Agents get the same words, from `rhythm()` in `js/sim/board.js` |

The Uno, the Nano, the Mega, the Picos, the ESP32, the ESP32-S3 and the ESP32-C3 run in the page, so all of this works. Boards that run on the server, in QEMU or Renode, have no pins and no display:
their view says how they are doing, and the monitor below shows what they print.

Until something is flashed, the page runs a demo. It is for people only: an agent hears that nothing runs on the board yet, because it would take the
demo for somebody's program.

To make a new part work: its pins and settings go into `parts.json`, its behaviour into `js/sim/` as a class that sees only the levels on its
wires and is listed in `parts.js`, its kind into `PART_TYPES` in `js/sim/bench.js`, and its look into `js/bench-view.js`. `tests/sim.test.mjs` runs real
firmware against it. A colour display with another controller only needs a line in `PANELS` in `js/sim/panels.js`. What is soldered to a board, such as its own
screen, goes into `js/sim/own-parts.js`.

## Adding a tab

A tab is a pair of files, `static/<file>.js` and `static/css/<file>.css`, and a line in `TABS` in `js/workbench.js`. Both load when the tab first opens.
The module exports one function:

```js
export function mountMyTab(element, host) {
  // element is yours: style it and fill it. Put a class on it and start every rule with that class.
  return {
    set({ session, wiring, problems, path, example }) {}, // another chat, or its wiring plan changed; not called for anything else
    show(visible) {}, // stop drawing while nobody can see it
    highlight(id) {}, // a wire or part picked in another tab, or null
  };
}
```

| `host.` | Does |
|---|---|
| `run(verb, args)` | runs a verb for the open chat, waits for long ones, returns the result or throws the server's message |
| `count(items)` | what a parts list with these lines would say, without saving it |
| `attach(file)` | uploads a file and returns it as `ask()` takes it |
| `on(type, fn)` | hears WebSocket messages of that type |
| `ask(text, attachments)` | puts a text, and files that were uploaded, into the message box. The user sends it |
| `open(tab, item)` | shows another tab: `wiring`, `screen`, `guide`, `parts`, and in it that item, such as a parts list |
| `select(id)` | tells the other tabs what was picked |
| `live()` | pins and parts of the running virtual board, or null if it isn't wired like the plan on show |
| `set(part, value)` | moves a control of that board: true or false for a button, a number for a knob or a sensor |
| `touch(part, x, y)` | a finger on the picture of a display, from 0 to 1 across and down. `touch(part, null)` lifts it |

## Third-party files

`THIRD_PARTY.md` lists them. avr8js is the npm package, bundled and not changed. rp2350js is made from a clone of its repository, without the parts that we
replace; `vendor/rp2350js.build.mjs` says which. With the package unpacked in `vendor-src/`, the clone beside it and esbuild 0.28.2, this gives the same
files, byte for byte:

```sh
esbuild vendor-src/avr8js-0.21.2/dist/esm/index.js --bundle --format=esm --target=es2022 --outfile=avr8js.js \
  --banner:js="/*! avr8js 0.21.2 | MIT | https://github.com/wokwi/avr8js | licence: avr8js.LICENSE */"
node rp2350js.build.mjs vendor-src/rp2350js
```

The fonts are the Latin subsets of Fontsource 6.0.1. `js/icons.js` holds path data from Lucide 1.96.0 and LobeHub Icons 1.107.0.

The demo programs in `firmware/` are Hardwire's own, in plain C without an Arduino core, an SDK or the boot ROM. `firmware/src/build.sh` builds them.
