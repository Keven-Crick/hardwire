"""Takes passwords, keys and the names of networks out of a program, before somebody shares it. See guide.py.

For each string it asks what gets it: a variable, a #define, a function, or a name right in front of it. What only sounds like a secret has to stay, or the program doesn't work for anybody else: getenv("WIFI_PASSWORD") only
names it. No such rule finds everything, so the page shows the text before it is saved. If you change a rule, try it on the programs of others: their authors have left a placeholder wherever a secret goes.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import re

GONE = "***"

# ---- Names and values ----------------------------------------------------------------------

PRIVATE = re.compile(r"passw|pass_?(?:ph|code|key)|pwd|psk|ssid|secret|credential|creds|token|authenticat|authoriz|pin_?code|sign_?(?:in|up)(?![a-z])|log_?in(?![a-z])|user_?name|(?:mqtt|aio|ota|http|ftp)[_ -]?user"
                     r"|wi_?fi[_ -]?name|kennwort|wachtwoord|contrase|senha|mot_?de_?passe|(?:api|aio|app|nwk|auth|access|private|wi_?fi|wlan|wpa|wep|network|device|session|master|shared|client|aes|hmac|crypt(?:ion)?)[_ -]?s?[_ -]?key", re.I)          # how people call what only they should know
ALONE = {"pass", "pw", "auth", "pmk", "lmk"}          # these only as a word of their own: wifiPass, but not bypass
OTHER = {"path", "file", "filename", "url", "uri", "topic", "label", "field", "length", "len", "size", "type", "mode", "method", "state", "status", "error", "endpoint", "host", "server", "prefix", "header", "title", "text", "message", "page", "html", "form",
         "param", "body", "request", "response", "format", "template", "characteristic", "uuid", "pin", "pins"}
WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+")
ASKS = {"your", "enter", "insert", "replace", "change", "here", "example", "placeholder"}
NAMES = {"wifi", "wi", "fi", "wlan", "network", "net", "router", "ssid", "name", "password", "passwd", "pass", "pwd", "pw", "psk", "key", "token", "api", "auth", "user", "username", "id", "secret", "login", "mqtt", "ap", "sta", "web", "ota", "blynk", "aio", "access",
         "refresh", "client", "with", "me", "none", "null"}
EMPTY = re.compile(r".?|(?:\\.|[\W_])*|x+|0+|%\w+|<[^<>]*>|\$?\{[^{}]*\}", re.I)
OPEN = re.compile(r"\w+://.*|(?:/[\w.-]+)+\.\w{1,5}|[?&][\w-]+=.*|.*</\w.*|(?:[\w-]+\.)*blynk[\w-]*\.[a-z]+|\s*(?:Bearer|Basic|Digest|Token)\s*|(?:[a-z]+:){2}[\w-]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)           # an address, a file, a page, or a service of Bluetooth is no secret, whatever it is for
VAULT = re.compile(r"(?!(?:set|get|read|load|save|check|send|parse|gen\w*)[_-])(?:\w+[_-])?(?:(?:secret|credential|password)s?|creds|api_?keys?)\.(?:h|hh|hpp|py)", re.I)          # arduino_secrets.h is there for nothing else, so all of it goes


def last(name):
    return "".join(WORD.findall(name)[-1:]).lower()


def private(name):
    """Does this name stand for something that only its owner should know? Its last word counts: passwordAP, but not ssidPath"""
    words = [word.lower() for word in WORD.findall(name)]
    while words[1:] and words[-1] in ("ap", "sta", "str", "string", "value", "hash"):
        words.pop()
    return bool(words) and words[-1] not in OTHER and bool(PRIVATE.search(name) or words[-1] in ALONE)


def blank(text):
    """Has nobody filled it in yet? That is "", "****", "%s", "YOUR_PASSWORD" and "wifi_pass". But "Get Your Own WiFi" is the name of somebody's network"""
    words = {word.lower() for word in WORD.findall(text)}
    return bool(EMPTY.fullmatch(text)) or bool(re.fullmatch(r"[A-Za-z_ .-]*\d?", text)) and words <= ASKS | NAMES and bool(words & ASKS or text.islower() or text.isupper())


def jumbled(text):
    """Small letters, capitals and digits change all the time in it, or it is a long hexadecimal number. So nobody has typed that by hand"""
    kinds = [(c.isdigit(), c.isupper()) for c in text if c.isalnum()]
    turns = sum(a != b for a, b in zip(kinds, kinds[1:]))
    return any(digit for digit, _ in kinds) and (turns > 0.4 * len(kinds) and len(text) < 1.2 * len(kinds) or bool(re.fullmatch(r"(?=.*[a-f])[0-9a-f]{32,64}", text, re.I))) and not OPEN.fullmatch(text)


# ---- What gets a string --------------------------------------------------------------------

WRAPPED = re.compile(r"(?:\b(?:String|F|FPSTR|PSTR|str|bytes)\s*\(|(?<=[=(,])\s*\(|(?<![\w\])])\(\s*(?:const\s+)?\w+\s*\**\s*\)|\{|(?<!\w)[bBfFrRuUL])\s*$")              # String("...") and (char*)"..." are no more than the string alone
GIVEN = re.compile(r"(?:#\s*define\s+(\w+)|([\w-]+)\s*(?:\(\)\s*|\[[^\]]*\]\s*)*(?:PROGMEM\s*)?([=!]=|\+?=|:|,))$")           # #define PASSWORD, password =, strcpy(password,
FORM = re.compile(r"Param\w*\s+(\w+)\s*\([^()]*$")              # WiFiManagerParameter pass("id", "label", "password")
JOINS = re.compile(r"(?=.*(?:wi_?fi|wlan|blynk))(?!.*(?:client|server|udp)).*(?:begin|connect|join|start|init|setup|addap|softap|preload)\w*|(?:.*\W)?(?:(?:radio|nic|sta|station|sta_if|esp)\W+connect\w*|do_connect)", re.I)           # WiFi.begin("name", "password")
LOOKS = re.compile(r"(?:get|has(?!h)|read|find|load|contains|arg|param|header|query|index|extract|parse)\w*", re.I)          # functions that get the name of something: getString("password")
TAKES = re.compile(r"(?:str[nlc]|mem|sn?printf|set|put|save|write|store|check|verify|equals|compare|copy|connect|begin|mqtt|client)\w*", re.I)           # and that get it beside its name: strcpy(password, "...")
STORES = re.compile(r"(?:put|set|add|save|write|store|insert|update|append)\w*", re.I)              # putString("password", "...")


def called(line):
    """The function whose brackets are still open at the end of this line, and the number of the value that comes next: WiFi.begin(ssid.c_str(), -> ("WiFi.begin", 1)"""
    calls = [("", 0)]
    for m in re.finditer(r"([\w.:>-]*)\s*\(|\)|,", line):
        if m[0] == ",":
            calls[-1] = calls[-1][0], calls[-1][1] + 1
        elif m[0] != ")":
            calls.append((m[1], 0))
        elif calls[1:]:
            calls.pop()
    return calls[-1]


def judged(said, line, after, before, isVault):
    """Is a string something that only its owner should know? line: its statement up to there. after: what follows it. before: what the string right in front of it is: "name", if it says what this one is, or "gone". isVault: is it in a file for such things
    -> (is it, the same for the next one)"""
    isListed = line.rstrip()[-1:] == "{"
    while cut := WRAPPED.search(line):
        line = line[:cut.start()]
    line = line.rstrip()
    (call, nth), end, form, given = called(line), line[-1:], FORM.search(line), GIVEN.search(line)
    does, name = re.split(r"\W+", call)[-1], "name" * bool(re.fullmatch(r"[A-Za-z][\w -]{1,39}", said) and private(said))
    if after[:1] == ":" and "?" not in line:                                          # {"password": "..."}
        return False, name
    if end == "[" and after[:1] == "]":                                               # doc["password"] = "..."
        return False, name * bool(re.match(r"\]\s*[=!]?=", after))
    if end == "(" and LOOKS.fullmatch(does):                                          # getString("password", "..."), arg("password") == "..."
        return False, name * bool(re.match(r"\)?\s*(?:,|[=!]=)", after))
    if form and nth < 2:
        return False, "name" * private(form[1])
    to, sign = (given[1] or given[2], given[3]) if given else ("", "")
    isCompared, same = sign in ("==", "!=") or sign == "," and "cmp" in does, re.search(r"(\w+)\W+(?:equals\w*|compareTo)$", call)
    isKey = last(to) == "key" and not isCompared and re.fullmatch(r"(?=.*\d)[\w+/=-]{12,}", said) or last(to) in ("pin", "code") and re.fullmatch(r"\d{4,8}", said)
    mine = isVault or isKey or private(to) and not (isCompared and to.lower() in ("token", "auth") or sign == "," and not TAKES.fullmatch(does)) or bool(same) and private(same[1])           # the next token of a command is no secret
    joins, asks = JOINS.fullmatch(call), private("_".join(WORD.findall(does)[-2:]))               # setAccessToken("..."), but not tokenCount("...")
    if name and not (mine or joins or asks) and (end == "(" and after[:1] == "," and STORES.fullmatch(does) or isListed and re.match(r",\s*([\"'])[^\"'\n]*\1\s*\}", after)):
        return False, name
    plain = lambda text: re.sub(r"\W|_", "", text).lower()
    isOwn = nth == 0 and re.search(r"(?:softap|autoconnect|portal)$", does, re.I)               # the name of the Wi-Fi that the board itself makes
    if blank(said) or OPEN.fullmatch(said) or name and plain(said) in plain(to) or after[:1] == "+" and re.fullmatch(r"[A-Za-z ]+[ _-]", said) or "%" in said and "printf" in does or isOwn:
        return False, ""
    login = re.fullmatch(r"(?:\w*auto|re|mqtt_?)?connect(?:_?mqtt)?|\w*portal", does, re.I) and nth in (1, 2) and not re.match(r",\s*\d", after)           # connect(id, "name", "password"), but not connect(id, "status/lamp", 1, ...)
    goes = bool(mine or joins or asks or before == "name" or (login or before) and "/" not in said)
    return goes, "gone" * goes


# ---- What stands in the middle of a string or a remark -------------------------------------

PAIR = re.compile(r"(?<![\w-])((?:[a-z]{1,20} )?[\w-]{0,30}(?:pass|pwd?|psk|ssid|secret|token|key|auth|app_?id|user_?name)[\w-]{0,20})(=\\?[\"']?|\\?[\"']\s*:\s*\\?[\"']|\s*[:=]\s*|\s+is\s+)([^\s,;&*\"'\\()<>{}\[\]%$]+)", re.I)           # password=..., \"password\":\"...\"
JOINED = re.compile(r"(CW[JS]AP\w*=)(?!\W*%)(?=.*\w).+")          # AT+CWJAP="name","password"
KEY = re.compile(r"AIza[\w-]{30,}|\b(?:sk|pk|rk)[-_][\w-]{16,}|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bxox[abp]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}|\beyJ[\w-]{10,}\.[\w-]{10,}[\w.-]*|\b\d{8,10}:[\w-]{35}|\bhf_\w{30,}|(?<=/with/key/)[\w-]+"
                 r"|(?<=://)[^/\s:@\"']+:[^/\s@\"']+(?=@)")         # their form gives these away: keys of well-known services, and name:password in an address
LONG = re.compile(r"(?<![\w:-])[\w-]{20,200}(?![\w-])")


def inside(text, isRemark=False):
    """The same text without them"""
    def pair(m):
        name, sign, value = m.groups()
        known = private(name) or len(value) > 7 and re.search(r"(?:^|[_-])key$|app_?id$", name, re.I)
        sure = sign[0] in "\\\"'" or sign[0] == "=" and not sign[1:].isspace() or any(c.isdigit() for c in value) or isRemark and "is" not in sign and re.search(r"passw|pwd?$|psk|ssid", name, re.I)
        return name + sign + GONE if known and sure and not blank(value) and not OPEN.fullmatch(value) else m[0]
    text = JOINED.sub(r"\1" + GONE, KEY.sub(GONE, PAIR.sub(pair, text)))
    if isRemark or ";base64," in text:
        return text
    cut = LONG.sub(lambda m: GONE if jumbled(m[0]) else m[0], text)
    return GONE if cut == text and re.fullmatch(r"[\w+/=-]{20,200}", text) and jumbled(text) else cut             # some keys have a / in them


# ---- A whole program -----------------------------------------------------------------------

STRING = r"""(["'])((?:\\.|(?!\1)[^\\\n])*)\1"""
REMARK = r"/\*[\s\S]*?\*/|//[^\n]*|(?<![\w\"'&])#(?!\s*(?:define|include|if|el|en|un|pra|err|warn))[^\n]*"
STATEMENT = re.compile(r";|\}|\)\s*\{|(?<![=(,+\\\[{:?&|<\s])\s*\n")            # where one ends. After = or ( it goes on in the next line
SHOWN = re.compile(r"-----BEGIN (?:CERTIFICATE|PUBLIC KEY)-----(?:(?!-----BEGIN).)*?-----END [A-Z ]+-----", re.S)           # everybody may have these, and without them the program can't check whom it talks to
BLOCK = re.compile(r"(-----BEGIN [A-Z ]*PRIVATE KEY-----)((?:(?!-----BEGIN).)*?)(-----END)", re.S)
BYTES = re.compile(r"(?<!\w)(\w{1,60})(\s*(?:\[[^\]\n]{0,60}\]\s*)+[^;={}\"'\[]{0,60}=\s*\{)([^{}]*)")           # a key can be a list of them, such as the APPKEY of LoRaWAN
BYTE = re.compile(r"\b(?:0x[0-9a-f]{1,2}|\d{1,3})\b", re.I)


def discreet(text, isVault=False):
    """The text of a program without what looks like a password, a key or the name of a Wi-Fi -> (the text, the numbers of the lines that have changed). isVault: is its file there only for such things, see VAULT"""
    whole, shown, new, at, line, before = text, [], [], 0, "", ""
    text = SHOWN.sub(lambda m: shown.append(m[0]) or "\0%d\0" % (len(shown) - 1), text)
    text = BLOCK.sub(lambda m: m[1] + re.sub(r"(?:\\[rn])+|([A-Za-z0-9+/=]{4,})", lambda part: GONE if part[1] else part[0], m[2]) + m[3], text)
    isKey = lambda name, n: n > 7 and private(name) or n in (16, 24, 32) and last(name) == "key"            # fewer are pins
    text = BYTES.sub(lambda m: m[1] + m[2] + (BYTE.sub("0x00", m[3]) if isKey(m[1], len(BYTE.findall(m[3]))) else m[3]), text)
    for m in re.finditer(STRING, text):
        code = re.sub(r"//[^\n]*\n", "\n", re.sub(r"/\*[\s\S]*?\*/", " ", text[at:m.start()]))
        line = STATEMENT.split(line + code)[-1][-300:]
        isApart = re.search(r"[\w;]", code) or "=" not in code and sum(map(code.count, ")]}")) > sum(map(code.count, "([{"))
        goes, before = judged(m[2], line, text[m.end():m.end() + 120].lstrip(), "" if isApart else before, isVault)
        new += [text[at:m.start()], m[1], m[2] if re.search(r"#\s*include\s*$", line) else GONE if goes else inside(m[2]), m[1]]
        at, line = m.end(), line + '""'
    text = re.sub("%s|(%s)" % (STRING, REMARK), lambda m: inside(m[0], True) if m[3] else m[0], "".join(new) + text[at:])
    text = re.sub(r"\0(\d+)\0", lambda m: shown[int(m[1])], text)
    return text, [i for i, (old, now) in enumerate(zip(whole.split("\n"), text.split("\n")), 1) if old != now]
