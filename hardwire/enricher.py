"""Looks up a part on the web: a picture, a datasheet, its buses.

By itself it asks only the shops below, Wikipedia and Wikimedia Commons, and tells them only the name of the part. The product page
of a part is opened too, if the user, an invoice or an agent gave its address. The user can turn all of this off; then only a picture
is fetched whose own address somebody gives.

Everything goes over HTTPS to public addresses. Nothing here can reach this computer, the home network or a cloud's own services,
wherever a page redirects to.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import html
import http.client
import ipaddress
import json
import re
import socket
import ssl
import threading
import time
import urllib.parse

from . import __version__, documents, facts
from .contract import Refused
from .media import picture

AGENT = "Hardwire/%s (+https://github.com/Keven-Crick/hardwire)" % __version__
PAUSE = 1.0                         # seconds between two requests to the same place
PAGE, PICTURE = 2 << 20, 4 << 20    # bytes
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
    (r"battery (?:holder|case|box)", "Battery holder"), (r"18650", "18650 battery"), (r"9 ?v.*batter", "Nine-volt battery"), (r"aa\b.*batter", "AA battery"), (r"(?:coin|button) cell|cr\d{4}", "Button cell"),
    (r"soldering iron", "Soldering iron"), (r"solder\b(?! (?:paste|wick|mask|sucker|ball))", "Solder"), (r"(?:micro ?)?sd card", "SD card"), (r"electret", "Electret microphone"),
))


class Later(Exception):
    """It could work another time: there is no connection, or the shop asks for a pause."""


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


def fetch(url, limit, seconds=15):
    """-> (the bytes, the address they came from)"""
    end = time.monotonic() + 2 * seconds
    for _ in range(5):
        u = parts_of(url)
        c = Connection(u.hostname, addresses(u.hostname), seconds)
        try:
            keep = "/%:@!$&'()*+,;=~-._?"
            c.request("GET", urllib.parse.quote(u.path or "/", keep) + ("?" + urllib.parse.quote(u.query, keep) if u.query else ""),
                      headers={"User-Agent": AGENT, "Accept-Encoding": "identity"})
            r = c.getresponse()
            if r.status in (301, 302, 303, 307, 308) and r.headers["Location"]:
                url = joined(url, r.headers["Location"]) or r.headers["Location"]
                continue
            if r.status == 429 or r.status >= 500:
                raise Later("%s asks to come back later (%d)." % (u.hostname, r.status))
            if r.status != 200:
                raise Refused("not_found", "%s answered %d %s." % (u.hostname, r.status, r.reason), 404)
            data = bytearray()
            while piece := r.read1(65536):
                data += piece
                if len(data) > limit:
                    raise Refused("too_large", "%s is larger than %d MB." % (url[:200], limit >> 20), 413)
                if time.monotonic() > end:
                    raise Later("%s is too slow." % u.hostname)
            return bytes(data), url
        except (OSError, http.client.HTTPException) as e:
            raise Later("%s didn't answer (%s)." % (u.hostname, e or type(e).__name__))
        finally:
            c.close()
    raise Refused("not_found", "%s redirects in circles." % url[:200], 404)


turns, turn = {}, threading.Lock()


def ask(url, limit=PAGE):
    """A request of a look-up: fetch, but one after the other for each place, with a pause between. Whatever tells somebody the name of a
    part goes through here, so this is where the user's switch works, also in the middle of a look-up."""
    host = parts_of(url).hostname
    with turn:
        now = time.monotonic()
        at = turns[host] = max(now, turns.get(host, 0) + PAUSE)
    time.sleep(at - now)
    if not allowed():
        raise TurnedOff
    return fetch(url, limit)


def picture_from(url, media):
    """-> the id of the picture in media"""
    if parts_of(url).hostname == "cdn.shopify.com":
        url += ("&" if "?" in url else "?") + "width=600"
    data, _ = fetch(url, PICTURE)
    if picture(data) is None:
        raise Refused("invalid_arguments", "%s is not a PNG, JPEG, GIF or WebP picture." % url[:200])
    return media.add(data)["id"]


# Is it the same thing? A wrong picture is worse than none.

SAYS_LITTLE = {"and", "to", "with", "board", "breakout", "module", "dev", "development", "compatible", "style", "original", "pack", "data", "solderless", "r3", "adafruit", "seeed", "sparkfun", "studio"}
AMOUNT = re.compile(r"(?<![\w-])\d+(?:[.,]\d+)?[ -]?(?:[km]?(?:v|w|a|ah|m|ohms?|ω)|cm|pcs|pieces?|pins?)(?!\w)", re.I)


def words(text):
    text = re.sub(r"\brev\.? ?(\d)", r"r\1", re.sub(r"(\d)\s+(?=(?:v|a|w|k|mm|cm|mah|ma)\b)", r"\1", text.lower()))
    text = re.sub(r"\besp32[ -]?(?=[schp]\d)", "esp32", text)       # ESP32-C3 and ESP32C3
    return {w if len(w) < 4 or w.endswith("ss") else w.rstrip("s") for w in re.findall(r"\d+[.,]\d+\w*|[^\W_]+", text)} - SAYS_LITTLE


VALUE = re.compile(r"\d+(?:[.,]\d+)?-?(?:[kmgµμunp]?(?:v|w|a|ah|f|h|m|hz|b|ohm|ω)?|x\d+\w*|pcs|piece|pin|point|way|p|inch|bit|ch|channel)|(?:v|rev)\d+(?:[.,]\d+)*|i2[cs]|rs-?(?:485|232)|usb-?\d.*|mp3|rj45|m5stack")
MCU = re.compile(r"(?:ws28|sk68)\d\d[a-z0-9]*|ch34\d[a-z]?|cp210\d|(?:esp32|esp8266|rp2\d{3}|nrf5\d+|stm32|gd32|ch32|atmega|attiny|samd)[a-z0-9]*(?:-[schp]\d+)?")


def models(name):
    """What identifies a product: BME280, HC-SR04. Not a value such as 100nF, and not a chip that sits on many products, such as a microcontroller, a CH340 or a WS2812B."""
    name = re.sub(r"-(?=n\d{1,2}(?:r\d{1,2})?v?\b)", " ", facts.head(name).lower())      # ESP32-S3-DevKitC-1-N16R8: the end is the size of its memory
    return [w for w in re.findall(r"[a-z0-9]+(?:[-./][a-z0-9]+)*", name)
            if len(w) > 3 and re.search(r"[a-z]", w) and re.search(r"\d", w) and not VALUE.fullmatch(w) and not MCU.fullmatch(w)]


def fit(name, title):
    """How likely this product is that part. 0: it isn't."""
    ours, theirs = facts.head(name), facts.head(title)
    kinds, chips = {facts.category(name), facts.category(title)} - {"other"}, {facts.chip(name), facts.chip(title)} - {None}
    if len(kinds) > 1 or len(chips) > 1:
        return 0
    mine, its, known = words(ours), words(theirs), models(name)
    share = len(mine & its) / max(1, len(mine | its))
    if known:
        hits = [m for m in known if re.search(r"(?<![a-z0-9])%s(?!\d)" % "[-_ ./]?".join(re.sub(r"[-./]", "", m)), theirs.lower())]
        return 1 + share if 2 * sum(map(len, hits)) >= sum(map(len, known)) else 0
    return share if mine <= its and share >= 0.5 else 0


# What pages say

class ProductPage(documents.Page):
    """A web page, with what it says about itself for search engines"""

    def __init__(self, text):
        self.about, self.meta, self.script = [], {}, None
        super().__init__(text)

    def handle_starttag(self, tag, attributes):
        a = dict(attributes)
        if tag == "meta":
            self.meta.setdefault(a.get("property") or a.get("name"), a.get("content") or "")
        if tag == "script" and "ld+json" in (a.get("type") or ""):
            self.script = ""
        super().handle_starttag(tag, attributes)

    def handle_data(self, data):
        if self.script is not None:
            self.script += data
        super().handle_data(data)

    def handle_endtag(self, tag):
        if tag == "script" and self.script is not None:
            try:
                self.about.append(json.loads(self.script, strict=False))
            except ValueError:
                pass                # a mistake in the shop's page; the rest of it may be fine
            self.script = None
        super().handle_endtag(tag)

    def datasheet(self, base):
        for href, text in self.links:
            if re.search(r"data[ _-]?sheet|datenblatt", href + " " + text, re.I) and not href.startswith("#"):
                url = joined(base, href)
                if documents.LINKS.fullmatch(url):
                    return url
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


def own_page(url):
    """The product page of exactly this part -> what it says"""
    data, url = ask(url)
    page = ProductPage(documents.decoded(data))
    product = next((x for x in inside(page.about) if x.get("@type") in ("Product", ["Product"], "ProductGroup")), {})
    title = html.unescape(str(product.get("name") or page.meta.get("og:title") or ""))
    specs = {str(p["name"])[:60]: str(p["value"])[:200] for p in inside(product.get("additionalProperty", [])) if p.get("name") and p.get("value")}
    said = "\n".join([title, html.unescape(str(product.get("description") or "")), page.meta.get("og:description", ""), *("%s %s" % s for s in specs.items())])
    first, *others = [*pictures_in(product.get("image")), None]
    images = list(filter(None, (joined(url, i) for i in dict.fromkeys([first, page.meta.get("og:image"), *others[:2]]) if i)))
    if not title or not images and not product:
        raise Refused("not_found", "%s doesn't look like a product page." % url, 404)
    # the whole page also has menus and other products, so only a plain "supply voltage: 5 V" above those counts
    whole = re.split(r"\n\s*(?:related|you may also|customers (?:also|who)|similar|recommended|frequently bought)\b", page.text, maxsplit=1, flags=re.I)[0]
    return {"title": title.strip()[:200], "url": url, "images": images, "datasheet_url": page.datasheet(url), "said": said,
            "voltage_v": facts.supply(said) or facts.supply(whole), "specs": dict(list(specs.items())[:12])}


def in_shops(name, drawn):
    """The product that fits best -> what the shop says, or None. If Hardwire has a picture of its own, only the same product is better than that."""
    if facts.category(name) != "board":     # amounts and sizes are written differently everywhere. Only for a board they can be its name: Pico 2 W
        name = AMOUNT.sub(" ", facts.head(name)).strip(" ,") or name
    known, best, late = models(name), (0, None), None
    query = " ".join(known[:2]) or " ".join(re.findall(r"[\w.,/-]+", facts.head(name))[:6])
    for shop, base, only, more in SHOPS:
        if only and not re.search(only, name, re.I):
            continue
        try:
            data, _ = ask(base + "/search/suggest.json?" + urllib.parse.urlencode({"q": query + more, "resources[type]": "product", "resources[limit]": 8, "resources[options][unavailable_products]": "last"}))
            found = json.loads(data)["resources"]["results"]["products"]
        except Later as e:
            late = e
            continue
        except (Refused, ValueError, KeyError, TypeError):      # it turns programs away, or answers in another way now. The others may still have it
            continue
        for p in found:
            score = fit(name, p["title"])
            if score > best[0] and (score >= 1 or not drawn):
                best = score, (shop, base, p)
        if best[0] > 1.6 or not known and best[0] == 1:     # it can't get much better, so leave the other shops in peace
            break
    if best[1] is None:
        if late:
            raise late
        return None
    shop, base, p = best[1]
    page = ProductPage(p.get("body") or "")
    return {"title": "%s, %s" % (p["title"][:180], shop), "url": joined(base, p["url"]).partition("?")[0], "images": list(filter(None, [p.get("image")])), "datasheet_url": page.datasheet(base), "said": p["title"] + "\n" + page.text}


def wiki(site, **query):
    data, _ = ask("https://%s/w/api.php?%s" % (site, urllib.parse.urlencode({"action": "query", "format": "json", "formatversion": 2, **query})))
    try:
        answer = json.loads(data)
    except ValueError:              # a page for people, such as the one of a hotel's network
        raise Later("%s doesn't answer as usual." % site)
    if "error" in answer:           # it comes with 200, also when only the search is busy
        raise Later("%s: %s" % (site, answer["error"].get("info")))
    return answer.get("query", {}).get("pages", [])


def article(*titles):
    """The picture of the first of these articles in Wikipedia that has one"""
    for page in wiki("en.wikipedia.org", redirects=1, titles="|".join(titles), prop="pageimages|info", piprop="thumbnail", pithumbsize=500, inprop="url"):
        if page.get("thumbnail"):
            return {"title": page["title"] + ", Wikipedia", "url": page["fullurl"], "images": [page["thumbnail"]["source"]]}
    return None


def commons(model):
    """A picture with this part number in its name, in Wikimedia Commons"""
    found = wiki("commons.wikimedia.org", generator="search", gsrnamespace=6, gsrsearch='intitle:"%s" filetype:bitmap' % model, gsrlimit=5, prop="imageinfo", iiprop="url|mime", iiurlwidth=500)
    for page in sorted(found, key=lambda p: p["index"]):
        info = (page.get("imageinfo") or [{}])[0]
        if info.get("thumburl") and info["mime"] in ("image/jpeg", "image/png") and fit(model, page["title"]):
            return {"title": page["title"].removeprefix("File:") + ", Wikimedia Commons", "url": info["descriptionurl"], "images": [info["thumburl"]]}
    return None


def in_wikipedia(name, drawn):
    known, late = [m.upper() for m in models(name)[:2]], None
    try:
        found = known and (article(*known) or commons(known[0]))
    except Later as e:
        found, late = None, e
    if not found and not drawn and facts.category(name) != "board":
        kind = next((title for said, title in PLAIN_THINGS if said.search(facts.head(name))), None)
        found = kind and article(kind)
    if late and not found:
        raise late
    return found or None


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
        found = in_shops(name, drawn) or in_wikipedia(name, drawn)
    if found and found.get("said"):
        board = facts.category(name) == "board"
        found["interfaces"], found["mcu_family"] = facts.buses(found["said"], board), facts.chip(found["said"]) if board else None
    return found
