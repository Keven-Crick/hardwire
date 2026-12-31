# Set up Hardwire with an agent

Paste this into any agent that can use a terminal on your computer, such as Codex, Claude, Antigravity, Grok Build or Cursor:

```text
Install and set up Hardwire on this computer for me.
Read https://raw.githubusercontent.com/Keven-Crick/hardwire/main/SETUP_WITH_AGENT.md and follow it.
```

Everything below is for the agent.

---

Hardwire is a page on the user's own computer where an AI agent works with microcontroller boards, real and virtual. You are done when
`hardwire --check` shows an agent that is ready and the programs for the user's boards, and the user knows how to start it.

**Rules**

- Install for this user only. If a step needs `sudo` or administrator rights, show the command, say what it does, and let the user run it.
- Never ask for a password or an API key, and never write one into a command or a file. The user enters keys in Hardwire, under Settings.
- Don't flash, erase or reset a board during the setup.
- Don't start the page yourself: only one can run at a time, and it belongs in a terminal of the user. `hardwire --check` is all you need.
- If a step fails, show the error and fix its cause. Report only what you have seen work.

## 1. Install Hardwire

If `uv --version` works, one line is enough on macOS, Linux and Windows:

```sh
uv tool install https://github.com/Keven-Crick/hardwire/archive/refs/heads/main.tar.gz
```

If it doesn't, use the install script, which gets [uv](https://docs.astral.sh/uv/) first. Download it into a temporary folder, so that it can't replace a file of the user, read it, and run it.

macOS and Linux. If there is no `curl`, use `wget` with the same address:

```sh
cd "$(mktemp -d)"
curl -LsSfO https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.sh
sh install.sh
```

Windows, in PowerShell:

```powershell
cd $env:TEMP
Invoke-WebRequest https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.ps1 -OutFile install.ps1 -UseBasicParsing
powershell -ExecutionPolicy ByPass -File install.ps1
```

Everything goes into the user's home folder. If the shell doesn't find `hardwire` afterwards, use `~/.local/bin/hardwire`, or run `uv tool update-shell` and open a new shell.

## 2. See what is there

```sh
hardwire --check
```

It lists agents, boards on USB, programs and virtual boards, and says for each missing one how to get it. It changes nothing on any board. If it
says that Hardwire is already running, ask the user to stop it first.

## 3. Ask the user, in one message

1. Which boards do you have? Name those that `--check` has found. Without a board, a virtual one is fine: suggest the Raspberry Pi Pico, which runs
   in the page and needs no emulator. The Arduino Uno does, too, but on a Mac with Apple silicon its compiler needs Rosetta.
2. Which agent should work in Hardwire? One that `--check` shows as ready is the easiest choice. Next comes a CLI that the user already has, such as
   Codex or Claude: `command -v codex claude` finds it, even if `--check` says that its adapter is missing. Others: an API key, or a local model in Ollama
   or LM Studio.

## 4. Install what is missing

Install only what the answers call for.

**The agent.** Antigravity and Grok Build work as they are. Codex and Claude need a small adapter between them and Hardwire. `--check` shows the
command. It needs Node.js 22 or later (https://nodejs.org), and works with the sign-in that the user has already. If npm may not write to its
folder, don't use `sudo`. Add `--prefix ~/.local`, and the program ends up in `~/.local/bin`, beside Hardwire:

```sh
npm install -g --prefix ~/.local @agentclientprotocol/codex-acp
```

**The boards.** For most of them that is `arduino-cli` and one core, which also brings the flash program. `--check` shows the command that gets
`arduino-cli` on this computer. On Windows that one asks for an administrator, so tell the user. If the shell doesn't find it afterwards, use `~/.local/bin/arduino-cli`.

| Boards | Core |
|---|---|
| Uno, Nano, Mega, Leonardo | `arduino-cli core install arduino:avr`. On a Mac with Apple silicon its compiler also needs Rosetta: the user runs `softwareupdate --install-rosetta` and accepts the licence |
| ESP32, S2, S3, C3, C6, H2, P4 | `arduino-cli core install esp32:esp32 --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json` |
| Raspberry Pi Pico, Pico W, Pico 2 | `arduino-cli core install rp2040:rp2040 --additional-urls https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json` |
| STM32, except the WB07 | `arduino-cli core install STMicroelectronics:stm32 --additional-urls https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json` |

On Windows, add `--skip-post-install` to these commands. Without it, some cores go on with installers for USB drivers, which Windows 10 and later have
already, and these wait for an administrator behind the other windows.

For any other board, look at its file in https://github.com/Keven-Crick/hardwire/tree/main/hardwire/boards. `build.arduino` has the core (the first
two parts of `fqbn`) and its index, and `flash` lists the programs that can write to it. If the user already works with PlatformIO, ESP-IDF or the
Pico SDK, use that instead. Cores are large, up to several GB, so say so before you start.

The virtual ESP32, S3 and C3 need nothing else. For the virtual ESP32-C5, C6, C61, H2 and P4 get Espressif's build of QEMU:
https://github.com/espressif/qemu/releases. Take the archive `qemu-riscv32` for this computer, unpack it, and put its `bin` folder on the
`PATH`. The QEMU of a package manager doesn't have these chips.

**Only if the user wants to look into flash dumps, vendor libraries or programs:** REA, which needs Node.js 22.23.4 or later, 24.22.1 or later, or
26.12.1 or later. With it, every agent in Hardwire can read any file of the user and start programs, so say that and ask first.

```sh
npm i -g rea-agents
```

`hardwire --check` then shows REA and the decompilers that it can use. Everything but decompiling works without one.

**For a custom case:** offer [Sculta](https://github.com/wrong-nebula/sculta) first. Ask before installing or downloading anything. Its installer puts `sculta` and `sculta-mcp` in `~/.local/bin` or `%LOCALAPPDATA%\sculta\bin`. The second works even without a terminal.

- Linux or macOS: `curl -fsSLo sculta-install.sh https://raw.githubusercontent.com/wrong-nebula/sculta/main/scripts/install.sh`, then `sh sculta-install.sh`
- Windows PowerShell: `Invoke-WebRequest https://raw.githubusercontent.com/wrong-nebula/sculta/main/scripts/install.ps1 -OutFile sculta-install.ps1 -UseBasicParsing`, then `powershell -ExecutionPolicy ByPass -File sculta-install.ps1`
- Just the command line with Node 18+: `npx -y sculta-3d eval part.sculta -o part.stl`

Or use build123d through uv or an installed OpenSCAD. The fitted box in the 3D view needs none of these.

## 5. Linux only: access to serial ports

```sh
id -nG
```

If `dialout` is not in the list (on Arch it is `uucp`), ask the user to run `sudo usermod -aG dialout $USER` and to log out and in again.

Flashing needs no more than that. Two programs talk to the USB device itself, and Linux allows that only with a rule: `picotool`, which restarts a
Pico and copies its flash, and OpenOCD, which stops an ESP32 and reads its registers. If the user wants one of these, ask them to run its line and
the last one:

```sh
sudo curl -fsSLo /etc/udev/rules.d/60-picotool.rules https://raw.githubusercontent.com/raspberrypi/picotool/master/udev/60-picotool.rules
sudo curl -fsSLo /etc/udev/rules.d/60-openocd.rules https://raw.githubusercontent.com/espressif/openocd-esp32/master/contrib/60-openocd.rules
sudo udevadm control --reload && sudo udevadm trigger
```

## 6. Check again and hand over

Run `hardwire --check` once more. Then tell the user:

- what you installed, and what is ready,
- what is still missing, if anything, and why,
- to start Hardwire with `hardwire`. The page opens in the browser. The link works once and for one browser; the terminal prints another one,
- a first message to try, such as: *Make the LED blink, and show me the serial output.*
- that they can drop orders, receipts, lists and photos of their boards into the chat, all at once. Then every agent knows which parts they own, and builds
  with those.
