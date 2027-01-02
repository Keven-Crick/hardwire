// What is soldered to a board: its display with the touch panel, its buttons and lamps, and chips that the display can't do without. They are there without a
// wiring plan, and a plan adds to them. Each is written like a part of a plan, with the pins of the chip that it is on, and `chip`, its name.
//
// glass: what differs from the usual module with this controller, in the words of panels.js. shape: columns and rows as the board is held, until a program
// has turned the picture. A pin that starts with @ is a wire on the board that another of its chips drives.

const boot = (pin) => ({ id: 'boot', type: 'button', chip: 'BOOT button', pins: { 1: pin, 2: 'GND' } });

const s3Devkit = [{ id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO48' } }, boot('GPIO0')];
const c6Devkit = [{ id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO8' } }, boot('GPIO9')];

export const OWN = {
  'esp32-c3-supermini': [
    { id: 'light', type: 'led', name: 'Blue LED', color: 'blue', chip: 'LED', pins: { A: 'VCC', C: 'GPIO8' } }, // on when GPIO8 is low
    boot('GPIO9'),
  ],
  'esp32-c6': c6Devkit,
  'esp32-c6-devkitc-1': c6Devkit,
  'xiao-esp32-c6': [{ id: 'light', type: 'led', name: 'User LED', color: 'yellow', chip: 'LED', pins: { A: 'VCC', C: 'LED' } }, boot('BOOT')], // on when its pin is low
  'waveshare-c6-lcd-1-47': [
    {
      id: 'screen', type: 'st7789', chip: 'ST7789', size: '172x320', shape: [172, 320],
      pins: { SCK: 'GPIO7', MOSI: 'GPIO6', MISO: 'GPIO5', CS: 'GPIO14', DC: 'GPIO15', RST: 'GPIO21', BL: 'GPIO22' },
    },
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO8' } },
    boot('GPIO9'),
  ],
  'esp32-s3': s3Devkit,
  'esp32-s3-devkitc-1': s3Devkit,
  'xiao-esp32-s3': [{ id: 'light', type: 'led', name: 'User LED', color: 'yellow', chip: 'LED', pins: { A: 'VCC', C: 'LED' } }, boot('BOOT')], // on when its pin is low
  'waveshare-s3-zero': [{ id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, order: 'rgb', chip: 'WS2812', pins: { DIN: 'GPIO21' } }, boot('GPIO0')],
  'esp32-s3-supermini': [
    { id: 'lamp', type: 'led', name: 'LED', color: 'red', chip: 'LED', pins: { A: 'GPIO48', C: 'GND' } }, // on the wire of the RGB LED
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO48' } },
    boot('GPIO0'),
  ],
  'nano-esp32': [
    { id: 'lamp', type: 'led', name: 'LED', color: 'yellow', chip: 'LED', pins: { A: 'D13', C: 'GND' } },
    { id: 'light', type: 'rgb-led', chip: 'RGB LED', common: 'anode', pins: { R: 'B0', G: 'B1', B: 'BLUE', COM: 'VCC' } }, // on when their pins are low
  ],
  'feather-esp32-s3': [
    { id: 'lamp', type: 'led', name: 'LED', color: 'red', chip: 'LED', pins: { A: 'D13', C: 'GND' } },
    { id: 'light', type: 'neopixel-strip', name: 'NeoPixel', count: 1, chip: 'NeoPixel', pins: { DIN: 'NEOPIXEL', PWR: 'NEOPIXEL_POWER' } },
    boot('BOOT'),
  ],

  'waveshare-rp2040-zero': [{ id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GP16' } }],
  'xiao-rp2040': [
    { id: 'lamp', type: 'rgb-led', chip: 'RGB LED', common: 'anode', pins: { R: 'RED', G: 'GREEN', B: 'BLUE', COM: 'VCC' } }, // on when their pins are low
    { id: 'light', type: 'neopixel-strip', name: 'NeoPixel', count: 1, chip: 'WS2812', pins: { DIN: 'NEOPIXEL', PWR: 'NEOPIXEL_POWER' } },
  ],
  'xiao-rp2350': [
    { id: 'lamp', type: 'led', name: 'User LED', color: 'yellow', chip: 'LED', pins: { A: 'VCC', C: 'LED' } }, // on when its pin is low
    { id: 'light', type: 'neopixel-strip', name: 'NeoPixel', count: 1, chip: 'WS2812', pins: { DIN: 'NEOPIXEL', PWR: 'NEOPIXEL_POWER' } },
  ],
  'xiao-ch32x035': [
    { id: 'lamp', type: 'led', name: 'User LED', color: 'green', chip: 'LED', pins: { A: 'VCC', C: 'LED' } }, // on when its pin is low
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812B', pins: { DIN: 'NEOPIXEL' } },
    { id: 'r', type: 'button', name: 'Button R', chip: 'Button R', pins: { 1: 'USER_BTN', 2: 'GND' } }, // restarts the board only if the program looks at it
    { id: 'pull', type: 'resistor', chip: '10k', pins: { 1: 'USER_BTN', 2: 'VCC' } },
  ],
  'feather-rp2040': [
    { id: 'lamp', type: 'led', name: 'LED', color: 'red', chip: 'LED', pins: { A: 'D13', C: 'GND' } },
    { id: 'light', type: 'neopixel-strip', name: 'NeoPixel', count: 1, chip: 'NeoPixel', pins: { DIN: 'NEOPIXEL' } },
  ],
  'nano-rp2040-connect': [{ id: 'lamp', type: 'led', name: 'LED', color: 'orange', chip: 'LED', pins: { A: 'D13', C: 'GND' } }],

  'm5stack-atoms3': [
    { id: 'screen', type: 'gc9107', chip: 'GC9107', size: '128x128', pins: { SCK: 'GPIO17', MOSI: 'GPIO21', MISO: 'GPIO21', CS: 'GPIO15', DC: 'GPIO33', RST: 'GPIO34', BL: 'GPIO16' } },
    { id: 'button', type: 'button', chip: 'The screen is a button', pins: { 1: 'GPIO41', 2: 'GND' } },
  ],
  'm5stack-cardputer': [
    {
      id: 'screen', type: 'st7789', chip: 'ST7789', size: '135x240', shape: [240, 135], glass: { bgr: true },
      pins: { SCK: 'GPIO36', MOSI: 'GPIO35', MISO: 'GPIO35', CS: 'GPIO37', DC: 'GPIO34', RST: 'GPIO33', BL: 'GPIO38' },
    },
    {
      id: 'keyboard', type: 'cardputer-keyboard', name: 'Keyboard', chip: '74HC138 56-key matrix',
      pins: { A0: 'GPIO8', A1: 'GPIO9', A2: 'GPIO11', C0: 'GPIO13', C1: 'GPIO15', C2: 'GPIO3', C3: 'GPIO4', C4: 'GPIO5', C5: 'GPIO6', C6: 'GPIO7' },
    },
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO21' } },
    { id: 'g0', type: 'button', chip: 'Button G0', pins: { 1: 'GPIO0', 2: 'GND' } },
  ],
  'm5stack-cardputer-adv': [
    {
      id: 'screen', type: 'st7789', chip: 'ST7789', size: '135x240', shape: [240, 135], glass: { bgr: true },
      pins: { SCK: 'GPIO36', MOSI: 'GPIO35', MISO: 'GPIO35', CS: 'GPIO37', DC: 'GPIO34', RST: 'GPIO33', BL: 'GPIO38' },
    },
    {
      id: 'keyboard', type: 'tca8418-keyboard', name: 'Keyboard', chip: 'TCA8418 I2C 56-key matrix', address: '0x34',
      pins: { SDA: 'GPIO8', SCL: 'GPIO9', INT: 'GPIO11' },
    },
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO21' } },
    { id: 'g0', type: 'button', chip: 'Button G0', pins: { 1: 'GPIO0', 2: 'GND' } },
  ],
  'heltec-lora32-v3': [
    { id: 'screen', type: 'ssd1306', chip: 'SSD1306', size: '128x64', color: 'white', address: '0x3C', pins: { SDA: 'GPIO17', SCL: 'GPIO18', RST: 'GPIO21', OFF: 'GPIO36' } },
    { id: 'lamp', type: 'led', name: 'LED', color: 'white', chip: 'LED', pins: { A: 'GPIO35', C: 'GND' } },
    { id: 'boot', type: 'button', chip: 'Button PRG', pins: { 1: 'GPIO0', 2: 'GND' } },
  ],

  // The two chips on I2C come first, because they hold the display in reset and its light off until a program switches them.
  'm5stack-cores3': [
    { id: 'power', type: 'i2c-switches', chip: 'AXP2101', address: '0x34', starts: { 0x03: 0x4a }, wires: { '@light': { register: 0x90, bit: 7, volts: 0x99 } }, pins: { SDA: 'GPIO12', SCL: 'GPIO11' } },
    { id: 'expander', type: 'i2c-switches', chip: 'AW9523B', address: '0x58', starts: { 0x10: 0x23 }, wires: { '@reset': { register: 0x03, bit: 1 } }, pins: { SDA: 'GPIO12', SCL: 'GPIO11' } },
    {
      id: 'screen', type: 'ili9342c', chip: 'ILI9342C', size: '320x240', glass: { touch: 'ft6336' },
      pins: { SCK: 'GPIO36', MOSI: 'GPIO37', MISO: 'GPIO37', CS: 'GPIO3', DC: 'GPIO35', RST: '@reset', BL: '@light', T_SDA: 'GPIO12', T_SCL: 'GPIO11', T_INT: 'GPIO21' },
    },
  ],

  // As it is sold since May 2026. The one before has other chips for display and touch.
  'waveshare-s3-amoled-1-43': [
    {
      id: 'screen', type: 'co5300', chip: 'CO5300', size: '466x466', glass: { touch: 'ft3168' },
      pins: { SCK: 'GPIO10', CS: 'GPIO9', D0: 'GPIO11', D1: 'GPIO12', D2: 'GPIO13', D3: 'GPIO14', RST: 'GPIO21', PWR: 'GPIO42', T_SDA: 'GPIO47', T_SCL: 'GPIO48' },
    },
    boot('GPIO0'),
  ],
  'waveshare-s3-amoled-2-41': [
    {
      id: 'expander', type: 'i2c-switches', chip: 'TCA9554', address: '0x20', starts: { 0: 0xff, 1: 0xff, 3: 0xff }, pins: { SDA: 'GPIO47', SCL: 'GPIO48' },
      wires: { '@power': { register: 1, bit: 1, input: 3 } },
    },
    {
      id: 'screen', type: 'rm690b0', chip: 'RM690B0', size: '450x600', glass: { touch: 'ft6336' },
      pins: {
        SCK: 'GPIO10', CS: 'GPIO9', D0: 'GPIO11', D1: 'GPIO12', D2: 'GPIO13', D3: 'GPIO14', RST: 'GPIO21', PWR: '@power',
        T_SDA: 'GPIO47', T_SCL: 'GPIO48', T_RST: 'GPIO3',
      },
    },
    boot('GPIO0'),
  ],
  'waveshare-s3-amoled-1-75c': [
    { id: 'charger', type: 'i2c-switches', chip: 'AXP2101', address: '0x34', starts: { 0x03: 0x4a }, pins: { SDA: 'GPIO15', SCL: 'GPIO14' } },
    {
      id: 'screen', type: 'co5300', chip: 'CO5300', size: '466x466', glass: { touch: 'cst9217', touchMirror: [true, true] },
      pins: {
        SCK: 'GPIO38', CS: 'GPIO12', D0: 'GPIO4', D1: 'GPIO5', D2: 'GPIO6', D3: 'GPIO7', RST: 'GPIO1',
        T_SDA: 'GPIO15', T_SCL: 'GPIO14', T_INT: 'GPIO11', T_RST: 'GPIO2',
      },
    },
    boot('GPIO0'),
  ],
  'waveshare-s3-amoled-1-75': [
    { id: 'expander', type: 'i2c-switches', chip: 'TCA9554', address: '0x20', starts: { 0: 0xef, 1: 0xff, 3: 0xff }, pins: { SDA: 'GPIO15', SCL: 'GPIO14' } },
    { id: 'charger', type: 'i2c-switches', chip: 'AXP2101', address: '0x34', starts: { 0x03: 0x4a }, pins: { SDA: 'GPIO15', SCL: 'GPIO14' } },
    {
      id: 'screen', type: 'co5300', chip: 'CO5300', size: '466x466', glass: { touch: 'cst9217', touchMirror: [true, true] },
      pins: {
        SCK: 'GPIO38', CS: 'GPIO12', D0: 'GPIO4', D1: 'GPIO5', D2: 'GPIO6', D3: 'GPIO7', RST: 'GPIO39',
        T_SDA: 'GPIO15', T_SCL: 'GPIO14', T_INT: 'GPIO11', T_RST: 'GPIO40',
      },
    },
    boot('GPIO0'),
  ],
  'waveshare-s3-amoled-1-8': [
    {
      id: 'expander', type: 'i2c-switches', chip: 'TCA9554', address: '0x20', starts: { 0: 0xff, 1: 0xff, 3: 0xff }, pins: { SDA: 'GPIO15', SCL: 'GPIO14' },
      wires: { '@reset': { register: 1, bit: 0, input: 3 }, '@power': { register: 1, bit: 1, input: 3 }, '@touch': { register: 1, bit: 2, input: 3 } },
    },
    { id: 'charger', type: 'i2c-switches', chip: 'AXP2101', address: '0x34', starts: { 0x03: 0x4a }, pins: { SDA: 'GPIO15', SCL: 'GPIO14' } },
    {
      id: 'screen', type: 'co5300', chip: 'CO5300', size: '368x448', glass: { touch: 'cst820' },
      pins: {
        SCK: 'GPIO11', CS: 'GPIO12', D0: 'GPIO4', D1: 'GPIO5', D2: 'GPIO6', D3: 'GPIO7', RST: '@reset', PWR: '@power',
        T_SDA: 'GPIO15', T_SCL: 'GPIO14', T_INT: 'GPIO21', T_RST: '@touch',
      },
    },
    boot('GPIO0'),
  ],

  // Sold with and without a touch panel. This is the one without.
  'waveshare-s3-lcd-1-85': [
    {
      id: 'expander', type: 'i2c-switches', chip: 'TCA9554', address: '0x20', starts: { 0: 0xff, 1: 0xff, 3: 0xff }, pins: { SDA: 'GPIO11', SCL: 'GPIO10' },
      wires: { '@reset': { register: 1, bit: 1, input: 3 } },
    },
    {
      id: 'screen', type: 'st77916', chip: 'ST77916', size: '360x360',
      pins: { SCK: 'GPIO40', CS: 'GPIO21', D0: 'GPIO46', D1: 'GPIO45', D2: 'GPIO42', D3: 'GPIO41', RST: '@reset', BL: 'GPIO5' },
    },
    { id: 'speaker', type: 'max98357a', name: 'Loudspeaker', chip: 'PCM5101 and amplifier', pins: { LRC: 'GPIO38', BCLK: 'GPIO48', DIN: 'GPIO47' } },
    boot('GPIO0'),
  ],

  // Display and touch panel are one chip. Its sound chip answers on I2C, and here two parts of their own take the sound.
  'hosyond-es3c35p': [
    { id: 'codec', type: 'i2c-switches', chip: 'ES8311', address: '0x18', starts: { 0xfd: 0x83, 0xfe: 0x11, 0xff: 0x01 }, pins: { SDA: 'GPIO38', SCL: 'GPIO39' } },
    {
      id: 'screen', type: 'st77922', chip: 'ST77922', size: '320x480', glass: { touch: 'st77922' },
      pins: {
        SCK: 'GPIO12', CS: 'GPIO10', D0: 'GPIO11', D1: 'GPIO13', D2: 'GPIO14', D3: 'GPIO9', BL: 'GPIO41',
        T_SDA: 'GPIO38', T_SCL: 'GPIO39', T_RST: 'GPIO48', T_INT: 'GPIO47',
      },
    },
    { id: 'speaker', type: 'max98357a', name: 'Loudspeaker', chip: 'ES8311 and amplifier', pins: { LRC: 'GPIO21', BCLK: 'GPIO18', DIN: 'GPIO15', OFF: 'GPIO1' } },
    { id: 'mic', type: 'inmp441', name: 'Microphone', chip: 'ES8311', pins: { SCK: 'GPIO18', WS: 'GPIO21', SD: 'GPIO16', LR: 'GND' } },
    { id: 'light', type: 'neopixel-strip', name: 'RGB LED', count: 1, chip: 'WS2812', pins: { DIN: 'GPIO40' } },
    boot('GPIO0'),
  ],

  'lilygo-t-display-s3': [
    {
      id: 'screen', type: 'st7789', chip: 'ST7789', size: '170x320', shape: [320, 170], glass: { touch: 'cst816s' },
      pins: {
        WR: 'GPIO8', RD: 'GPIO9', DC: 'GPIO7', CS: 'GPIO6', RST: 'GPIO5', BL: 'GPIO38', T_SDA: 'GPIO18', T_SCL: 'GPIO17', T_INT: 'GPIO16', T_RST: 'GPIO21',
        D0: 'GPIO39', D1: 'GPIO40', D2: 'GPIO41', D3: 'GPIO42', D4: 'GPIO45', D5: 'GPIO46', D6: 'GPIO47', D7: 'GPIO48',
      },
    },
    { id: 'left', type: 'button', chip: 'Button', pins: { 1: 'GPIO0', 2: 'GND' } },
    { id: 'right', type: 'button', chip: 'Button', pins: { 1: 'GPIO14', 2: 'GND' } },
  ],
};
