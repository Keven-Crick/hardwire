"""Works out register values for clocks, serial ports and timers, and how far off the result is.

    clock.py pll CHIP MHZ [CRYSTAL]     PLL for rp2040, rp2350 or stm32f4. CRYSTAL is in MHz
    clock.py baud CHIP MHZ BAUD         serial port. MHZ is the clock that the UART gets
    clock.py timer CHIP MHZ HZ          a timer or PWM that repeats HZ times per second. MHZ is the clock that the timer gets

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import itertools
import sys

from tools import usage


def off(real, wanted):
    return "exact" if abs(real / wanted - 1) < 1e-9 else "%+.3g %%" % (100 * (real / wanted - 1))


# PLLs

def pll_rp(chip, mhz, crystal):
    """crystal / REFDIV * FBDIV is the inner frequency, 750 to 1600 MHz. POSTDIV1 and POSTDIV2 divide it."""
    ways = [(abs(crystal / r * f / (a * b) - mhz), -crystal / r * f, -a, r, f, b) for r in range(1, int(crystal / 5) + 1) for f in range(16, 321) if 750 <= crystal / r * f <= 1600
            for a in range(1, 8) for b in range(1, a + 1)]
    _, inner, a, r, f, b = min(ways)
    inner, a = -inner, -a
    real, base, usual = inner / (a * b), 0x40028000 if chip == "rp2040" else 0x40050000, 133 if chip == "rp2040" else 150
    print("%.6g MHz, %s: REFDIV %d, FBDIV %d, POSTDIV1 %d, POSTDIV2 %d. The PLL runs at %.6g MHz inside." % (real, off(real, mhz), r, f, a, b, inner))
    print("PLL_SYS.CS        0x%08x = %d\nPLL_SYS.FBDIV_INT 0x%08x = %d\nPLL_SYS.PRIM      0x%08x = 0x%x" % (base, r, base + 8, f, base + 12, a << 16 | b << 12))
    print("Pico SDK: set_sys_clock_pll(%d, %d, %d);" % (inner * 1e6, a, b))
    if real > usual:
        print("This is above the %d MHz of the data sheet. Raise the core voltage first, and check that the flash clock stays in its limit." % usual)


def pll_stm32f4(chip, mhz, crystal):
    """source / M gives 1 to 2 MHz, times N gives 100 to 432 MHz. P divides that for the CPU and Q for USB."""
    ways = []
    for m, n, p in itertools.product(range(2, 64), range(50, 433), (2, 4, 6, 8)):
        into, inner = crystal / m, crystal / m * n
        if 0.95 <= into <= 2.001 and 100 <= inner <= 432:
            q = min(range(2, 16), key=lambda q: abs(inner / q - 48))
            ways.append((abs(inner / p - mhz), abs(inner / q - 48), -into, m, n, p, q, inner))
    _, usb, _, m, n, p, q, inner = min(ways)
    real = inner / p
    print("%.6g MHz, %s: M %d, N %d, P %d, Q %d. USB gets %.6g MHz%s." % (real, off(real, mhz), m, n, p, q, inner / q, "" if usb < 0.12 else ", which is not the 48 MHz that it needs"))
    value = m | n << 6 | (p // 2 - 1) << 16 | q << 24
    print("RCC.PLLCFGR 0x40023804 = 0x%08x with a crystal of %g MHz (HSE)%s" % (value | 1 << 22, crystal, ", 0x%08x with the inner oscillator (HSI)" % value if crystal == 16 else ". For the inner oscillator (HSI) give 16 as CRYSTAL"))
    apb = lambda most: next(d for d in (1, 2, 4, 8, 16) if real / d <= most)
    code = {1: 0, 2: 4, 4: 5, 8: 6, 16: 7}
    print("FLASH.ACR   0x40023c00 = 0x%x: %d wait states, caches on. Write this before you switch to the PLL." % (0x700 | int((real - 0.001) // 30), (real - 0.001) // 30))
    print("RCC.CFGR    0x40023808 = 0x%x: system clock from the PLL, APB1 divided by %d, APB2 by %d. Timers on a divided bus get twice its clock." % (2 | code[apb(42)] << 10 | code[apb(84)] << 13, apb(42), apb(84)))
    print("The limit is 84 MHz for the F401, 100 for the F411, 168 for the F405 and F407, 180 for the F42x and F446.")


# Serial ports -> [(real speed, text)]

def baud_avr(hz, baud):
    for fast, by in ((0, 16), (1, 8)):
        n = max(0, min(4095, round(hz / by / baud) - 1))
        yield hz / by / (n + 1), "UBRR0 = %d, U2X0 = %d" % (n, fast)


def baud_rp(hz, baud):
    n = max(64, min(65535 * 64, round(4 * hz / baud)))
    yield 4 * hz / n, "UARTIBRD = %d, UARTFBRD = %d" % (n >> 6, n & 63)


def baud_stm32(hz, baud):
    n = max(16, min(65535, round(hz / baud)))
    yield hz / n, "USART.BRR = %d" % n


def baud_esp(hz, baud):
    n = max(16, round(16 * hz / baud))
    yield 16 * hz / n, "UART.CLKDIV = 0x%x (CLKDIV %d, FRAG %d)" % (n >> 4 | (n & 15) << 20, n >> 4, n & 15)


# Timers -> [(real rate, steps in one round, text)]

def timer_avr(hz, rate):
    for name, most, dividers in (("Timer 1 (16 bits), CTC mode: OCR1A", 65536, (1, 8, 64, 256, 1024)), ("Timer 2 (8 bits), CTC mode: OCR2A", 256, (1, 8, 32, 64, 128, 256, 1024))):
        for i, d in enumerate(dividers, 1):
            n = round(hz / d / rate)
            if 1 < n <= most:
                yield hz / d / n, n, "%s = %d, divider %d (CS bits = %d)" % (name, n - 1, d, i)
                break                               # the smallest divider gives the finest steps


def timer_rp(hz, rate):
    div = max(16, int(-(-16 * hz // (rate * 65536))))        # in 1/16
    n = round(16 * hz / div / rate)
    if div < 4096 and n > 1:
        yield 16 * hz / div / n, n, "PWM: CHn_DIV = 0x%x (%d + %d/16), CHn_TOP = %d" % (div, div // 16, div % 16, n - 1)


def timer_stm32(hz, rate):
    d = max(1, int(-(-hz // (rate * 65536))))
    n = round(hz / d / rate)
    if d <= 65536 and n > 1:
        yield hz / d / n, n, "PSC = %d, ARR = %d" % (d - 1, n - 1)


def timer_esp(hz, rate):
    bits = next((b for b in range(14, 0, -1) if hz / 2 ** b / rate >= 1), None)
    if bits:
        d = min(round(256 * hz / 2 ** bits / rate), 0x3FFFF)
        yield 256 * hz / d / 2 ** bits, 2 ** bits, "LEDC: DUTY_RES = %d, CLK_DIV = 0x%x (%d + %d/256)" % (bits, d, d >> 8, d & 255)


PLL = {"rp2040": (pll_rp, 12), "rp2350": (pll_rp, 12), "stm32f4": (pll_stm32f4, 8)}
ESP = ("esp32", "esp32-s3", "esp32-c3", "esp32-c6")
BAUD = {"atmega328p": baud_avr, "rp2040": baud_rp, "rp2350": baud_rp, "stm32f4": baud_stm32, **dict.fromkeys(ESP, baud_esp)}
TIMER = {"atmega328p": timer_avr, "rp2040": timer_rp, "rp2350": timer_rp, "stm32f4": timer_stm32, **dict.fromkeys(ESP, timer_esp)}


def main(args):
    tables = {"pll": PLL, "baud": BAUD, "timer": TIMER}
    if not args or args[0] not in tables:
        usage(__doc__, args and "There is no %r. There are: %s" % (args[0], ", ".join(tables)))
    what, table = args[0], tables[args[0]]
    if not 3 <= len(args) <= 4 or what != "pll" and len(args) < 4:
        usage(__doc__, "It is called like this: clock.py %s CHIP MHZ %s" % (what, {"pll": "[CRYSTAL]", "baud": "BAUD", "timer": "HZ"}[what]))
    chip = args[1].lower()
    if chip not in table:
        sys.exit("There is no %s for %r. There are: %s" % (what, chip, ", ".join(table)))
    try:
        numbers = [float(a) for a in args[2:]]
    except ValueError:
        usage(__doc__, "MHZ and the value after it have to be numbers.")
    if what == "pll":
        do, crystal = PLL[chip]
        return do(chip, *(numbers if len(numbers) > 1 else [*numbers, crystal]))
    hz, wanted = numbers[0] * 1e6, numbers[1]
    if what == "baud":
        for real, text in table[chip](hz, wanted):
            print("%s: %.6g baud, %s%s" % (text, real, off(real, wanted), "" if abs(real / wanted - 1) < 0.025 else ". That is too far off: with more than about 2.5 % the other side reads wrong bytes"))
        return
    ways = list(table[chip](hz, wanted))
    for real, steps, text in ways:
        print("%s: %.6g times per second, %s, with %d steps for the pulse width" % (text, real, off(real, wanted), steps))
    if not ways:
        sys.exit("A timer of the %s can't do that with a clock of %g MHz." % (chip, numbers[0]))


if __name__ == "__main__":
    main(sys.argv[1:])
