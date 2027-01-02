"""Looks up a part on the web: a picture, a datasheet, its buses, and for the verb lookup also its size.

By itself it asks only the shops below, Wikipedia and Wikimedia Commons, and tells them only the name of the part. If an agent searches
with lookup, GitHub gets the name too, because many CAD models are there. A product page, a datasheet, a picture or a source file is opened if the user,
an invoice or an agent gave its address. The user can turn all of this off; then only a picture is fetched whose own address somebody
gives.

Everything goes over HTTPS to public addresses. Nothing here can reach this computer, the home network or a cloud's own services,
wherever a page redirects to.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import concurrent.futures
import contextlib
import functools
import html
import http.client
import ipaddress
import itertools
import json
import math
import re
import socket
import ssl
import threading
import time
import urllib.parse
import zlib

from . import __version__, boards, documents, facts
from .catalogue import TYPES
from .contract import Refused
from .media import picture
from .names import near, volts_in

AGENT = "Hardwire/%s (+https://github.com/Keven-Crick/hardwire)" % __version__
PAUSE = 1.0                         # seconds between two requests to the same place
PAGE, PICTURE, DATASHEET = 3 << 20, 4 << 20, 32 << 20       # bytes. A page of Amazon can have more than 2 MB
MOST_SIZES = 12                     # of one page or datasheet, for an agent
NAT64 = ipaddress.ip_network("64:ff9b::/96")
PUBLIC_6 = ipaddress.ip_network("2000::/3")          # every public IPv6 address begins like this
SHOPS = (                           # their search answers in JSON, for the search box on their page. only: ask it for these names. more: what else to search for
    ("The Pi Hut", "https://thepihut.com", "", ""), ("Pimoroni", "https://shop.pimoroni.com", "", ""),
    ("AZ-Delivery", "https://www.az-delivery.com/en", "", " -tag:ebook"),         # each part has a booklet with the same name there
    ("M5Stack", "https://shop.m5stack.com", r"\bm5|\bcores3\b|\batom", ""), ("LILYGO", "https://lilygo.cc", r"lilygo|ttgo|\bt-\w", ""),
)
PLAIN_THINGS = tuple((re.compile(r"\b(?:%s)(?!.*\b(?:driver|controller|tester|charger|reader|adapter|module|shield|board|holder|bracket|mount|horn|clip|connector)\b)" % words, re.I), article) for words, article in (
    # articles in Wikipedia whose picture shows what somebody has in a drawer. What Hardwire has a picture of its own for isn't here
    (r"photo-?resistor|ldr\b", "Photoresistor"), (r"thermistor|ntc\b", "Thermistor"), (r"trim", "Trimmer (electronics)"), (r"ceramic cap", "Ceramic capacitor"), (r"film cap", "Film capacitor"),
    (r"tantal", "Tantalum capacitor"), (r"inductor|choke", "Inductor"), (r"zener", "Zener diode"), (r"diode", "Diode"), (r"mosfet", "MOSFET"), (r"transistor", "Transistor"), (r"(?<!liquid )crystal", "Crystal oscillator"),
    (r"fuse", "Fuse (electrical)"), (r"solid.state relay|ssr\b", "Solid-state relay"), (r"servo", "Servo (radio control)"), (r"reed\b", "Reed switch"), (r"dip.switch", "DIP switch"), (r"voltage regulator", "Voltage regulator"),
    (r"(?:jumper|dupont) (?:wire|cable|lead)", "Jump wire"), (r"header", "Pin header"), (r"screw terminal", "Screw terminal"), (r"crocodile|alligator", "Crocodile clip"), (r"ribbon cable", "Ribbon cable"),
    (r"(?:usb|type)[ -]?c\b.*cable", "USB-C"), (r"heat.?shrink", "Heat-shrink tubing"), (r"perf ?board|proto(?:typing)? ?board", "Perfboard"), (r"strip ?board|vero ?board", "Stripboard"),
    (r"battery (?:holder|case|box)", "Battery holder"), (r"18650", "18650 battery"), (r"9 ?v.*batter", "Nine-volt battery"), (r"aa\b.*batter", "AA battery"), (r"(?:coin|button) cell", "Button cell"),
    (r"soldering iron", "Soldering iron"), (r"solder\b(?! (?:paste|wick|mask|sucker|ball))", "Solder"), (r"(?:micro ?)?sd card", "SD card"), (r"electret", "Electret microphone"),
))


class Later(Exception):
    """It could work another time: there is no connection, or the shop asks for a pause."""


class Busy(Later):
    """The site is there and asks for a pause. Many send programs away like this."""


class TurnedOff(Exception):
    """The user doesn't want parts to be looked up."""


allowed = lambda: False             # nothing goes out before inventory.py has put the user's setting here


# Requests

def parts_of(url):
    """-> an address, taken apart. Refused if Hardwire doesn't open such an address, or if it is none: people, pages and servers can say
    anything."""
    try:
        u = urllib.parse.urlsplit(url)
        if u.scheme == "https" and re.fullmatch(r"[^\0- %\x7f]+", u.hostname or "") and u.port in (None, 443) and u.username is None:
            return u
    except ValueError:              # https://[bad/
        pass
    raise Refused("invalid_arguments", "Hardwire only opens plain https:// addresses, not %s" % url[:200])


def joined(base, link):
    """The address that a link on a page leads to, or "" if it makes no sense"""
    try:
        return urllib.parse.urljoin(base, link.strip())
    except ValueError:
        return ""


def addresses(host):
    """Where a name leads. Refused if any of it is not on the public internet."""
    try:
        found = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as e:
        raise Later("There is no connection to %s (%s)." % (host, e))
    for *_, place in found:
        a = ipaddress.ip_address(place[0].partition("%")[0])
        if a.version == 6:          # an IPv4 address can be wrapped in an IPv6 one
            a = a.ipv4_mapped or (ipaddress.ip_address(int(a) & 0xFFFFFFFF) if a in NAT64 else a.sixtofour or a)
        if not a.is_global or a.is_multicast or a.version == 6 and a not in PUBLIC_6:
            raise Refused("invalid_arguments", "%s is not on the public internet, so Hardwire doesn't open it." % host)
    return found


class Connection(http.client.HTTPSConnection):
    """Goes to the addresses that were checked. Asking for the name again could lead elsewhere."""

    def __init__(self, host, places, timeout):
        super().__init__(host, timeout=timeout)
        self.places, self.tls = places, ssl.create_default_context()

    def connect(self):
        for n, (family, kind, protocol, _, place) in enumerate(self.places):
            s = socket.socket(family, kind, protocol)
            try:
                s.settimeout(self.timeout)
                s.connect(place)
                self.sock = self.tls.wrap_socket(s, server_hostname=self.host)
                return
            except OSError:
                s.close()
                if n == len(self.places) - 1:
                    raise


def unpacked(data, limit):
    """Undoes gzip and deflate, up to one byte above the limit: a few KB can hold gigabytes."""
    out = b""
    while data:
        has_head = data[:2] == b"\x1f\x8b" or data[0] & 15 == 8 and int.from_bytes(data[:2], "big") % 31 == 0
        z = zlib.decompressobj(47 if has_head else -15)         # some servers leave out the head of deflate
        out += z.decompress(data, limit + 1 - len(out))
        if len(out) > limit:
            break
        if not z.eof:
            raise zlib.error("the answer breaks off")
        data = z.unused_data if z.unused_data[:2] == b"\x1f\x8b" else b""       # gzip can have several parts
    return out


def fetch(url, limit, seconds=15):
    """-> (the bytes, the address they came from)"""
    end = time.monotonic() + 2 * seconds
    for _ in range(5):
        u = parts_of(url)
        c = Connection(u.hostname, addresses(u.hostname), seconds)
        try:
            keep = "/%:@!$&'()*+,;=~-._?"
            c.request("GET", urllib.parse.quote(u.path or "/", keep) + ("?" + urllib.parse.quote(u.query, keep) if u.query else ""),
                      headers={"User-Agent": AGENT, "Accept": "*/*", "Accept-Encoding": "gzip, deflate"})
            r = c.getresponse()
            if r.status in (301, 302, 303, 307, 308) and r.headers["Location"]:
                url = joined(url, r.headers["Location"]) or r.headers["Location"]
                continue
            if r.status == 429 or r.status >= 500:
                raise (Busy if r.status in (429, 503) else Later)("%s asks to come back later (%d)." % (u.hostname, r.status))
            if r.status != 200:
                raise Refused("blocked_by_site" if r.status in (401, 403) else "not_found", "%s answered %d %s." % (u.hostname, r.status, r.reason), 404)
            data, large = bytearray(), Refused("too_large", "%s is larger than %d MB." % (url[:200], limit >> 20), 413)
            while piece := r.read1(65536):
                data += piece
                if len(data) > limit:
                    raise large
                if time.monotonic() > end:
                    raise Later("%s is too slow." % u.hostname)
            data = unpacked(bytes(data), limit) if r.headers.get("Content-Encoding", "").lower() in ("gzip", "x-gzip", "deflate") else bytes(data)
            if len(data) > limit:
                raise large
            return data, url
        except (OSError, http.client.HTTPException, zlib.error) as e:
            raise Later("%s didn't answer (%s)." % (u.hostname, e or type(e).__name__))
        finally:
            c.close()
    raise Refused("blocked_by_site", "%s redirects in circles." % url[:200], 404)


turns, turn = {}, threading.Lock()


def ask(url, limit=PAGE, *seconds):
    """A request of a look-up: fetch, but one after the other for each place, with a pause between. Whatever tells somebody the name of a
    part goes through here, so this is where the user's switch works, also in the middle of a look-up."""
    host = parts_of(url).hostname
    with turn:
        now = time.monotonic()
        at = turns[host] = max(now, turns.get(host, 0) + PAUSE)
    time.sleep(at - now)
    if not allowed():
        raise TurnedOff
    return fetch(url, limit, *seconds)


def picture_from(url, media, width=600, looks_up=False):
    """-> the id of the picture in media. looks_up: an agent wants to see it, so the user's switch counts here too. There is no pause between pictures: a browser loads all those of a page at once"""
    if looks_up and not allowed():
        raise TurnedOff
    if parts_of(url).hostname == "cdn.shopify.com":
        url += ("&" if "?" in url else "?") + "width=%d" % width
    data, _ = fetch(url, PICTURE)
    if picture(data) is None:
        raise Refused("invalid_arguments", "%s is not a PNG, JPEG, GIF or WebP picture." % url[:200])
    return media.add(data)["id"]


# Is it the same thing? A wrong picture is worse than none.

SAYS_LITTLE = {"and", "to", "with", "board", "breakout", "module", "dev", "development", "compatible", "style", "original", "pack", "data", "solderless", "r3", "adafruit", "seeed", "sparkfun", "studio"}
AMOUNT, NO_VOLTS = (re.compile(r"(?<![\w-])\d+(?:[.,]\d+)?[ -]?(?:[km]?(?:%sw(?!/)|a|ah|m|ohms?|ω)|cm|[gmk]b|pcs|pieces?|packs?|pins?)(?!\w)" % volts, re.I) for volts in ("v|", ""))          # the second one leaves volts alone


def words(text):
    text = re.sub(r"\brev\.? ?(\d)", r"r\1", re.sub(r"(\d)\s+(?=(?:v|a|w|k|mm|cm|mah|ma)\b(?!/))", r"\1", re.sub(r"(?<=\d) ?v[ad]c\b", "v", text.lower())))          # 12 VDC, and 5 W, but not BugC2 w/ M5StickC
    text = re.sub(r"\besp32[ -]?(?=[schp]\d)", "esp32", re.sub(r"\beps32", "esp32", text))       # ESP32-C3 and ESP32C3. Sellers also write EPS32
    text = re.sub(r"\bsuper[ -]mini\b", "supermini", re.sub(r"(?<=blue)pill|(?<=black)pill", " pill", text))
    text = re.sub(r"\bwi-fi\b", "wifi", re.sub(r"\bmicro[: ]bit\b", "microbit", text))
    return {w if len(w) < 4 or w.endswith("ss") else w.rstrip("s") for w in re.findall(r"\d+[.,]\d+\w*|[^\W_]+", text)} - SAYS_LITTLE


A_NUMBER, A_UNIT = r"\d+(?:[.,]\d+)?", r"[kmgµμunp]?(?:v(?:ac|dc)?|w|a|ah|f|h|m|hz|b|ohm|ω)"
VALUE = re.compile(r"{0}-?(?:{1}|[kmgµμunp]|x\d+\w*|x?a{{2,3}}|pcs|piece|pack|pin|point|way|p|inch|bit|ch|channel)?|(?:{0}(?:{1})?[/-])+{0}{1}|{0}v{0}m?a".format(A_NUMBER, A_UNIT)          # 100nF, 2xAA, 3-6V, 5.5mm/2.1mm, 5V3A
                   + r"|(?:v|rev)\d+(?:[.,]\d+)*|i2[cs]|rs-?(?:485|232)|usb-?\d.*|mp3|rj45|m5stack")
MCU = re.compile(r"(?:ws28|sk68)\d\d[a-z0-9]*|ch34\d[a-z]?|cp210\d|(?:esp32|esp8266|rp2\d{3}|nrf5\d+|stm32|gd32|ch32|atmega|attiny|samd)[a-z0-9]*(?:-[schp]\d+)?")


def models(name):
    """What identifies a product: BME280, HC-SR04. Not a value such as 100nF, and not a chip that sits on many products, such as a microcontroller, a CH340 or a WS2812B."""
    name = re.sub(r"-(?=n\d{1,2}(?:r\d{1,2})?v?\b)", " ", facts.head(name).lower())      # ESP32-S3-DevKitC-1-N16R8: the end is the size of its memory
    return [w for w in re.findall(r"[a-z0-9]+(?:[-./][a-z0-9]+)*", name)
            if len(w) > 3 and re.search(r"[a-z]", w) and re.search(r"\d", w) and not VALUE.fullmatch(w) and not MCU.fullmatch(w)]


# What is sold for a thing, as the last word of its name says it: an 18650 battery holder. AROUND only says so for a SIMPLE thing. For others it says what they are: a TP4056 charger, a motor driver controller board
BESIDE = frozenset("holder clip case box bag enclosure knob cap heatsink sink cover bracket horn tester mount stand".split())
AROUND = frozenset("charger driver controller adapter adaptor shield hat gauge monitor meter manager regulator jumper supply socket snap cable connector".split())
SIMPLE = frozenset("battery batterie lipo led button breadboard buzzer motor servo relay speaker supply".split())


def is_only_for(name, thing):
    """Is what has this name only something for the thing, or does the thing only come with it? An 18650 battery holder, a clip for 9V batteries and a robot with LiPo battery are no battery, but a battery with a clip is one"""
    split = lambda text: [w.removesuffix("s") for w in re.findall(r"[^\W_]+|[^\w\s/-]|(?<=\s)[\u2013\u2014-](?=\s)", text.lower())]          # a sign ends what belongs together
    its, said = [w for w in split(thing) if w.isalnum()], split(without_extras(facts.head(name)))
    its += ["adapter", "adaptor", "charger"] * ("supply" in its) + ["holder", "case", "box"] * any(re.fullmatch(r"\dxaa", w) for w in its)          # they are called so, too: 4xAA are cells in a holder
    isIt = lambda word: any(word.startswith(w) for w in its)
    for i, noun in enumerate(said):
        if noun in BESIDE | AROUND and noun not in its and i:
            near, far = said[i - 1], said[i - 2] if i > 1 else ""
            # battery holder, and battery storage case. But panel mount and JST connector say how it is built
            word = near if isIt(near) or noun in ("mount", "stand", "connector") or not near.isalpha() or near in ("and", "or") else far
            if isIt(word) and (noun in BESIDE or word in SIMPLE):
                return True
    if any(map(isIt, said)) or not any(map(isIt, split(name))):
        return False
    # It only stands behind for or with. So it isn't the thing, unless that is a number: Display for Arduino SSD1306
    return all(w.isalpha() for w in thing.split()) or any(word in BESIDE or word in AROUND and SIMPLE & {*its} for word in said)


def fit(name, title):
    """How likely this product is that part. 0: it isn't."""
    if is_only_for(title, name) or is_only_for(name, title):
        return 0
    ours, theirs = facts.head(name), facts.head(title)
    kinds, chips = {"board" if known_boards(text) else facts.category(text) for text in (name, title)} - {"other"}, {facts.chip(name), facts.chip(title)} - {None}
    if len(kinds) > 1 or len(chips) > 1:
        return 0
    mine, its, known = words(ours), words(theirs), models(name)
    share = len(mine & its) / max(1, len(mine | its))
    if known:
        hits = [m for m in known if re.search(r"(?<![a-z0-9])%s(?!\d)" % "[-_ ./]?".join(re.sub(r"[-./]", "", m)), theirs.lower())]
        return 1 + share if 2 * sum(map(len, hits)) >= sum(map(len, known)) else 0
    return share if mine <= its and share >= 0.5 else 0


ABOUT_IT = re.compile(r"(?:gpio|io|d|data)\d*|pins?|num|q?spi|i2[cs]|uart|cs|s?clk|sck|rst|reset|mosi|miso|sda|scl|dc|signals?|init|config\w*|definitions?|assignments?|mapping|mounting|holes?|outline|wiring|"
                      r"github|com|site|repository|official|sources?|code|examples?|h|v\d[\w.,]*|n\d{1,2}(?:r\d{1,2})?[vsx]?", re.I)          # what agents want to know about a board, its version and its memory: N16R8, N4X
VARIANT = re.compile(r"pro|plus|mini|lite|long|sense|amoled|se|adv(?:anced?)?|matter|reverse|wrover", re.I)            # what makers call another board of the same family
NO_NAME = re.compile(r"\b(?:%s)\b" % VARIANT.pattern)           # with small letters it is an ordinary word: plus 5V
WORD = re.compile(r"v?\d+(?:[.,]\d+)+\w*|[^\W_]+", re.I)
# What goes with a board. A thing whose name says one of these isn't the board, unless it only comes with it
BESIDE_IT = re.compile(r"(?:shield|carrier|shell|case|enclosure|cover|holder|stand|mount|bracket|hat|cable|adapt[eo]r|expansion|breakout|sleeve|bumper|cooler|fan|heatsink|sink|badge|patch|sticker|book|card|robot\w*|rover|suppl(?:y|ie|ier)|psu|charger|accessor(?:y|ie))s?", re.I)


ORDER = re.compile(r"\d{9}")                    # what Seeed calls a board in its shop: 113991254


@functools.cache
def board_names():
    """[(board, the words of one of its names, the chip that it has, the chip that this name says, is this name enough, or does the chip have to be there as well), ...]. One short word never is: Micro, Zero"""
    known, rows = [(b, name) for b in boards.all().values() if b["id"] != b["chip"] for name in (b["name"], *b["aliases"], b["id"])], []
    invented = {name for _, name in known if re.fullmatch("[a-z]{7,}", name)}         # nothing else is called so: cardputer
    for b, name in known:
        those = words(name)
        isEnough = bool(models(name) or ORDER.fullmatch(name) or name == b["name"] and len(those) > 1 or those & invented)
        if isEnough or re.search(r"\W", name):
            rows.append((b, those, facts.chip(b["chip"]), facts.chip(name), isEnough))
    return rows


@functools.cache
def no_news(id):
    """What needs no mention in a title about this board: (the words of its names, all those of its card). That it has a display is no news, but which one is"""
    b = boards.get(id)
    names, screen = " ".join([b["name"], *b["aliases"], b["chip"], b["chip"].partition("-")[0]]), b.get("screen")
    own = [names]
    if screen:
        own += ["display screen touch touchscreen " + ("oled" if re.match("ssd13|sh11", screen["driver"], re.I) else "lcd tft ips"), "%(driver)s %(w)dx%(h)d %(h)dx%(w)d inch %(inch)s %(inch)sinch %(inch).1f" % screen]          # 2 and 2.0 inch
    own += [NO_NAME.sub("", line) for line in b["facts"] + b.get("traps", []) if "other board" not in line]          # its card also describes the Sense. But the Long is another board, it says
    if "Bluetooth" in " ".join(b["facts"]):         # what has a radio can speak Matter. An Arduino Nano can't, so the Nano Matter is another board
        own.append("matter")
    return words(names).union(WORD.findall(names.lower())), words(" ".join(own))


def named(text):
    """-> {id: the words of its name}: the boards whose full name is in a text, or the number of their model, or an alias and the same chip: Hosyond also sells a 3.5 inch screen without one"""
    ours, chip, found = words(text), facts.chip(text), {}
    for b, those, its, says, isEnough in board_names():
        if those <= ours and chip in (None, its, says) and (isEnough or chip == its):         # an Arduino Nano ESP32 has an ESP32-S3
            found[b["id"]] = max(found.get(b["id"], those), those, key=len)
    return {id: those for id, those in found.items() if len(those) == max(map(len, found.values()))}           # Pico W, and not Pico too


def known_boards(text):
    """-> [(board, words, variant)]: the boards of Hardwire that a title or a search may be about, what the text says beyond that name up to there, and which of these words name another variant, such
    as Long. A shield for a board isn't one"""
    text = facts.head(only_part(text))          # not what a case is for
    ours, found = words(text), named(text)
    said = []
    for b in map(boards.get, found):
        ends = [m.start() for m in re.finditer(r"[(\[,;|]| [-–] |\bw(?:ith\b|/)|$", text)]           # Uno Rev3, 5 V | GitHub - its maker/T-Display-S3-Long
        begins = next(text[:end] for end in ends if found[b["id"]] <= words(text[:end]) or end == ends[-1])
        rest = re.split(r"\bw(?:ith\b|/)", text[len(begins):])[0]
        if any(map(BESIDE_IT.fullmatch, words(begins))) or re.match(r"\s?[(\[\u2013-]\s?[^()\[\],;|]*?\b%s\s?(?:[)\],;|]|$)" % BESIDE_IT.pattern, rest, re.I):            # Uno (Proto Shield), Uno - case
            continue
        (name, own), variant = no_news(b["id"]), []
        more = ours - own
        for before, w in itertools.pairwise(["", *WORD.findall(text)]):         # only right beside the name: T-Display-S3 (Long), but not DFPlayer Mini or how long. AMOLED counts anywhere, if the board has another screen
            if VARIANT.fullmatch(w) and words(w) & more and (name & {before.lower(), *words(before)} or before in variant or b.get("screen") and w.lower() == "amoled"):
                variant.append(w)
        beyond = [w for w in WORD.findall(begins) if words(w) & more and not ABOUT_IT.fullmatch(w)]
        said.append((b, list(dict.fromkeys(beyond + variant)), " ".join(dict.fromkeys(variant))))
    return said


# What a thing with this name is. Each word of it becomes a letter, and one pattern tells the board itself from what is for it and from another board of its family

KIT = re.compile(r"kits?|bundle|package", re.I)
A_BOARD = re.compile(r"(?:mother|main)?boards?|brd|computers?|desktop|sbc|(?:micro)?controllers?|mcu|modules?", re.I)
# What shops say about any board: its maker, what is soldered to it, its memory, how many there are
PLAIN = re.compile(r"(?:pre|un)?soldered|pre|headers?|pins?|usb|flash|p?s?ram|memory|cores?|single|dual|quad|bit|arm|cortex|cpu|processor|[gmk]hz|wireless|wi-?fi|wlan|lan|bluetooth|ble|internet|things|iot|serial|interface|control|"
                   r"lua|micropython|circuitpython|open|source|free|data|detailed|tutorial|learning|projects?|general|flexible|works|great|low|high|cost|power|performance|smallest|tiny|size|micro|mini|max|minimum|system|"
                   r"starter|beginners?|plug|play|super|ultimate|complete|completed|full|basic|most|extreme|barebones|essentials?|kickstarter|go|based|based? on|master|components|"
                   r"original|genuine|genuino|official|clone|new|used|spare|latest|discontinued|eol|version|model|edition|type|my|the|an|of|on|in|by|uk|us|eu|non?|x\d*|black|blue|red|green|white|purple|smd|dip|"
                   r"arduino|nodemcu|esp|wroom|stmicroelectronics|mbed|az|delivery|azdelivery|hiletgo|elegoo|keeyees|makerfocus|diymore|aitrip|canakit|vilros|pcs|pieces?|rev\d?|r[1-3]|20[12]\d|\d+[.,]\d+|\d[\d.,]*(?:[gmk](?:b|hz|bit|bytes?)?|bit|pcs?|pack|pins?|x|[deufs])|(?:a|abx|akx|bbc)?\d{5,}|bcm\d+\w*", re.I)
A_PI = re.compile(r"raspberry|r?pi\d?|zero|model|modbp|\d?b|\d+|plus|[12]?wh?|h", re.I)          # all that the name of a Raspberry Pi says
SOCKET = re.compile(r"\b(?:(?:micro|mini)[ -]?usb|(?:usb[ -]?)?type[ -]?c|usb[ -][abc])\b", re.I)          # a Nano with mini USB is no Nano Mini
RADIOS = {"WiFi", "BLE", "LoRa", "Zigbee", "Ethernet"}
SUPPLY = re.compile(r"suppl(?:y|ies)|psus?|chargers?", re.I)
SIGNS = {",": r"[()\[\],;|]|[:\u2013\u2014-](?=\s)|(?<=\s)[\u2013\u2014-]", "~": r"\bnot\s+incl\w*", "!": r"\bincluded\b|\bincl\b\.?(?=\s*(?:[)\],;|]|$))", "-": r"\bw/o\b|\b(?:without|excl\w*|no)\b(?=\.?\s)", "+": r"\bw/(?!o\b)|\b(?:with|incl(?:udes|uding)?)\b\.?|(?<=\s)\+(?=\s)(?!\s+(?:wi-?fi|bluetooth|ble|bt)\b)"}
TOKEN = re.compile("|".join("(%s)" % sign for sign in SIGNS.values()) + "|wi-fi|based? on|" + WORD.pattern, re.I)
# The board isn't what is missing, and no variant stands right behind its name: ESP32 CAM, ESP32-WROVER Board. [Who sells it] [a kit with] what any board can be called, its name. A number or a variant right behind it belongs to it: Nano 33, Nano (Matter).
# There it ends, or something comes with it or is missing, or it says that it is a board, or a kit with it
ITSELF = re.compile(r"(?!.*-[^,+]*[no]|.*ov),*(?:(?=[^+-]*[nk])u)?(?:[pnkdv,]*k[pnkdv,]*\+u?)?[pnkdv,]*o(?:[op,]|(?<!o)(?<!o,)[dv])*"
                    r"(?:(?:\+(?:[ponkdv]*|[^cr,+-]*b[^,+-]*)(?:[,+-].*)?|-.*)?|n[^bcr,+-]*(?:[,+-].*)?|k(?!p?[bc]).*)")
squeezed = lambda name: re.sub(r"[\W_]", "", name.lower())


def without_extras(name):
    """A name up to what comes with the thing, or what it lacks"""
    return re.split("%(+)s|%(-)s" % SIGNS, name, flags=re.I)[0]


def spelled(name, isIts, b):
    """A name with a letter for each word. o: the name of the board has it, as isIts(word) says. p: any board can be called so, or its card says it. n: it says that it is a board. k: a kit. b: what goes with a board. c: a part of
    another kind. v, r: another board, by its variant or its radio. d: a number. u: anything else. And , for a new phrase, + for what comes with it, - for what is missing. b is the card of the board, if it has one"""
    own, buses = (no_news(b["id"])[1], facts.buses(" ".join(b["facts"]), True)) if b else (set(), RADIOS)
    said = ""
    for m in TOKEN.finditer(SOCKET.sub(" ", AMOUNT.sub(" ", name))):
        w, isOwn, kind = m[0], words(m[0]) <= own, facts.category(m[0])
        said += [*SIGNS][m.lastindex - 1] if m.lastindex else next(letter for letter, isIt in (
            ("k", KIT.fullmatch(w)), ("n", A_BOARD.fullmatch(w)), ("o", isIts(w)),
            ("p", isOwn and "+" in said.rpartition(",")[2]),           # what its card says can come with it
            ("b", BESIDE_IT.fullmatch(w) or w.lower() == "for"),
            ("v", b and not isOwn and VARIANT.fullmatch(w)), ("r", RADIOS.intersection(facts.buses(w, True)).difference(buses)),           # another board: a Nano Matter, an Uno with Wi-Fi
            ("p", any(plain.fullmatch(w) for plain in (PLAIN, VARIANT, ABOUT_IT)) or MCU.fullmatch(w.lower())),
            ("c", kind not in ("board", "other") and not (b and b.get("screen") and kind == "display")),           # a part of another kind
            ("p", isOwn), ("d", w.isdigit()), ("u", True)) if isIt)
    for sign, same in (("!", "+"), ("~", "-")):          # (USB cable included) is (with USB cable). Uno (not included) is (without Uno)
        said = re.sub(r"([^,+-]*)" + (",?" if sign == "~" else "") + sign, same + r"\1", re.sub(r"(?<=[^pbcd])([pbcd]+)" + sign, same + r"\1", said))
    return said


@functools.cache
def exact_names():
    """{one of its names without spaces and signs: (the board, is that only its id)}. Some ids are ordinary words: micro, zero"""
    known = [b for b in boards.all().values() if b["id"] != b["chip"]]
    return {squeezed(b["id"]): (b, True) for b in known} | {squeezed(name): (b, False) for b in known for name in (b["name"], *b["aliases"])}


def computers(text):
    """The Raspberry Pi that a text names. Nobody programs these with Hardwire, so they have no card. An A+ has another shape"""
    called = {kind: t["called"] for kind, t in TYPES.items() if t["kind"] == "board" and "called" in t and kind not in boards.all()}
    return [kind for kind, name in called.items() if any(re.search(r"\d|zero", m[0]) for m in re.finditer(name, text.lower())) and not re.search(r"(?<![a-z])\d? ?a\+", text.lower())][:1]


@functools.cache
def read(name):
    """-> (the id of the board that a thing with this name is, or None, what its name says beyond the name of a board that it is for, or None). A display for a Pico, a book about it and another board of its family have
    that name in theirs, too"""
    b, isId = exact_names().get(squeezed(name), (None, False))
    if b and not (isId and facts.category(name) != "board"):
        return b["id"], None
    head, beside = facts.head(name), None
    begins = [*itertools.accumulate(re.split(r"(?<=[()\[\],;|]|[:\u2013\u2014-](?=\s))", head))]
    for find in (named, computers):
        found = [*next(filter(None, map(find, begins)), ())]           # by the shortest beginning that names one: what follows can be about another
        if len(found) == 1:
            b = boards.all().get(found[0])
            names = no_news(b["id"])[0] if b else ()
            isIts = lambda w: w.lower() in names or set() < words(w) <= names if b else A_PI.fullmatch(w)
            said = spelled(head, isIts, b)
            if ITSELF.fullmatch(said):
                return found[0], None
            if re.match(r"[^+-]*b", said):           # heat sink, Raspberry Pi 4. But a Feather with a TFT is a board
                beside = " ".join(w for w in WORD.findall(without_extras(head)) if not isIts(w) and not re.fullmatch(r"adapt[eo]rs?", w, re.I))          # one of these for a board gives no power
    return None, beside


def board_of(name):
    return read(name)[0]


def kind_of(name):
    """-> (the category, the microcontroller or None) of a thing with this name. Of a board that Hardwire has, its card says it: a Heltec LoRa 32 is no radio, and an Arduino Nano ESP32 has an ESP32-S3. A USB cable for it is no board"""
    id, beside = read(name)
    if id:
        return "board", boards.all().get(id, {}).get("chip")
    kind, isSupply = facts.category(name), re.search(r"\b(?:%s)\s*(?:[()\[\],;|]|$)" % SUPPLY.pattern, without_extras(facts.head(name)), re.I)          # the last word says what it is: AC/DC Power Supply ESP8266 Relay Board
    if kind == "board" and (beside is not None or isSupply):           # a power supply for an Arduino Due is none, also if nobody knows the Due
        return "power" if isSupply else facts.category(beside).replace("board", "other"), None
    return kind, facts.chip(name)


def of_name(name):
    """-> the fields that a name alone settles"""
    kind, chip = kind_of(name)
    found = {"category": kind, "interfaces": facts.buses(facts.head(name), kind == "board"), "mcu_family": kind == "board" and chip}
    return {k: v for k, v in found.items() if v}


# Sizes, and what a value says about where it is from

KINDS = ("manufacturer_datasheet", "seller_listing", "unverified_pdf", "gallery_image", "measured", "assumed")       # the contract has the same
NUMBER = r"\d{1,5}(?:[.,]\d{1,4})?"
ENDS = r"(?![a-wyz\d]|x(?!\s?\d))"           # no other word begins here, but 25mmx18mm is fine
UNIT = r"mm[²2]?%s|cm(?!²)%s|(?:milli|centi)met(?:er|re)s?|inch(?:es)?|in\b(?=\.?\s?(?:[x×*,;/)]|$))|[\"″”]|''" % (ENDS, ENDS)
OFF = r"(?:\s?(?:±\s?%s|[(（]\s?±\s?%s\s?[)）]))?" % (NUMBER, NUMBER)
SIDE = r"(?:\s?(?:[(（](?:th|[lwhdtv])[)）]|(?:th|[lwhdt])%s))?" % ENDS        # which one it is: 54.5(W) mm, 2.05"L
ONE = r"(%s)%s%s(?:\s?(?:(%s)|[(（]\s?(%s)\s?[)）]))?%s" % (NUMBER, OFF, SIDE, UNIT, UNIT, SIDE)
SIZE = re.compile(r"(?:(?<![\w.,/×-])|(?<=[ØøΦ]))%s(?:\s?(?:[x×*]|by)\s?%s){0,3}" % (ONE, ONE), re.I)
PACKED = re.compile(r"\binclud|\bcontents?\b|\bcomponents?\b|\baccessor|\bin the box\b", re.I)            # how many of what is in the parcel
LENGTHS = re.compile(r"size|dimension|length|width|height|depth|thick|diameter|radius|pitch|hole|spacing|distance", re.I)
LABEL = re.compile(r"([^:：=,;|\t]{2,60}?)\s?[:：=]\s?(?:(?:about|approx\.?|ca\.?|max\.?|only)\s)?$", re.I)
FIRST_WORDS = re.compile(r"(?=.*(?:size|dimension|length|width|height|thickness|diameter|package))((?:[^\W\d_][\w-]* ){1,4}?)(?:(?:is|of|about|approx\.?|ca\.?) )*", re.I)         # Package 2.5mm x 2.5mm
WHOLE = re.compile(r"(?:(?:product|item|board|module|pcb|part|overall|outer|unit|body|outline|physical|external|mechanical|total) )*(?:sizes?|dimensions?|measurements?)(?: [lwhdtx ]+)?(?: in)?(?: mm| cm| inch(?:es)?)?"
                   r"|(?:[lwhd] x )+[lwhdt](?: mm| cm)?")


def measured(text, unit=""):
    """-> [(start, end, [(mm, how far off that can be)])] of the sizes in a line: 25.2mm x 18.0mm, 1 x 0.7 in, 40 cm. unit: for numbers without one"""
    found = []
    for m in SIZE.finditer(text):
        numbers = [(n, one or other) for n, one, other in re.findall(ONE, m[0], re.I)]
        last = next((u for _, u in reversed(numbers) if u), unit).lower()
        if not last or numbers[1:] == [] and last[-1] in "²2":          # no size, or an area
            continue
        size = []
        for n, u in numbers:
            n = n.replace(",", "") if re.fullmatch(r"\d{1,3},\d{3}", n) else n.replace(",", ".")
            by = {"m": 1, "c": 10}.get((u or last)[0].lower(), 25.4)
            size.append((float(n) * by, 0.05 if by == 1 else by * 10.0 ** -len(n.partition(".")[2]) / 2))        # 1.6 inches can be 39.4 to 41.9 mm
        found.append((m.start(), m.end(), size))
    return found


def agree(one, other, exactly=False):
    """Can two values of the same thing both be right? Sizes in any order and unit; one may leave out the height, unless exactly."""
    a, b = (next((size for _, _, size in measured(v)), []) for v in (one, other))
    if not a or not b:
        return called(one) == called(other)
    few, left = (list(size) for size in sorted((a, b), key=len))
    if exactly and len(few) != len(left):
        return False
    for mm, off in few:
        near = next((x for x in left if abs(x[0] - mm) <= off + x[1] + 1e-6), None)
        if near is None:
            return False
        left.remove(near)
    return True


def called(name):
    """Names for the size of the whole thing are one and the same: Product Dimensions, Board size, Item Dimensions LxWxH. Another name stays"""
    plain = " ".join(re.findall(r"[^\W_]+(?:[.,]\d+)?", name.lower()))
    return "size" if WHOLE.fullmatch(plain) else plain


def sizes(lines, kind, source):
    """-> [{name, value, mm, kind, source}] of the sizes in these lines, that of the whole thing first. One in the middle of a sentence has no name, but said: the words around it"""
    found, seen = [], set()
    for line in lines:
        if len(line) > 2000:            # no sentence and no row of a table
            continue
        if len(found) == 200:           # a catalogue; nobody needs all of it
            break
        line = re.sub(r" ?\t[\t ]*", "\t", re.sub(r"[ \xa0]{2,}", "\t", line.strip(" \t•●◦▪*·-")))        # columns, in a table or as a PDF has them
        at, before = 0, []
        unit = re.search(r"\b(mm|cm|inch)(?:es)?\b", re.match(r"\D*", line)[0], re.I)          # Length (mm): 25.2
        for start, end, size in measured(line, unit[1] if unit else "")[:8]:
            value, cell = " ".join(line[start:end].split()), line.rfind("\t", 0, start) + 1
            value += "" if measured(value) else " " + unit[1]
            if any(agree(value, v) for v in before):        # the same in another unit
                continue
            left, just_before = line[:cell].rstrip("\t").rpartition("\t")[2], line[max(at, cell):start].rstrip("ØøΦ")
            inner = LABEL.search(just_before[-80:]) or at <= cell and len(just_before) < 80 and FIRST_WORDS.fullmatch(just_before)
            name = " ".join(filter(None, [left if re.search(r"[^\W\d_]{2}", left) and not measured(left) else "", inner and inner[1].strip(" •-")])).replace(":", "")[:60]
            at = end
            before.append(value)
            if len(size) == 2 and re.match(r"\d\d?\s?[x×]", value):           # the first can say how many: 4 x 2.1 mm mounting holes, 1 x 3.5" screen
                if re.match(r".{0,40}?\bholes?\b", line[end:], re.I):
                    name, size = name or "holes", size[1:]
                elif (re.search(r"(?:^|[:：,;|+&]|\band)\s*$", just_before) and re.match(r"\s?[^\W\d_]", line[end:]) and not LENGTHS.search(name)
                      and (PACKED.search(line[:start]) or not name and re.match(r"1\s?[x×]", value))):          # an item of a list, and a noun follows
                    continue
            same = called(name), tuple(sorted(round(mm) for mm, _ in size))
            if same in seen or not size[1:] and not LENGTHS.search(name):       # 3.5mm audio jack
                continue
            seen.add(same)
            fact = {"name": name, "value": value, "mm": [round(mm, 2) for mm, _ in size], "kind": kind, "source": source}
            found.append(fact if name else {"said": " ".join(line[max(0, start - 100):end + 60].split()), **fact, "name": None})
    rank = lambda f: 2 if not f["name"] else called(f["name"]) != "size"
    kept = []
    for f in sorted(found, key=rank):       # what only repeats the size of the whole thing under another name, or any size without one, adds nothing
        if not any(agree(o["value"], f["value"], exactly=True) for o in kept if rank(o) == 0 or rank(f) == 2):
            kept.append(f)
    return [{k: v for k, v in f.items() if v} for f in kept]


def conflicts(facts):
    """Facts with the same name that can't all be right -> [{name, values}]. Which one is, the caller has to find out, so none is left out"""
    same = {}
    for f in facts:
        if f.get("name"):
            same.setdefault(called(f["name"]), []).append(f)
    return [{"name": name, "values": [{k: v for k, v in f.items() if k != "name"} for f in some]} for name, some in same.items()
            if not all(agree(a["value"], b["value"]) for a, b in itertools.combinations(some, 2))]


# What pages say

AMAZON = re.compile(r"(?:\w+\.)?amazon\.(?:com?\.)?[a-z]{2,3}")
OWN = re.compile(r"(?:featurebullets|productOverview|productDetails|detailBullets(?:Wrapper)?|productDescription|aplus|technicalSpecifications|productFactsDesktop|productSpecifications|productDocuments|whatsInTheBox)(?:_feature_div|Deck)")
BOXES = {"div", "section", "ul", "ol", "table", "nav", "aside", "header", "footer", "article", "form"}
OTHERS = re.compile(r"relate[ds]?(?![a-z])|recommend|similar|suggest|upsell|cross-?sell|xsell|also[-_]|compar(?:e|ison)|reviews?(?![a-z])|recently|sponsor|distributor|breadcrumb|newsletter|cookie", re.I)
OTHERS_BELOW = re.compile(r"^(?:related|recommended|similar|featured|new products|best ?sellers|customers?|people|compare|distributors|more (?:from|like))\b|\byou (?:may|might)\b|\balso (?:like|bought|viewed|suggest|consider|recommend)"
                          r"|\b(?:often|frequently) b(?:ought|uy)\b|\bbought together\b|\brecently viewed\b|\breviews?\b.{0,9}$", re.I)
OURS_BELOW = re.compile(r"(?:(?:key|main|products?|technical|hardware) )?(?:features?|specifications?|specs|details|description|overview|documents?|parameters?|dimensions?)\b", re.I)
BORING = re.compile(r"(?:qty|quantity|(?:unit )?price.*|discount|customer reviews?|best sellers? rank|asin|date first available|upc|ean|\w*hs ?codes?|\w*hts|taric|eccn|coo|rohs.*|warranty.*|type|parameter)\W*", re.I)
DOCUMENTS = [(what, re.compile(says, re.I)) for what, says in (           # which kind of document a link leads to, the most useful first
    ("datasheet", r"data[ _-]?sheet|datenblatt"), ("drawing", r"dimension|outline|(?<![a-z])drawing|mechanical(?:/|[ _-](?:data|info|spec))"),
    ("cad", r"\.(?:step|stp|stl|dxf|3mf|f3d|igs|iges|kicad_mod|kicad_pcb)\b|(?<![a-z])(?:kicad|eagle|cad\b|3d[ _-]?(?:model|file|cad)|step[ _-]?file|footprint)"),
    ("schematic", r"schematic|(?<![a-z])sch(?![a-z])"), ("pdf", r"\.pdf\b"), ("page", r"//(?:docs|wiki|learn)\.|\bwiki\b|\bdocument(?:ation|s)\b|\bresources\b|\bdownloads?\b|\bspec(?:s|ifications?)\b"),
)]
SEEN = re.compile(r"\.(?:pdf|png|jpe?g|svg|dxf)$", re.I)
HARDWARE = [(what, re.compile(says, re.I), ending) for what, says, ending in (           # which file of a repository says how the hardware is built
    ("pins", r"(?<![a-z])pins?(?:out|map|mux)?(?![a-z])[^/]*$|(?:^|/)(?:(?:utilities|board|hardware|variant|(?:user_|board_)?config|user_setup)\.h|bsp/[^/]*\.h)$", re.compile(r"\.(?:h|hpp|c|cpp|ino|py|md|txt|csv|xlsx|json|dtsi?|pdf|png|jpe?g|svg)$", re.I)),
    ("drawing", r"dimension|outline|drawing|mechanical", SEEN), ("schematic", r"schematic|(?<![a-z])sch(?![a-z])", re.compile(r"\.(?:pdf|png|jpe?g|svg|sch|kicad_sch)$", re.I)),
    ("cad", r"", re.compile(r"\.(?:step|stp|stl|3mf|f3d|iges|igs|kicad_mod|kicad_pcb)$", re.I)), ("datasheet", r"data[ _-]?sheet", SEEN), ("pdf", r"", re.compile(r"\.pdf$", re.I)),
    ("file", r"", re.compile(r"\.(?:h|hpp|c|cc|cpp|ino|py|rs|md|txt|csv|ya?ml|toml|ini|dtsi?|overlay)$", re.I)))]          # any other, but only if it has a word that an agent looks for
BORROWED = re.compile(r"(?:^|/)(?:libs?|libraries|managed_components|node_modules|third_?party)/", re.I)         # what somebody else has written
REPOSITORY = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+?)(?:\.git)?(?:/tree/([\w.-]+)(?:/([^?#]*))?)?/?(?:[?#].*)?", re.I)            # name, branch, folder
OFFICIAL = re.compile(r"certificat|rohs|\breach\b|\bfcc\b|conformity|[_-](?:ce|ukca|telec|eudoc|ukdoc)\b|privacy|warranty|\bterms\b|\biso\b|safety", re.I)       # papers without any size
DRAWN = re.compile(r"dimension|outline|(?<![a-z])size|drawing|mechanical|measure|fab[ _-]?print|\d ?mm\b", re.I)
NO_PHOTO = re.compile(r"logo|icon|sprite|badge|payment|avatar|placeholder|banner|hqdefault|shipping|rohs|compare|\.svg\b|\.gif\b|^data:", re.I)
PHOTO = re.compile(r"\.(?:jpe?g|png|webp)\b", re.I)
WALL = re.compile(r"captcha|robot check|not a robot|(?:are you|you're|you are) (?:a )?(?:human|robot)|automated (?:access|queries|requests)|just a moment|pardon our interruption|access (?:to this page )?(?:is |has been )?denied|unusual traffic|verify (?:that )?you|"
                  r"enable (?:js|javascript) and|continue shopping|security check|attention required|_Incapsula_Resource|px-captcha|cf-chl", re.I)


class ProductPage(documents.Page):
    """A web page: what it says about itself for search engines, and what of it is about its product. Menus, other products and what customers
    write are left out, because a size there is that of something else. On a page of Amazon that is nearly all, so there only the boxes in OWN count."""

    def __init__(self, text, url=""):
        self.about, self.meta, self.script, self.raw, self.url = [], {}, None, text, url
        self.is_amazon = AMAZON.fullmatch(urllib.parse.urlsplit(url).hostname or "") is not None
        self.boxes = []                         # those that are open and decide what counts: [tag, how many of these are open in it, is it about the product]
        self.others = 0                         # the level of the heading below which other products are
        self.head, self.heads, self.item, self.term, self.own = None, [], None, None, []
        self.kept = []                          # (what, does it count, where in own, value)
        super().__init__(text)
        self.product = next((x for x in inside(self.about) if x.get("@type") in ("Product", ["Product"], "ProductGroup")), {})
        said = lambda tag: [text for t, text, *_ in self.heads if t == tag and text]
        self.name = next(filter(None, [html.unescape(str(self.product.get("name") or "")).strip(), *said("span"), self.meta.get("og:title")]), "")
        page_name = self.name or next(iter(said("title")), "")
        top, start = max(((text, at) for tag, text, at, _ in self.heads if tag == "h1"), key=lambda h: len(words(h[0]) & words(page_name)), default=("", 0))         # the shop's own name is often an h1 too
        self.title = (self.name or top or page_name)[:200]
        self.start = 0 if self.is_amazon else min([start, *(at for _, text, at, counts in self.heads if counts and OURS_BELOW.match(text))])        # some pages have the title last, and style puts it on top
        own = re.sub(r"\n\s*\n+", "\n", re.sub(r"[ \xa0\u200e\u200f]+", " ", "".join(self.own[self.start:]))).strip()
        self.is_plain = len(own) < (1 if self.is_amazon else 200)       # it is built in another way than others, so all of it has to count
        self.own = self.text if self.is_plain else own

    def counts(self):
        return not self.others and all(box[2] for box in self.boxes) and (not self.is_amazon or self.boxes != [])

    def keep(self, what, value, at=None):
        self.kept.append((what, self.counts(), len(self.own) if at is None else at, value))

    def those(self, what):
        return [v for w, counts, at, v in self.kept if w == what and (self.is_plain or counts and at >= self.start)]

    def handle_starttag(self, tag, attributes):
        a = {k: v or "" for k, v in attributes}
        if tag == "meta":
            self.meta.setdefault(a.get("property") or a.get("name"), a.get("content", ""))
        if tag == "script" and "ld+json" in a.get("type", ""):
            self.script = ""
        for box in self.boxes:
            box[1] += box[0] == tag
        if tag in BOXES and all(box[2] for box in self.boxes):          # in one that doesn't count, nothing does
            if self.is_amazon and not self.boxes:
                if OWN.fullmatch(a.get("id", "")):
                    self.boxes.append([tag, 1, True])
            elif tag in ("nav", "aside", "header", "footer") or OTHERS.search(a.get("id", "") + " " + a.get("class", "")):
                self.boxes.append([tag, 1, False])
        if tag in ("title", "h1", "h2", "h3", "h4") or a.get("id") == "productTitle":
            self.head = tag, []
        before = len(self.words)
        super().handle_starttag(tag, attributes)
        if self.counts():
            self.own += self.words[before:]
        if tag in ("li", "dt", "dd"):
            self.item = tag, []
        elif tag == "a":
            self.keep("link", self.links[-1])           # its text is still to come
            if PHOTO.search(a.get("href", "")):         # the large version of a small picture. That stands beside the title, not always below it
                self.keep("photo", (a["href"], a.get("title", "")), math.inf)
        elif tag == "img" and (address := largest(a)):
            self.keep("photo", (address, a.get("alt") or a.get("title") or ""))

    def handle_data(self, data):
        if self.script is not None:
            self.script += data
        if self.head:
            self.head[1].append(data)
        before = len(self.words)
        super().handle_data(data)
        if self.counts():
            self.own += self.words[before:]
            if self.item:
                self.item[1].append(data)

    def handle_endtag(self, tag):
        if tag == "script" and self.script is not None:
            try:
                self.about.append(json.loads(self.script, strict=False))
            except ValueError:
                pass                # a mistake in the shop's page; the rest of it may be fine
            self.script = None
        if self.head and tag == self.head[0]:
            text, level = " ".join("".join(self.head[1]).split()), int(tag[1]) if tag[0] == "h" else 0
            self.heads.append((tag, text, len(self.own), self.counts()))
            if level and not self.is_amazon and (not self.others or level <= self.others):
                self.others = level if OTHERS_BELOW.search(text) else 0
            self.head = None
        if self.item and tag == self.item[0]:
            text, self.item = " ".join("".join(self.item[1]).split()), None
            if tag == "li":
                self.keep("li", text)
            elif tag == "dd" and self.term:
                self.keep("table", [[self.term, text]])
            self.term = text if tag == "dt" else None
        before = len(self.tables)
        super().handle_endtag(tag)
        for table in self.tables[before:]:
            self.keep("table", table)
        for i, box in enumerate(self.boxes):
            box[1] -= box[0] == tag
            if not box[1]:
                del self.boxes[i:]
                break

    def specs(self):
        """-> {name: value} from its tables and from what it says for search engines. A name that is there with two values keeps both, in a list"""
        rows = [(str(p["name"]), str(p["value"])) for p in inside(self.product.get("additionalProperty", [])) if p.get("name") and p.get("value")]
        for name in ("brand", "mpn", "width", "height", "depth", "weight"):
            v = next(iter(v), None) if isinstance(v := self.product.get(name), list) else v
            v = v.get("name") or "%s %s" % (v.get("value") or "", {"MMT": "mm", "CMT": "cm", "INH": "inch"}.get(v.get("unitCode"), "")) if isinstance(v, dict) else v
            rows += [(name, str(v))] if v else []
        for table in self.those("table"):
            table = [cells for cells in ([" ".join(re.sub("[\u200c\u200e\u200f]", "", c).split()) for c in row if c.strip()] for row in table) if cells]
            wide = all(len(cells) in (4, 6) and not re.search(r"\d", "".join(cells[::2])) for cells in table)          # name, value, name, value
            rows += [(cells[i].rstrip(" :："), cells[i + 1]) for cells in table if wide or len(cells) == 2 for i in range(0, len(cells), 2)]
        found = {}
        for name, value in rows:
            if len(name) <= 60 and re.search(r"[^\W\d_]{2}", name) and ":" not in name and value.strip() and not BORING.fullmatch(name):
                there = found.setdefault(name, [])
                there += [value.strip()[:200]] if value.strip()[:200] not in there else []
        return {name: values if values[1:] else values[0] for name, values in itertools.islice(found.items(), 40)}

    def says(self):
        """-> its description and its bullet points"""
        about = html.unescape(str(self.product.get("description") or self.meta.get("og:description") or ""))
        return list(dict.fromkeys(" ".join(re.sub(r"<[^>]*>", " ", t[:2000]).split())[:400] for t in [about, *self.those("li")] if len(t) > 24 and t[0] != "#"))[:10]

    def documents(self):
        """-> [{what, url, text}] that it links to, the most useful first. What has no size in it, such as a certificate, is left out"""
        found = {}
        for href, text in self.those("link"):
            url, text = joined(self.url, href), " ".join(text.split())[:120]
            near = urllib.parse.urlsplit(self.url).netloc in url            # on the same site a page is only worth a look if the link says so
            order = next((i for i, (what, says) in enumerate(DOCUMENTS) if says.search(text if what == "page" and near else url + " " + text)), None)
            if order is not None and not href.startswith("#") and documents.LINKS.fullmatch(url) and not OFFICIAL.search(url + " " + text) and (text or DOCUMENTS[order][0] != "page"):
                found.setdefault(url, (order, {"what": DOCUMENTS[order][0], "url": url, "text": text}))
        return [d for _, d in sorted(found.values(), key=lambda d: d[0])][:12]

    def datasheet(self):
        return next((d["url"] for d in self.documents() if d["what"] == "datasheet"), None)

    def scripted(self):
        """The gallery as a script of the page has it -> (the largest version of a picture, what stands below it)"""
        text = self.raw
        if self.is_amazon:                      # only the one of this variant, which comes first
            text = text[text.find("'colorImages'"):]
            text = text[:text.find("'colorToAsin'")]
        for piece in re.split(r"\}\s*,\s*\{", text if self.is_amazon else html.unescape(text)):
            url = re.search(r'"(?:hiRes|url_full|full)"\s*:\s*"([^"]+)"', piece) or self.is_amazon and re.search(r'"large"\s*:\s*"([^"]+)"', piece)
            below = re.search(r'"(?:caption|altText)"\s*:\s*"((?:[^"\\]|\\.)*)"', piece)
            with contextlib.suppress(ValueError):
                if url and PHOTO.search(url[1]):
                    yield json.loads('"%s"' % url[1]), json.loads('"%s"' % below[1]) if below else ""

    def gallery(self):
        """-> [{url, shows}] of its pictures, each as large as there is. First those that are named like a drawing, because the sizes may stand in it"""
        main, found = [*pictures_in(self.product.get("image")), self.meta.get("og:image", "")], {}
        for address, shows in [*self.scripted(), *((i, "") for i in main), *self.those("photo")]:
            url, shows = joined(self.url, address).replace("http://", "https://", 1), " ".join(re.sub(r"<[^>]*>", " ", shows[:500]).split())[:120]
            file = re.sub(r"[-_.]\d{2,4}x\d{2,4}(?=\.\w+$)|\.\d{3,4}(?=\.\w+$)", "", url.partition("?")[0].rpartition("/")[2].lower())         # the same picture in another size
            if address and url.startswith("https://") and (address in main or PHOTO.search(file)) and not NO_PHOTO.search(file + " " + shows):
                there = found.setdefault(file, {"url": url})
                if shows and shows not in self.title and "shows" not in there:
                    there["shows"] = shows
        return sorted(found.values(), key=lambda i: not DRAWN.search(i["url"].rpartition("/")[2] + " " + i.get("shows", "")))[:12]

    def variants(self):
        """-> {its number at Amazon, or its name: what is different about it} of a product that comes in several"""
        listed = re.search(r'"dimensionValuesDisplayData"\s*:\s*(?=\{)', self.raw) if self.is_amazon else None
        with contextlib.suppress(ValueError, TypeError):
            return {number: ", ".join(what) for number, what in json.JSONDecoder().raw_decode(self.raw, listed.end())[0].items()} if listed else \
                {str(v["name"]): str(v.get("sku") or "") for v in inside(self.product.get("hasVariant", [])) if v.get("name")}
        return {}


def largest(a):
    """The address of the largest version of a picture that its element names, or None if it is only a small one"""
    if any(re.fullmatch(r"\d\d?(?:px)?", a.get(side, "")) for side in ("width", "height")):
        return None
    for name in ("data-zoom-image", "data-large_image", "data-zoom", "data-full", "data-original", "data-srcset", "srcset", "data-src", "src"):
        versions = [v.split() for v in re.split(r",\s+", a.get(name, "")) if v.strip()]         # address 970w, address 480w
        address = max(versions, key=lambda v: int((re.match(r"\d+", v[-1]) or "0")[0]) if v[1:] else 0, default=[""])[0]
        if PHOTO.search(address):
            return address
    return None


def inside(data):
    """All objects in some JSON"""
    if isinstance(data, list):
        for x in data:
            yield from inside(x)
    elif isinstance(data, dict):
        yield data
        yield from inside(data.get("@graph", []))


def pictures_in(image):
    """The image field of a product page is an address, an object with one, or a list of these."""
    for i in image if isinstance(image, list) else [image]:
        i = i.get("contentUrl") or i.get("url") if isinstance(i, dict) else i
        if isinstance(i, str) and i:
            yield i


def at_amazon(url):
    """The plain address of a product there, without what a copied one says about who has looked for what. None: it isn't one"""
    u = parts_of(url)
    number = AMAZON.fullmatch(u.hostname) and re.search(r"/(?:dp|gp/product|gp/aw/d|ASIN)/([A-Z0-9]{10})(?![A-Z0-9])", u.path, re.I)
    return "https://%s/dp/%s" % (u.hostname, number[1].upper()) if number else None


class NoPage(Refused):
    """At this address is a file, such as a PDF or a source file"""

    def __init__(self, data, url):
        super().__init__("not_a_page", "%s is a file and no page." % url[:200])
        self.file = data, url


def direct(url):
    """The address to ask instead of the one that an agent gives: encrypted, and for GitHub's page of a file the file itself"""
    return re.sub(r"^(https://github\.com/[^/]+/[^/]+)/blob/", r"\1/raw/", re.sub(r"^http:", "https:", url, flags=re.I), flags=re.I)


def is_page(data, url):
    """Not so a source file or the answer of an API. A README can begin with a tag too, but it has no head"""
    text = documents.decoded(data[:1 << 18]).lstrip()
    return text[:1] == "<" and re.search(r"<(?:!doctype html|html|head|title|body|meta)\b", text, re.I) is not None and parts_of(url).hostname != "raw.githubusercontent.com"


def page_in(data, url):
    """-> the page, unless it only asks whether one is human"""
    page = ProductPage(documents.decoded(data), url)
    if not page.name and len(page.text) < 3000 and WALL.search("\n".join([page.title, page.text, page.raw if len(page.text) < 300 else ""])):
        raise Refused("blocked_by_site", "%s shows programs a page that asks whether they are human." % parts_of(url).hostname, 403)
    return page


def opened(url):
    """-> the page at this address. Refused if the site lets no programs in, or if there is nothing to read"""
    plain = at_amazon(url)
    for _, base, _, _ in SHOPS:                 # their pages turn programs away, but the search box on them says the same
        if parts_of(url).hostname == parts_of(base).hostname and "/products/" in url:
            with contextlib.suppress(ValueError, KeyError, TypeError):
                page = next((page for page in map(functools.partial(shop_page, base), suggested(base, handle(url).replace("-", " "))) if handle(page.url) == handle(url)), None)
                if page:
                    return page
    data, url = ask(plain + "?th=1&psc=1" if plain else url, *((DATASHEET, 60) if parts_of(url).path.lower().endswith(".pdf") else ()))            # th and psc: exactly this variant
    if picture(data):
        raise Refused("not_a_page", "%s is a picture. Give it in image_urls." % url[:200])
    if data.strip() and not is_page(data, url):
        raise NoPage(data, url)
    page = page_in(data, at_amazon(url) or url)
    if not page.name and len(page.text) < 100:
        raise Refused("nothing_found", "%s has nothing on it that can be read without a browser." % url[:200], 404)
    return page


lately = {}                         # {(what read it, address): (when, what was there)}


def remembered(url, read):
    """-> read(url), or what that has said within the last quarter of an hour. Agents name the product with each picture of it that they open, and a place that is asked too often lets nobody in
    any more"""
    when, said = lately.get((read, url), (0, None))
    if said is None or time.monotonic() - when > 900:
        said = read(url)
        lately[read, url] = time.monotonic(), said
        for old in list(lately)[:-32]:
            lately.pop(old, None)
    return said


def own_page(url):
    """The product page of exactly this part -> what it says"""
    if own := remembered(at_amazon(url) or url, on_page)[2]:
        return dict(own)                # look_up adds to it
    raise Refused("not_found", "%s doesn't look like a product page." % url[:200], 404)


def about(url):
    """What is there, for an agent -> (the product, its sizes) of a page, or (None, (data, address)) of a file"""
    try:
        return remembered(at_amazon(url) or url, on_page)[:2]
    except NoPage as e:
        return None, e.file


def on_page(url):
    """-> (the product, its sizes, what it says about a part of the user)"""
    page = opened(url)
    specs, variants, number = page.specs(), page.variants(), page.url.rpartition("/")[2]
    rows = ["%s\t%s" % (name, v) for name, value in specs.items() for v in (value if isinstance(value, list) else [value])]
    product = {"title": page.title, "url": page.url, "kind": "seller_listing", "variant": variants.pop(number, None), "other_variants": dict(itertools.islice(variants.items(), 12)),
               "specs": specs, "says": page.says(), "documents": page.documents(), "images": page.gallery()}
    return {k: v for k, v in product.items() if v}, sizes([*rows, *page.own.split("\n")], "seller_listing", page.url)[:MOST_SIZES], told_by(page)


def files_of(address):
    """-> the paths of all files of a repository at GitHub"""
    try:
        return [f["path"] for f in json.loads(ask(address, DATASHEET)[0])["tree"] if f["type"] == "blob"]          # it has up to 7 MB
    except (ValueError, KeyError, TypeError):           # it answers in another way now
        raise Refused("nothing_found", "What GitHub says about the files of this project can't be read.")


def in_repository(where, wanted=""):
    """-> [{what, url}], up to 4 of a kind: the files of a repository, or of a folder in it, that say how the hardware is built. Those with the wanted words are first. Its page names only what is
    at the top. where: its address, as REPOSITORY matches it"""
    name, branch, folder = where[1], where[2] or "HEAD", urllib.parse.unquote(where[3] or "").strip("/")
    kinds, asked, found = [what for what, _, _ in HARDWARE], words(wanted), {}
    for path in remembered("https://api.github.com/repos/%s/git/trees/%s?recursive=1" % (name, branch), files_of):
        file, borrowed = path.rpartition("/")[2], BORROWED.search(path) is not None
        what = next((what for what, says, ending in HARDWARE if says.search(path) and ending.search(path)), None)
        if not what or not path.startswith(folder and folder + "/") or borrowed and (what != "pins" or "pin" not in file.lower()):
            continue
        said = words(path)
        if what != "file" or said & asked:
            found.setdefault(file, []).append((kinds.index(what), borrowed, -len(said & asked), len(said - asked), path))           # t-deck before t-deck-pro
    best = sorted((*min(alike), len(alike) - 1) for alike in found.values())            # each example has the same one, or each of the boards that a project is for its own
    return [{"what": kinds[kind], "url": "https://github.com/%s/blob/%s/%s" % (name, branch, urllib.parse.quote(path)), **({"text": "%d more with this name" % more} if more else {})}
            for kind, some in itertools.groupby(best, key=lambda f: f[0]) for *_, path, more in itertools.islice(some, 4)]


def told_by(page):
    """-> what the page of a product says about a part of the user, or None if it isn't one"""
    specs = {str(p["name"])[:60]: str(p["value"])[:200] for p in inside(page.product.get("additionalProperty", [])) if p.get("name") and p.get("value")}
    said = "\n".join([page.name, html.unescape(str(page.product.get("description") or "")), page.meta.get("og:description", ""), *("%s %s" % s for s in specs.items())])
    first, *others = [*pictures_in(page.product.get("image")), None]
    images = list(filter(None, (joined(page.url, i) for i in dict.fromkeys([first, page.meta.get("og:image"), *others[:2]]) if i))) or [i["url"] for i in page.gallery()[:3]]
    if not page.name or not images and not page.product:
        return None
    return {"title": page.title, "url": page.url, "images": images, "datasheet_url": page.datasheet(), "said": said,
            "voltage_v": facts.supply(said) or facts.supply(page.own), "specs": dict(list(specs.items())[:12])}


# Searching

def handle(url):
    """The last part of the address of a product: bme280-breakout"""
    return url.partition("?")[0].rstrip("/").rpartition("/")[2]


def essence(name):
    """The few words of a name that a search box needs"""
    return " ".join(models(name)[:2]) or " ".join(re.findall(r"[\w.,/-]+", facts.head(name))[:6])


def suggested(base, query):
    """The products that the search box of a shop suggests"""
    data, _ = ask(base + "/search/suggest.json?" + urllib.parse.urlencode({"q": query, "resources[type]": "product", "resources[limit]": 8, "resources[options][unavailable_products]": "last"}))
    return json.loads(data)["resources"]["results"]["products"]


def shop_page(base, p):
    """One of them, as if it were its page"""
    page = ProductPage(p.get("body") or "", joined(base, p["url"]).partition("?")[0])
    page.name = page.title = p["title"]
    page.meta["og:image"] = p.get("image") or ""
    return page


def same_volts(name, title):
    """Does the title say the volts of this part, and the same about them: that they are AC, or what comes out? 12V alone is DC, and a supply from 12VAC to 5V is none of 12 V. True if the part says none"""
    ends = lambda some: {volts for one in some for volts in (one if isinstance(one, tuple) else [one])}          # a range has two
    (gives, takes), (its, into) = ([ends(some) for some in volts_in(text)[:2]] for text in (name, title))
    return not (gives or takes) or gives | takes <= its | into and bool(gives & its or gives == its)


def other_volts(name, title):
    """Does this title say that something else comes out than the volts of this part? A module of 3.3 V isn't one of 5 V, also if it takes 5 V, but one from 1.25 to 32 V is. False if one of both says nothing"""
    mine, its = ([one if isinstance(one, tuple) else (one, one) for one in volts_in(text)[0] if not isinstance(one, str)] for text in (name, title))
    return bool(mine and its) and not any((low <= most or near(low, most)) and (least <= high or near(least, high)) for low, high in mine for least, most in its)


def in_shops(name, drawn):
    """The product that fits best -> what the shop says, or None. If Hardwire has a picture of its own, only the same product is better than that."""
    isBoard = kind_of(name)[0] == "board"
    if not isBoard:            # amounts and sizes are written differently everywhere. Only for a board they can be its name: Pico 2 W. But the volts have to be the same, because who follows the link buys that
        name = NO_VOLTS.sub(" ", without_extras(facts.head(name))).strip(" ,") or name
    known, best, late, query = models(name), (0, None), None, essence(name)
    for shop, base, only, more in SHOPS:
        if only and not re.search(only, name, re.I):
            continue
        try:
            found = suggested(base, query + more)
        except Later as e:
            late = e
            continue
        except (Refused, ValueError, KeyError, TypeError):      # it turns programs away, or answers in another way now. The others may still have it
            continue
        for p in found:
            # What a thing is stands first, and what comes with it doesn't matter. A number can stand anywhere: Round display with GC9A01
            title = p["title"] if isBoard or known or drawn else without_extras(p["title"].split("|")[0])
            # A number can stand for several volts, as AMS1117 does, but it is enough where the title says none
            score = fit(name, title) if isBoard or (not other_volts(name, title) if known else same_volts(name, title)) else 0
            if score > best[0] and (score >= 1 or not drawn):
                best = score, (shop, base, p)
        if best[0] > 1.6 or not known and best[0] == 1:     # it can't get much better, so leave the other shops in peace
            break
    if best[1] is None:
        if late:
            raise late
        return None
    shop, base, p = best[1]
    page = shop_page(base, p)
    return {"title": "%s, %s" % (p["title"][:180], shop), "url": page.url, "images": list(filter(None, [p.get("image")])), "datasheet_url": page.datasheet(), "said": p["title"] + "\n" + page.text}


def wiki(site, **query):
    data, _ = ask("https://%s/w/api.php?%s" % (site, urllib.parse.urlencode({"action": "query", "format": "json", "formatversion": 2, **query})))
    try:
        answer = json.loads(data)
    except ValueError:              # a page for people, such as the one of a hotel's network
        raise Later("%s doesn't answer as usual." % site)
    if "error" in answer:           # it comes with 200, also when only the search is busy
        raise Later("%s: %s" % (site, answer["error"].get("info")))
    return answer.get("query", {}).get("pages", [])


# What is in the title of a page about electronics, or in its categories
ELECTRONIC = re.compile(r"transistor|diode|thyristor|rectifier|resistor|capacitor|semiconductor|integrated circuit|circuit board|breakout|electronics\b|electronic (?:component|circuit)|microcontroller|microprocessor|development board|arduino|"
                        r"sensor|transceiver|amplifier|opto-?isolator|stepper|servo\b|\bm[o\u00f3]dul[eo]\b|\blcd\b|\((?:ttl|cmos)\)|(?:button|coin) cell|lithium", re.I)


def is_electronic(page):
    """Much else has the number of a part: L7812 is also a house in Baden-Baden, S8050 a survey mark and MQ-9 a drone"""
    return any(ELECTRONIC.search(p["title"]) for p in (page, *page.get("categories", ())))


def article(*titles, numbers=False):
    """The picture of the first of these articles in Wikipedia that has one. numbers: the titles are those of parts. Then it could be about anything, also about another part: LM337 leads to the LM317, which has other pins"""
    for page in wiki("en.wikipedia.org", redirects=1, titles="|".join(titles), prop="pageimages|info|categories", piprop="thumbnail|name", pithumbsize=500, inprop="url", clshow="!hidden", cllimit="max"):
        if page.get("thumbnail") and (not numbers or is_electronic(page) and any(fit(number, said) for number in titles for said in (page["title"], page["pageimage"].replace("_", " ")))):
            return {"title": page["title"] + ", Wikipedia", "url": page["fullurl"], "images": [page["thumbnail"]["source"]]}
    return None


def commons(model):
    """Pictures with this part number in their name, in Wikimedia Commons. But not if that is the device they have taken apart: in a Samsung SGH-D880 is no D880"""
    found = wiki("commons.wikimedia.org", generator="search", gsrnamespace=6, gsrsearch='intitle:"%s" filetype:bitmap' % model, gsrlimit=5, prop="imageinfo|categories", iiprop="url|mime", iiurlwidth=500, clshow="!hidden", cllimit="max")
    for page in sorted(found, key=lambda p: p["index"]):
        info = (page.get("imageinfo") or [{}])[0]
        if info.get("thumburl") and info["mime"] in ("image/jpeg", "image/png") and fit(model, page["title"]) and is_electronic(page) and not any("Disassembled" in c["title"] and fit(model, c["title"]) for c in page.get("categories", ())):
            yield {"title": page["title"].removeprefix("File:") + ", Wikimedia Commons", "url": info["descriptionurl"], "images": [info["thumburl"]]}


def in_wikipedia(name):
    """A photo that carries the number of the part, or none: on that of any voltage regulator is 7812, and people wire by what they see. Without a number, one of such a thing"""
    if known := [m.upper() for m in models(name)[:2]]:
        return article(*known, numbers=True) or next(commons(known[0]), None)
    kind = kind_of(name)[0] != "board" and next((title for said, title in PLAIN_THINGS if said.search(facts.head(name))), None)
    return article(kind) if kind else None


def look_up(name, url=None, drawn=False):
    """-> {title, url, images, ...}, or None if nothing fits. images are addresses, the best first; some may be gone. Raises Later.
    drawn: Hardwire has a picture of its own for such a part.

    voltage_v and specs come only from the part's own page. Boards with the same chip differ: there are BME280 boards for 3.3 V only
    and others for 5 V, and the wrong one breaks the part."""
    found = None
    if url:
        try:
            found = own_page(url.replace("http://", "https://", 1))
        except Refused:
            pass                    # many shops turn programs away; then the name has to do
    if found is None:
        found = in_shops(name, drawn) or (None if drawn else in_wikipedia(name))
    if found and found.get("said"):
        board = kind_of(name)[0] == "board"
        found["interfaces"], found["mcu_family"] = facts.buses(found["said"], board), facts.chip(found["said"]) if board else None
    return found


# For an agent: where a part may be described, and what a datasheet says

ASKED_FOR = re.compile(r"\b(?:(?:(?:mechanical|outline) )?(?:dimensions?|drawings?)|sizes?|measurements?|data ?sheets?|spec(?:ification)?s?(?: ?sheet)?|schematics?|manuals?|pdf|step|stp|stl|3d|cad|kicad|footprint|models?|pinout|"
                       r"(?:in )?mm)\b", re.I)
CONTENTS = re.compile(r"(?:\. ?){5}|^\W*\d+(?:[.-]\d+)*\.? \D.* \d{1,3}$")         # a line of the table of contents
MECHANICAL = re.compile(r"\bdimensions?\b|\boutline\b|\bmechanical\b|land pattern|\bfootprint\b|mounting holes?|\bunits?:? ?mm\b", re.I)
PINS = re.compile(r"\bpin ?(?:out|s? ?(?:descriptions?|definitions?|configurations?|assignments?|functions?))\b|\bterminal (?:functions|configuration)", re.I)


def datasheet(url):
    """-> (the PDF or another file, its address)"""
    data, url = ask(url, DATASHEET, 60)         # seconds; some have 20 MB
    if not is_page(data, url) and not picture(data):
        return data, url
    page_in(data[:PAGE], url)
    raise Refused("not_a_pdf", "%s is no PDF. If it is a page about the datasheet, give it as url: its documents come back with it." % url[:200])


def is_diagram(text):
    """A circuit diagram has names of parts, such as R1 and U3, but hardly any words. On 2026-12-31, at most 6 % of those in 7 diagrams were in lower case, and at least 18 % in 30 datasheets"""
    said = re.findall(r"[^\W\d_]+", text)
    return len(re.findall(r"(?<![A-Za-z0-9])[RCLUQDJ]\d{1,3}(?![A-Za-z0-9])", text)) >= 20 and 10 * sum(re.fullmatch(r"[a-z]{4,}", w) is not None for w in said) < len(said)


def only_part(query):
    """The part in a query, without what the agent wants to know about it: XIAO ESP32-S3 dimensions mm, datasheet for the XIAO ESP32-S3"""
    return re.sub(r"^(?:(?:for|of) )?(?:(?:the|an?) )?", "", " ".join(ASKED_FOR.sub(" ", query).split()), flags=re.I) or query


def candidates(query):
    """Pages that may be about this part. All places are asked at the same time -> ([{title, url, from, match, missing}], what the others said). The best is first. match says how
    sure it is, and missing has the words of the query that its title lacks: often that is the variant"""
    name = only_part(query)
    ours, known, short = words(facts.head(name)), models(name), essence(kind_of(name)[0] != "board" and AMOUNT.sub(" ", name).strip(" ,") or name)

    def shop(name, base, more):
        for page in map(functools.partial(shop_page, base), suggested(base, short + more)):
            some = [{k: f[k] for k in ("name", "value", "mm", "said") if k in f} for f in sizes(page.own.split("\n"), "", "")[:3]]
            yield {"title": page.title, "url": page.url, "from": name, "sizes": some, "documents": page.documents()[:3], "images": [i for i in [page.meta["og:image"]] if i]}

    def wikipedia():
        found = wiki("en.wikipedia.org", generator="search", gsrsearch=name, gsrlimit=3, prop="info", inprop="url")
        return [{"title": p["title"], "url": p["fullurl"], "from": "Wikipedia"} for p in sorted(found, key=lambda p: p["index"])]

    def github():
        is_board = kind_of(name)[0] == "board"          # its maker has its pins and drawings there. Of a part, others have drawn a model
        what, most = ((known or [short])[0], 30) if is_board else (short + " kicad", 6)
        data, _ = ask("https://api.github.com/search/repositories?" + urllib.parse.urlencode({"q": what, "per_page": most}))
        return [{"title": r["full_name"], "url": r["html_url"], "from": "GitHub" if is_board else "GitHub, a KiCad project", "says": (r["description"] or "")[:200]} for r in json.loads(data)["items"]]
    places = {shop_name: functools.partial(shop, shop_name, base, more) for shop_name, base, only, more in SHOPS if not only or re.search(only, name, re.I)}
    places |= {"Wikipedia": wikipedia, "GitHub": github, **({"Wikimedia Commons": lambda: ({**c, "from": "Wikimedia Commons"} for c in commons(known[0]))} if known else {})}
    found, silent = [], []
    with concurrent.futures.ThreadPoolExecutor(len(places)) as pool:
        for place, answer in [(place, pool.submit(lambda do=do: list(do()))) for place, do in places.items()]:
            try:
                found += answer.result()
            except (Later, Refused) as e:
                silent.append("%s: %s" % (place, e))
            except (ValueError, KeyError, TypeError):           # it answers in another way now
                silent.append("%s: its answer can't be read." % place)
    if len(silent) == len(places):
        raise Later("None of the places answered. " + silent[0])
    rated = []
    for c in found:
        score, theirs = fit(name, c["title"]), words(c["title"] + " " + c.get("says", ""))
        missing = sorted(w for w in ours - theirs if not (w.isalpha() and w[4:] and any(t.startswith(w) for t in theirs)))         # Waveshare is waveshareteam there
        if len({facts.chip(name), facts.chip(c["title"])} - {None}) < 2 and (score or 2 * len(missing) <= len(ours)):       # else it is another part
            how = 0 if known and score else 1 if score or not missing else 2
            rated.append(((how, len(missing), not (c.get("sizes") or c.get("documents")), -score), {**{k: v for k, v in c.items() if v}, "match": ("part number", "words", "unsure")[how], **({"missing": missing} if missing else {})}))
    return [c for _, c in sorted(rated, key=lambda r: r[0])][:10], silent


def passages(text, wanted=""):
    """-> [{from, text}]: the places in a datasheet where these words are, or else those about its size and its pins. from: where in the text that is, to read on there"""
    lines, starts = text.splitlines(keepends=True), [0]
    for line in lines:
        starts.append(starts[-1] + len(line))
    real = [i for i, line in enumerate(lines) if line.strip() and not CONTENTS.search(" ".join(line.split()))]
    if wanted:
        terms = [re.compile(r"(?<![^\W_])" + re.escape(w[:-1] if len(w) > 3 and w[-1] == "s" else w), re.I) for w in re.findall(r"[^\W_]+", wanted)]
        points = {i: sum(t.search("".join(lines[i:i + 3])) is not None for t in terms) for i in real if any(t.search(lines[i]) for t in terms)}
        best = max(points.values(), default=0)
        groups = [([(max(0, i - 2), i + 9) for i in points if points[i] == best], 6)]
    else:           # around the heading of a drawing are bare numbers, and below that of a table are columns. A sentence that only mentions it has neither
        drawn = [bool(re.search(r"\d ?mm\b|\d ?±|Ø ?\d", line) or re.fullmatch(r"[\d.,x×()°R/\s-]+", line) and re.search(r"\d", line)) for line in lines]
        columns = [len(re.findall(r"\S {2,}(?=\S)", line)) > 1 for line in lines]
        groups = []
        for heading, full, few, most in ((MECHANICAL, drawn, 2, 3), (PINS, columns, 5, 2)):
            some = [(sum(full[max(0, i + a):i + b]), i + a + 1, i + b) for i in real if heading.search(lines[i]) for a, b in ((-2, 17), (-17, 2))]        # a caption can stand below its drawing
            groups.append(([(max(0, a), b) for n, a, b in sorted(some, key=lambda s: -s[0]) if n >= few], most))
    chosen = []
    for ranges, most in groups:
        mine = []
        for a, b in ranges:
            if len(mine) < most and all(b <= start or end <= a for start, end in chosen + mine):
                mine.append((a, b))
        chosen += mine
    return [{"from": starts[a], "text": documents.piece("\n".join(re.sub(r" {3,}", "   ", line.strip()) for line in lines[a:b] if line.strip()), 0, 1200)[0]} for a, b in sorted(chosen)]
