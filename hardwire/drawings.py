"""Which of Hardwire's own pictures shows a part that somebody owns. scripts/pictures.mjs makes them from the 3D models.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import functools
import re
import unicodedata

from . import boards, enricher, facts
from .wiring import TYPES, alike

# All that the name of a Raspberry Pi may say about it, and it has to say which one it is. An A+ has another shape
A_PI = re.compile(r"raspberry|r?pi|zero|model|\d?b|\d|plus|wh?|h|computer|single|sbc", re.I)


def computer_of(name):
    """The Raspberry Pi that a thing with this name is, or None. Hardwire has no card for these, because nobody programs them with it"""
    said, more = enricher.says(facts.head(name))
    kind = next((kind for kind, t in TYPES.items() if t["kind"] == "board" and "called" in t and kind not in boards.all() and re.search(t["called"], said.lower())), None)
    isIt = lambda w: A_PI.fullmatch(w) or enricher.PLAIN.fullmatch(w)
    isSaid = all(isIt(w) for w in enricher.WORD.findall(said) if enricher.words(w)) and all(isIt(w) or enricher.MORE.fullmatch(w) for w in enricher.WORD.findall(more))
    return kind if kind and isSaid and re.search(r"\d|zero", said, re.I) and not enricher.isFor(facts.head(name)) else None


@functools.cache
def drawing(name):
    """-> the address of the picture, or None. A wrong picture is worse than none, so a board has to be that board, anything else has to be of the same category, and the number of a chip has to be its own, because that is printed on it. See drawingOf() in static/netlist.js"""
    said, category = re.sub(r"(?<=\d)\s*×\s*(?=\d)", "x", unicodedata.normalize("NFKC", facts.head(name)).lower()), facts.category(name)
    kind = (enricher.board_of(name) or {}).get("id") or computer_of(name)
    if not kind and category != "board":
        kind = next((kind for kind, t in TYPES.items() if "called" in t and t["kind"] != "board" and re.search(t["called"], said) and facts.category(t["name"]) in (category, "other")), None)
    if kind not in TYPES:                               # nothing fits, or a board that has no 3D model
        return None
    like = alike({"type": kind, "name": said}).get("size")              # a resettable fuse is a polyfuse
    options = [[str(o) for o in TYPES[kind]["settings"][setting]] for setting in TYPES[kind].get("looks", ())]
    looks = [next((o for o in some if re.search(r"(?<!\w)(?<!non[ -])(?<!no )(?<!without )%s(?!\w)" % o.lower(), said)), like if like in some else some[0]) for some in options]
    if TYPES[kind].get("dip"):                          # LM358 -> lm, 358. Shops leave out its letters, or put those of the maker in front of a 74HC08
        letters, number = re.fullmatch(r"([a-z]*)(.+)", (looks or [TYPES[kind]["chip"]])[0].lower()).groups()
        if not re.search(r"(?<![a-z0-9])(?:%s[ -]?)?%s(?!\d)" % (letters or "[a-z]{1,2}", re.sub(r"(?<=[a-z])(?=\d)", "[ -]?", number)), said):
            return None
    return "/static/parts/%s.webp" % "-".join([kind, *looks])
