"""Checks a value against a JSON Schema and reports every problem at once.

It knows the keywords that the files in contracts/ use, and refuses a schema with any other, so that a rule in those files
can never be ignored silently.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import math
import re

TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}
NOTES = {"description", "title", "$schema", "$id", "$defs"}


def problem(field, message, level="error", accepted=None):
    return {"field": field, "message": message, "level": level, **({"accepted": accepted} if accepted else {})}


def is_type(value, name):
    if name == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if name == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool) and (isinstance(value, int) or math.isfinite(value))     # Python reads NaN in a JSON file
    return isinstance(value, TYPES[name])


def matches(pattern, text):
    # In JSON Schema $ is the very end. In Python it also matches before a final newline.
    return re.search(pattern[:-1] + r"\Z" if pattern.endswith("$") else pattern, text)


def follow(schema, root):
    """What a $ref stands for. A description beside it counts more than the one there."""
    while "$ref" in schema:
        target = root
        for part in schema["$ref"].removeprefix("#/").split("/"):
            target = target[part]
        schema = {**target, **{k: v for k, v in schema.items() if k != "$ref"}}
    return schema


def problems(value, schema, root=None, field=""):
    """-> [{"field", "message", "accepted"?}], empty if the value fits. field is a path such as boards.0.usb."""
    root = schema if root is None else root
    schema = follow(schema, root)
    here = field or "(whole value)"
    if "type" in schema:
        names = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(is_type(value, n) for n in names):
            return [{"field": here, "message": "must be %s" % " or ".join(names)}]
    if "const" in schema and value != schema["const"]:
        return [{"field": here, "message": "must be %r" % (schema["const"],)}]
    if "enum" in schema and value not in schema["enum"]:
        return [{"field": here, "message": "is not one of the accepted values", "accepted": schema["enum"]}]
    found = []

    def wrong(message, **more):
        found.append({"field": here, "message": message, **more})

    for key, rule in schema.items():
        if key in NOTES or key in ("type", "const", "enum"):
            continue
        if key == "pattern":
            if isinstance(value, str) and not matches(rule, value):
                wrong("does not have the right form", accepted=rule)
        elif key == "minLength":
            if isinstance(value, str) and len(value) < rule:
                wrong("must not be empty" if rule == 1 else "needs at least %d characters" % rule)
        elif key == "maxLength":
            if isinstance(value, str) and len(value) > rule:
                wrong("is longer than %d characters" % rule)
        elif key == "minimum":
            if is_type(value, "number") and value < rule:
                wrong("must be at least %s" % rule)
        elif key == "maximum":
            if is_type(value, "number") and value > rule:
                wrong("must be at most %s" % rule)
        elif key == "minItems":
            if isinstance(value, list) and len(value) < rule:
                wrong("needs at least %d entries" % rule)
        elif key == "maxItems":
            if isinstance(value, list) and len(value) > rule:
                wrong("has more than %d entries" % rule)
        elif key == "minProperties":
            if isinstance(value, dict) and len(value) < rule:
                wrong("needs at least %d entries" % rule)
        elif key == "maxProperties":
            if isinstance(value, dict) and len(value) > rule:
                wrong("has more than %d entries" % rule)
        elif key == "items":
            if isinstance(value, list):
                for i, v in enumerate(value):
                    found += problems(v, rule, root, "%s.%d" % (field, i) if field else str(i))
        elif key == "required":
            if isinstance(value, dict):
                found += [{"field": (field + "." if field else "") + k, "message": "is missing"} for k in rule if k not in value]
        elif key == "propertyNames":
            if isinstance(value, dict):
                for k in value:
                    found += problems(k, rule, root, (field + "." if field else "") + k)
        elif key in ("properties", "additionalProperties"):
            if isinstance(value, dict):
                found += members(value, key, schema, root, field)
        else:
            raise ValueError("schema.py does not know the keyword %r" % key)
    return found


def members(value, key, schema, root, field):
    known, found = schema.get("properties", {}), []
    for k, v in value.items():
        path = (field + "." if field else "") + k
        if key == "properties":
            if k in known:
                found += problems(v, known[k], root, path)
        elif k not in known:
            rule = schema["additionalProperties"]
            if rule is False:
                found.append({"field": path, "message": "is not a known field", "accepted": sorted(known)})
            elif isinstance(rule, dict):
                found += problems(v, rule, root, path)
    return found
