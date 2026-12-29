#!/usr/bin/env python3
"""Writes THIRD_PARTY_TRAY.md: every Rust package of Cargo.lock with its licence, and the notices that an installer has to bring along.

    python3 scripts/third-party.py      after every change of Cargo.lock

It takes nothing but Cargo and what that has fetched, and at the end the part about the libraries in the .AppImage, as it is in appimage-libraries.md. If a package has a licence
that isn't known here, it stops.
"""
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
TARGETS = {"Linux": ("x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"), "macOS": ("aarch64-apple-darwin", "x86_64-apple-darwin"), "Windows": ("x86_64-pc-windows-msvc",)}
# The text of each licence that the app needs, from the file of a package that has only this one. Where there is a choice, the first of them that is offered.
TEXTS = {"MIT": ("tauri", "LICENSE-MIT"), "Apache-2.0": ("tauri", "LICENSE-APACHE-2.0"), "BSD-3-Clause": ("alloc-no-stdlib", "LICENSE"), "ISC": ("libloading", "LICENSE"),
         "MPL-2.0": ("cssparser", "LICENSE"), "Unicode-3.0": ("icu_provider", "LICENSE"), "Unlicense": ("ksni", "UNLICENSE"), "Zlib": ("foldhash", "LICENSE")}
COPYRIGHT = re.compile(r"\W*(copyright\W+(\(c\)|©|\d{4}).*)", re.I)


def cargo(*arguments):
    return subprocess.run(["cargo", *arguments, "--locked"], cwd=ROOT, check=True, stdout=subprocess.PIPE, text=True).stdout


def used(licence):
    """'(MIT OR Apache-2.0) AND Unicode-3.0' -> ['MIT', 'Unicode-3.0']"""
    choices = [part.strip("()").split(" OR ") for part in licence.split(" AND ")]
    return [next(known for known in TEXTS if known in choice) for choice in choices]


def lines(file):
    return file.read_text(encoding="utf-8", errors="replace").splitlines()


def whose(package):
    """The copyright notices in its licence files, or else its authors"""
    files = sorted(f for f in pathlib.Path(package["manifest_path"]).parent.iterdir() if re.match(r"(un)?licen[cs]e|copying|copyright|notice", f.name, re.I) and f.is_file())
    found = [COPYRIGHT.match(line) for file in files for line in lines(file)]
    notices = dict.fromkeys(re.sub(r"\s+", " ", m[1]).strip(" */") for m in found if m)
    authors = [re.sub(r"\s*<.*", "", author) for author in package["authors"]]
    return "; ".join(notices) or ("by " + ", ".join(authors) if authors else "")


def table(head, rows):
    clean = lambda cell: cell.replace("|", "\\|").replace("<", "&lt;")
    return ["| " + " | ".join(head) + " |", "|---" * len(head) + "|", *("| " + " | ".join(map(clean, row)) + " |" for row in rows), ""]


packages = {(p["name"], p["version"]): p for p in json.loads(cargo("metadata", "--format-version", "1"))["packages"] if p["source"]}
systems = {key: [] for key in packages}
for system, targets in TARGETS.items():
    trees = "".join(cargo("tree", "-p", "hardwire-tray", "-e", "normal", "--prefix", "none", "-f", "{p}", "--target", target) for target in targets)
    for key in set(re.findall(r"^(\S+) v(\S+)", trees, re.M)) & packages.keys():
        systems[key].append(system)
inside, beside = [], []
for key in sorted(packages):
    package = packages[key]
    # Cargo still takes the old way to write OR
    licence = re.sub(r"\s*/\s*", " OR ", package["license"])
    link = "[%s](https://crates.io/crates/%s/%s)" % (key[0], *key)
    if systems[key]:
        inside.append((link, key[1], licence, ", ".join(systems[key]), whose(package)))
    else:
        beside.append((link, key[1], licence))
needed = {name for row in inside for name in used(row[2])}
mozilla = [row[0] for row in inside if "MPL-2.0" in used(row[2])]
places = {name: pathlib.Path(p["manifest_path"]).parent for (name, _), p in packages.items()}
texts = []
for name in sorted(needed):
    package, file = TEXTS[name]
    text = "\n".join(line.rstrip() for line in lines(places[package] / file) if not COPYRIGHT.match(line)).strip()
    texts += ["### " + name, "", "```text", text, "```", ""]
(ROOT / "THIRD_PARTY_TRAY.md").write_text("\n".join([
    "# What the app for the menu bar and the tray is made of", "",
    "Written by `scripts/third-party.py` from `Cargo.lock`, which names %d Rust packages of others. %d of them are in the app for at least one system. The other %d only help" % (len(packages), len(inside), len(beside)),
    "to build it, or are for systems that it isn't made for. Hardwire's own licence is in `LICENSE`, and that of the font Inter in `ui/inter.LICENSE`. The `.AppImage` for",
    "Linux also has libraries of Ubuntu in it, see [below](#libraries-in-the-appimage).", "",
    "## In the app", "",
    "Where a package offers a choice of licences, the app uses it under MIT, or if that isn't among them, under Apache 2.0. The texts of the licences are",
    "[below](#the-licences). Without a copyright notice in its licence file, a package has the names of its authors here, if it tells them.", "",
    "%s are under the Mozilla Public License 2.0. They are used as they are, and their source code is where the link leads." % ", ".join(mozilla), "",
    *table(("Package", "Version", "Licence", "In the app for", "Copyright"), inside),
    "## Not in the app", "", *table(("Package", "Version", "Licence"), beside),
    "## The licences", "", *texts,
    (ROOT / "scripts/appimage-libraries.md").read_text(encoding="utf-8")]), encoding="utf-8")
print("THIRD_PARTY_TRAY.md: %d packages in the app, %d beside it, texts of %s" % (len(inside), len(beside), ", ".join(sorted(needed))))
