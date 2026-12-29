"""Files of the user: attached files, pictures of parts, datasheets. Each content is stored once, under its SHA-256:
<data folder>/media/ab/ab12....png. That SHA-256 is its id, and /api/attachments/<id> its address.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import hashlib
import mimetypes
import os
import re
import tempfile

MAX_FILE = 64 << 20
PICTURES = {".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}


def write_private(path, data):
    """Replace a file in one step. Only the user can read it."""
    fd, tmp = tempfile.mkstemp(dir=path.parent)     # mkstemp makes it with mode 0600
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def picture(data):
    """The ending for a picture that a browser may show, going by the first bytes, because a name can lie. Else None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return None


class Media:
    def __init__(self, folder):
        self.folder = folder / "media"

    def add(self, data, name=""):
        """Keep the bytes -> {id, path, mime, size}. The same bytes again cost nothing."""
        id = hashlib.sha256(data).hexdigest()
        if self.find(id) is None:
            ending = picture(data) or os.path.splitext(name)[1].lower()
            if not re.fullmatch(r"\.[a-z0-9]{1,10}", ending) or (ending in PICTURES and not picture(data)):
                ending = ".bin"
            path = self.folder / id[:2] / (id + ending)
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            write_private(path, data)
        return self.find(id)

    def find(self, id):
        """-> {id, path, mime, size} or None"""
        if not re.fullmatch(r"[0-9a-f]{64}", id):
            return None
        for path in (self.folder / id[:2]).glob(id + ".*"):
            mime = PICTURES.get(path.suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            return {"id": id, "path": path, "mime": mime, "size": path.stat().st_size}
        return None
