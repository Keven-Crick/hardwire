# Hardwire in your own agent, over MCP

`hardwire mcp` gives Hardwire's tools to an agent that runs in another program: Claude Code, Codex, Cursor, Grok Build, VS Code, or anything else that speaks the
[Model Context Protocol](https://modelcontextprotocol.io). The agent can then build and flash firmware, read the serial port, debug, plan and check the wiring, use the parts you own,
and look at pictures of all that. No page has to be open, and it works through SSH too.

[Install Hardwire](../README.md#install) first. Then add it to your program:

## Set it up

**Claude Code**

```sh
claude mcp add hardwire -- hardwire mcp
```

**Codex**

```sh
codex mcp add hardwire -- hardwire mcp
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.hardwire]
command = "hardwire"
args = ["mcp"]
tool_timeout_sec = 90
```

**Cursor**, in `.cursor/mcp.json` of the project, or in `~/.cursor/mcp.json` for all of them:

```json
{"mcpServers": {"hardwire": {"command": "hardwire", "args": ["mcp", "--cwd", "${workspaceFolder}"]}}}
```

**Grok Build**

```sh
grok mcp add hardwire -- hardwire mcp
```

**VS Code**, in `.vscode/mcp.json`:

```json
{"servers": {"hardwire": {"type": "stdio", "command": "hardwire", "args": ["mcp", "--cwd", "${workspaceFolder}"]}}}
```

**Any other program** that starts MCP servers: the command is `hardwire`, with the argument `mcp`. If it doesn't find `hardwire`, write the whole path, which `command -v hardwire` prints
(`where hardwire` on Windows).

The agent works in the folder where the program starts `hardwire mcp`. `--cwd DIR` chooses another one. Projects, wiring plans and models have to be in there.

## What to ask for

> Which boards are plugged in? Build the sketch in blink/ for the first one, flash it, and show me what it prints.

> Plan the wiring for an OLED and a BME280 on my ESP32-S3, check it, and look at a picture of it before you show me.

> Render case.3mf from all sides and tell me whether the USB opening is where it should be.

There are two tools, `find` and `run`, so they take little room in the model's memory. `find` looks things up, such as a board, a pin or a command. `run` does something.

After a `build`, the image is in the project, too, such as `build/blink-uno.hex`: for you, or for another program than `flash`. In an ESP-IDF project it is in `firmware/`, because
`idf.py` doesn't go on with a `build` folder that it hasn't made.

### Pictures

`run` with `render` gives the agent an image, so a model that can see checks its own work:

| `target` | What it shows |
|---|---|
| `wiring` | The wiring plan of the project, `wiring.json`. In 3D if this computer has Chrome, Chromium or Edge, else as a diagram with every pin and wire, which needs nothing. `"mode": "diagram"` always takes the diagram, which is there at once |
| `model` | An `.stl` or `.3mf` file of the project, with `path`: from all sides, and cut open three times |
| `parts` | The parts you own, as cards, with `query` or `ids` for some of them. Of a single part its photo |

## With the page open

Start `hardwire` as usual, and both work with the same boards, parts and settings. The page shows your agent in the list of chats, under the name of its folder: what it does, its 3D wiring
and its Virtual Screen. A virtual Arduino, Pico or ESP32 runs in the page, so for those a page has to be open.

Do you want it beside your editor or terminal? Put `#workbench` at the end of the page's address. Then there is only the workbench, and it goes along with the agent that is at work. The
rest comes back as long as Hardwire has to ask you something.

It doesn't matter which of the two you start first. If the agent is at work when you start `hardwire`, it says so, and you try again a moment later.

Before a board is erased or its fuses are burned, Hardwire asks you, on the page. Without a page it refuses.

## Boards on another computer

**Through SSH.** This needs nothing else, and it is encrypted:

```sh
claude mcp add bench -- ssh bench hardwire mcp --cwd '~/proj'
```

`bench` is the computer with the boards. SSH has to get in without asking for a password. If it doesn't find `hardwire` there, write `~/.local/bin/hardwire`.

**Over HTTP.** For a program that wants an address, or for several at once. Make a token, start the server on the computer with the boards, and keep the token file private:

```sh
python3 -c "import secrets; print(secrets.token_urlsafe(32))" > ~/.hardwire-token
chmod 600 ~/.hardwire-token
hardwire mcp --http --host 0.0.0.0 --port 8766 --token-file ~/.hardwire-token --cwd ~/proj
```

Then, on your own computer, with that token in the variable `HARDWIRE_TOKEN`:

```sh
claude mcp add --transport http bench http://bench:8766/mcp --header "Authorization: Bearer $HARDWIRE_TOKEN"
```

In Codex, which reads the variable itself:

```sh
codex mcp add bench --url http://bench:8766/mcp --bearer-token-env-var HARDWIRE_TOKEN
```

In Cursor:

```json
{"mcpServers": {"bench": {"url": "http://bench:8766/mcp", "headers": {"Authorization": "Bearer ${env:HARDWIRE_TOKEN}"}}}}
```

A program that knows only commands gets there with `hardwire mcp --connect http://bench:8766/mcp --token-file ~/.hardwire-token`.

**Whoever has the token can build and flash on that computer, and a build runs the scripts of the project.** So treat it like a password:

- Every request needs the token. A request from a web page is refused, even with it.
- Without `--host`, only the same computer can reach it. Then Hardwire makes a token itself and says in which file it is.
- With any other `--host` it doesn't start without a token of your own, from `--token-file` or the variable `HARDWIRE_MCP_TOKEN`.
- HTTP is not encrypted. Outside of a network that you trust, use SSH, or put a proxy with HTTPS in front.
- The folder is the one from `--cwd`. A client can't choose another one.

## If something doesn't work

| What you see | What helps |
|---|---|
| The program doesn't find `hardwire` | Open a new terminal, or write the whole path into its settings |
| `A Hardwire has the folder ... and doesn't let this one in` | An older version is still running. Restart it |
| `no page has this chat open` | A virtual board runs in the page. Start `hardwire` and leave its page open |
| A long build comes back with `"state": "running"` | That is as it should be. The agent calls `wait` with the number of the job |
| The answer says `This is the diagram, because ...` | There is no Chrome, or it took too long. The diagram shows the same wiring |

Messages of Hardwire itself go to stderr, which most programs keep in the log of the MCP server. `hardwire mcp --help` lists all options.
