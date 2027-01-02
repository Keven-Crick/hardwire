"""Which of Hardwire's own pictures shows a part that somebody owns. scripts/pictures.mjs makes them from the 3D models.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import functools
import re
import unicodedata

from . import boards, facts
from .wiring import TYPES, alike


@functools.cache
def drawing(name):
    """-> the address of the picture, or None. A wrong picture is worse than none, so the category and the microcontroller have to be the same, and the number of a chip, because that is printed on it. See drawingOf() in static/netlist.js"""
    said, category, chip = re.sub(r"(?<=\d)\s*×\s*(?=\d)", "x", unicodedata.normalize("NFKC", facts.head(name)).lower()), facts.category(name), facts.chip(name)
    if category == "board" and not re.search(r"\b(?:shield|hat|expansion|carrier|adapter|cooler|fan|heat ?sink|power supply)\b", re.split(r"\bwith\b", said)[0]):
        known = [(len(n), id) for id, b in boards.all().items() if b["chip"] == chip for n in (id, b["name"], *b["aliases"])
                 if re.search(r"(?<![a-z0-9])%s(?![a-z0-9])" % r"[\W_]*".join(re.findall(r"[a-z]+|\d+", n.lower())), said)]
        kind = max(known, default=(0, None))[1] or next((kind for kind, t in TYPES.items() if t["kind"] == "board" and "called" in t and re.search(t["called"], said)), None)
        if "called" in TYPES.get(kind, ()) and not re.search(TYPES[kind]["called"], said):           # the name of its maker alone says too little: a WeMos D1 R2 is no D1 mini
            return None
    else:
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
