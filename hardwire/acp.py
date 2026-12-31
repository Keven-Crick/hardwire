"""The Agent Client Protocol, version 1: how Hardwire talks to an agent program. https://agentclientprotocol.com

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

from . import __version__
from .contract import Refused
from .rpc import Program

SIGN_IN_NEEDED = -32000
STEER = "_session/steering"                         # a message for the turn that runs. Not in the protocol yet; an agent that takes it says so in initialize
CLIENT = {"protocolVersion": 1, "clientInfo": {"name": "hardwire", "title": "Hardwire", "version": __version__},
          "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False, "subagents": {},
                                 "session": {"compaction": {}, "notices": {}}}}


def plain(call):
    """A tool call as the page shows it. Codex, Antigravity and Grok Build put a call of find or run into an envelope, each into one of its own. Without it, the title is
    the verb, and rawInput is what it was given. What an MCP tool answered belongs into content, and two of them put that somewhere else, too."""
    given, said = call.get("rawInput"), call.get("rawOutput")
    if isinstance(given, dict):
        tool = given.get("tool_name") or "%s__%s" % (given.get("server") or given.get("ServerName"), given.get("tool") or given.get("ToolName"))
        inside = next((given[k] for k in ("arguments", "Arguments", "tool_input") if isinstance(given.get(k), dict)), None)
        if tool in ("hardwire__find", "hardwire__run") and inside is not None:
            call = {**call, "title": str(inside.get("name") or tool[10:]), "rawInput": inside}
    if isinstance(said, dict) and not call.get("content"):
        codex, grok = said.get("result"), said.get("type") == "MCP" and said.get("output")
        blocks = codex.get("content") if isinstance(codex, dict) else [{"type": "text", "text": str(t)} for t in grok.values()] if isinstance(grok, dict) else None
        if blocks and isinstance(blocks, list):
            call = {**call, "content": [{"type": "content", "content": b} for b in blocks], "rawOutput": None}
    return call


class Agent(Program):
    def hello(self):
        """-> the answer to initialize"""
        about = self.call("initialize", CLIENT, 60)
        if about.get("protocolVersion") != 1:
            raise Refused("wrong_version", "%s speaks version %s of the Agent Client Protocol. Hardwire needs version 1." % (self.name, about.get("protocolVersion")), 409)
        return about
