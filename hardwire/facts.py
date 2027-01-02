"""What the name or description of a part says about it: its category, its microcontroller, its buses and its supply voltage.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import re

# The first line that fits decides, so the order matters: a board with a display is a board, a display for a board is a display.
CATEGORIES = [(category, re.compile(r"\b(?:%s)\b" % words, re.I)) for category, words in (
    ("other", r"case|enclosure|cover|(?<!surface[ -])(?<!panel[ -])(?<!hole[ -])mount|bracket|stickers?|screws?(?! terminal)|spacers?|book"),
    ("board", r"dev(?:elopment)?[ -]?(?:board|kit)\w*|devkit\w*|nodemcu|wemos|b-u585i-iot02a|nucleo\S*|(?:blue|black) ?pill|xiao|teensy|t-(?:display|beam|deck|watch|embed|dongle)|"
              r"m5(?:stack |stick|atom|stamp)?(?:core\w*|stick\w*|atom\w*|basic|cardputer|dial|paper\w*)|cores3|feather|itsybitsy|qt ?py|micro:?bit|pi pico|pico ?2|"
              r"cheap yellow display|esp32-2432s\w*|esp32-[schp]\d\d?-(?:wifi6-)?(?:touch-)?(?:lcd|amoled)\S*|"
              r"raspberry pi (?:zero|[2345]|cm\d)|arduino (?:uno|nano|mega|leonardo|micro|due|mkr|giga|portenta|zero)|uno r[34]|mega ?2560|esp32-?cam|launchpad|thing plus|pro ?micro|pro ?mini"),
    ("tool", r"solder(?!less)\w*|multimeter|oscilloscope|logic analy[sz]er|programmer|debugger|debug probe|st-?link\S*|j-?link|usbasp|crimp\w*|tweezers|pliers|cutters?|heat gun"),
    ("display", r"oled|amoled|lcds?(?:1602|2004)?|tft|displays?|e-?ink|e-?paper|screen|nixie|(?:7|seven)[ -]?seg\w*|ssd13\d\d|sh110\d|ili9\d{3}|st77\d\d|gc9a01|max7219|tm163\d|hd44780|ht16k33"),
    ("light", r"neo ?pixels?|ws28\d\d\w*|sk68\d\d\w*|apa10\d\w*|leds?|laser|lamp"),
    ("sensor", r"\w*sensors?|bm[ep]\d{3}|dht\d\d|aht\d\d|sht\d\d|am23\d\d|ds18b20|mpu-?\d{4}|icm-?\d{5}|lsm\d\w+|lis\d\w+|adxl\d+|bno0\d\d|hc-?sr04\w*|hc-?sr501|vl53l\w+|vl6180\w*|"
               r"tcs\d+|tsl\d+|bh1750\w*|veml\d+|ina2\d\d|max3010\d|max6675|max31855|hx711|scd\d\d|sgp\d\d|ccs811|pms\d{4}|mq-?\d{1,3}|tmp\d\d\w*|lm35(?!\d)\w*|apds-?9\d+|mlx90\w+|as5600|"
               r"rcwl\S*|photo-?resistors?|photo-?transistors?|ldr|thermistor|ntc|thermocouple|gyro\w*|accelerometer|imu|magnetometer|load cell|pir|reed|hall|camera|ov\d{4}|tof|lidar|ultrasonic|barometer"),
    ("audio", r"speakers?|buzzers?|piezo|microphones?|mic|inmp441|max98\d+\w*|dfplayer|amplifier|pcm51\d\d\w*|audio|mp3|pam8\d+\w*|sound"),
    ("radio", r"lora\w*|sx12\d\d|rfm\d\d\w*|nrf24\w*|cc1101|rfid|rc522|pn532|nfc|gps|gnss|neo-?[678m]\w*|antennas?|sim\d{3,4}\w*|zigbee|hc-?0[56]|rtl-?sdr|transceiver|433 ?mhz|868 ?mhz|915 ?mhz|xbee"),
    ("input", r"(?:push ?)?buttons?|switch(?:es)?|keypad|joystick|encoder|potentiometers?|knob|keyboard|trackball|slider|touch ?pad|tactile"),
    ("actuator", r"servos?|motors?|steppers?|relays?|solenoid|pump|valve|fan|l29[38]\w*|l9110\w*|a4988|drv8\d+\w*|tmc\d+\w*|tb6\d+\w*|uln2003\w*|sg90|mg99\w+|28byj\S*|nema ?\d\d|h-bridge"),
    ("power", r"batter(?:y|ies)|lipo|li-?ion|18650|buck|boost|regulator|ldo|(?:ams|ld|lm)1117\S*|(?:lm?)?78\d\d\w*|lm2(?:577|596|940)\w*|lm317\w*|mt3608|mp1584\w*|xl6009\w*|t[cp]4056\w*|tp40\d\d|charger|power (?:supply|module)|psu|solar|"
              r"adapter|bms|(?:poly|pico)?fuses?|step[ -]?(?:up|down)|dc-?dc|ac-?dc"),
    ("passive", r"res(?:istors?)?|cap(?:acitors?)?|inductors?|crystals?|ferrite|trim ?pots?|\d+(?:\.\d+)? ?[kKM]? ?(?:Ω|ohms?)|\d+(?:\.\d+)? ?(?:[uµμnp]F|[uµμnm]H)"),
    ("chip", r"ics?|transistors?|mosfets?|diodes?|zeners?|bzx ?\d\d\w*|op-?amps?|tl0[678]\d\w*|ne5532\w*|(?:ne|lm|na|sa|tlc)555\w*|(?:sn|cd|mc|mm|tc|hd|m)?74\w{2,4}\d+\w*|(?:cd|hef|hcf|tc|mc1)4\d{3}\w*|lm(?:258|2904|741|3\d\d)\w*|(?:rc|jrc|njm)?4558\w*|ua741\w*|lf35\d\w*|op07\w*|ca3140\w*|ad620\w*|2n\d{4}\w*|bc\d{3}\w*|ir[fl]z?\d+\w*|bss138|eeprom|shift register|level (?:shifter|converter)|"
             r"mcp\d{4,5}\w*|pca9\d{3}\w*|pcf8\d{3}\w*|ads1\d{3}\w*|atmega\w+|attiny\w+|uln28\d\d\w*|optocouplers?|pc817\w*|moc30\d\d\w*|4n(?:25|35)\w*|max(?:232|485)\w*|1n\d{4}\w*|(?:at24|24lc)\w+|w25q\w+|rtc|ds3231|ds1307|multiplexer|expander"),
    ("wiring", r"breadboards?|jumpers?|wires?|cables?|dupont|headers?|connectors?|terminals?|jst\S*|sockets?|pcbs?|perf ?board|proto\w*|stripboard|heat ?shrink|stemma|qwiic|grove|ribbon|crocodile clips?"),
    ("board", r"arduino|esp-?32\S*|esp8266|d1[ -]?mini|esp-?(?:01|07|12)\w?|rp2040|rp2350|pico|stm32\S*|gd32\S*|nrf5\d+|ch32[vx]\d+\S*|samd\d\d|microcontroller|raspberry pi"),
)]

# The names are those of the board files, so an agent gets from a part to its card.
CHIPS = [(re.compile(words, re.I), id) for words, id in (
    (r"esp-?32[- ]?([schp]\d\d?)(?!\d)", r"esp32-\1"),
    (r"cores3|t-display[- ]s3", "esp32-s3"),
    (r"esp-?32|nodemcu[ -]?32s?\b", "esp32"),             # ESP-32S is a module with it
    (r"esp8266|\besp-?(?:01|07|12)\w?\b|nodemcu|wemos d1|\bd1[ -]?mini\b", "esp8266"),
    (r"rp2350|\bpico ?2", "rp2350"),
    (r"rp2040|\bpico\b", "rp2040"),
    (r"atmega328", "atmega328p"),
    (r"(nrf5\d{2,4}|stm32(?:[a-z]\d{3}|wb0\d)|gd32[a-z]\d{3}|ch32[vx]\d{3}|atmega\d+(?:u\d)?|attiny\d+|samd\d\d|imxrt\d{4})", r"\1"),
    (r"\bb-u585i-iot02a\b", "stm32u585"), (r"\bstm32u5\b", "stm32u5"),
    (r"\bnucleo[ -]([a-z]\d{3}|wb0\d)", r"stm32\1"),
    (r"\bmega ?2560", "atmega2560"),
    (r"leonardo|\b(?:pro|arduino) ?micro\b|32u4", "atmega32u4"),
    (r"\buno r4\b|ra4m1", "ra4m1"),
    (r"nano 33 ble", "nrf52840"),
    (r"arduino (?:zero|mkr|nano 33 iot)", "samd21"),
    (r"arduino uno(?! wifi)|\buno r3\b|\bpro ?mini\b|arduino nano(?! (?:33|every|esp|rp|ble|matter|r4))", "atmega328p"),
    (r"teensy ?4", "imxrt1062"),
    (r"teensy ?3\.[12]", "mk20dx256"),
    (r"blue ?pill", "stm32f103"),
    (r"black ?pill", "stm32f411"),
)]

BUSES = [(bus, re.compile(words, re.I)) for bus, words in (
    ("I2C", r"\bi ?[2²] ?c\b|\biic\b|qwiic|stemma ?qt"), ("SPI", r"\bspi\b"), ("UART", r"\buart\b|\bttl serial\b"), ("I2S", r"\bi ?[2²] ?s\b"), ("1-Wire", r"\b(?:1|one)-?wire\b|ds18b20"),
    ("CAN", r"\bcan(?:[ -]?bus|[ -]?fd)\b|\btwai\b"), ("RS-485", r"\brs-?485\b"), ("Ethernet", r"\bethernet\b"), ("LoRa", r"\blora(?:wan)?\b"), ("Zigbee", r"\bzigbee\b"),
    ("WiFi", r"\bwi-?fi\b"), ("BLE", r"\bble\b|\bbluetooth\b"), ("USB", r"\busb\b"), ("ADC", r"\badcs?\b"), ("PWM", r"\bpwm\b"),
)]
PACK = re.compile(r"\b(?:kit|assort\w*|asst|mixed|set|packs?|\d+[ -]?(?:pcs?|pieces?|pk))\b", re.I)
ONLY_BOARDS = {"WiFi", "BLE", "USB", "ADC", "PWM"}      # the description of a sensor names these for the board it goes with

VOLTS = r"(\d{1,2}(?:\.\d{1,2})?)"
SUPPLY = re.compile(r"(?:operating|operation|supply|working|input|power supply)\s*(?:voltage|supply|power supply)?\s*(?:range)?\s*(?:from|is|of|\([^)]{1,20}\))?\s*[:：=-]?\s*(?:DC)?\s*"
                    + VOLTS + r"\s*V?\s*(?:(?:-|–|—|~|to|/|\.\.\.?)\s*" + VOLTS + r")?\s*V(?!\w)|voltage - supply\s*[:=]?\s*" + VOLTS + r"\s*V?\s*[~-]\s*" + VOLTS + r"\s*V", re.I)


def head(name):
    """The part itself, without what it is for: 'Display for Arduino' -> 'Display'"""
    first = re.split(r"\b(?:for|compatible with|kompatibel mit|f[üu]r|voor|pour|para)\b", name, maxsplit=1, flags=re.I)[0]
    return first if first.strip(" ,-") else name


def category(name):
    return next((c for c, words in CATEGORIES if words.search(head(name))), "other")


def is_pack(name):
    """Is it sold by the pack, such as an assortment of resistors or 40 wires? Then nobody counts how many are left."""
    return category(name) not in ("board", "tool", "other") and PACK.search(name) is not None


def chip(text):
    """The microcontroller it names, or None"""
    for words, id in CHIPS:
        m = words.search(text)
        if m:
            return m.expand(id).lower()
    return None


def buses(text, board=False):
    return [bus for bus, words in BUSES if words.search(text) and (board or bus not in ONLY_BOARDS)]


def supply(text):
    """'5' or '3.3-5', if the text says plainly that this is the supply voltage. Else None."""
    found = {tuple(v for v in m.groups() if v) for m in SUPPLY.finditer(" ".join(text.split()))}
    if len(found) != 1:                 # none, or a battery input beside a USB input
        return None
    volts = sorted({float(v) for v in found.pop()})
    return "-".join("%g" % v for v in volts) if 0 < volts[0] and volts[-1] <= 60 else None


def of_name(name):
    """-> the fields that a name alone settles"""
    kind = category(name)
    found = {"category": kind, "interfaces": buses(head(name), kind == "board")}
    if kind == "board":
        found["mcu_family"] = chip(name)
    return {k: v for k, v in found.items() if v}
