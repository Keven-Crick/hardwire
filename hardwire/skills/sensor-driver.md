# Check a sensor driver
When: sensor driver, I2C measurement, custom I2C sim, data ready, CRC, sensor timing, sensor readings, battery life

Look up the exact chip and board revision. Check the pins against the board facts and the wiring.
Prefer the manufacturer's driver and a matching example if the project allows dependencies.
For Arduino, build accepts libraries by name. For PlatformIO, put them in lib_deps in platformio.ini.
If you lack the datasheet or driver for a raw command, ask for it or flag the assumption.

## protocol: Check a measurement against the datasheet

- Trace startup, measurement and recovery separately. Check the power-up delay and the allowed commands in each state.
- Distinguish an I2C acknowledgement from a reply with data. Read only the documented number of bytes, after the required delay.
  Request the bytes before checking how many arrived. Check whether the command needs a STOP or a repeated START.
- Poll the documented ready flag when available. Bound the wait. Treat a sample that is still pending separately from a bus failure.
- Check frame length, byte order, signedness, checksum coverage, scaling and units before publishing a reading.
  Keep the time of the last valid sample when a read fails.

## test: Check the result without a physical board

- Compare decoding against a known frame and expected units from the manufacturer. Test a short frame, a corrupt checksum,
  a delayed sample and a disconnected sensor. Verify that none publishes a fresh reading.
- Build the final change for the requested board. Use the first compiler error and its notes to fix the cause, then rebuild.
  Keep the target and dependencies the same unless they caused the failure.
- Check what the virtual board actually models. Feeding example values to a dashboard tests the consumer only.
  Report the build, simulated checks and observations on a real device separately. Say which checks remain.

## custom-i2c: Simulate a custom I2C sensor on the virtual board

Any I2C sensor that is not built in can be simulated from a JavaScript ES module inside the project folder.
In `wiring.json`, add a `module` (or `chip`) with `i2c-sda` and `i2c-scl` pins, its `address` (such as `"0x6B"`),
and `"sim": "sim/my-sensor.js"` (a relative `.js` or `.mjs` path inside the project folder; paths escaping the folder are refused).

One with sockets for Qwiic or STEMMA QT cables needs no pins: `"qwiic": 2` says that it has two of them, and its pull-ups come along.
If another breakout has pull-ups, add `"pullups": ["SDA", "SCL"]`. If not, wire a 4.7k resistor from each of the two lines to the sensor's supply.
Without external or firmware internal pull-ups, the virtual bus stays low and the sensor never answers.

The simulator worker loads the module via `GET /api/wiring/sim`. Export an optional `inputs` map for live sliders
in the Virtual Screen (also controllable by agents via `simulate`) and a default factory function:

```js
export const inputs = {
  pm25: { name: 'PM2.5', min: 0, max: 500, step: 1, start: 12, unit: 'ug/m3' },
  temp: { name: 'Temperature', min: -40, max: 85, step: 0.5, start: 22.5, unit: 'C' },
  fault: { name: 'Fault', min: 0, max: 1, step: 1, start: 0, labels: ['OK', 'Bad CRC'] }, // optional named labels
};

export default function create({ address, values, now, later, drive, setVolts }) {
  let reply = new Uint8Array(0);
  return {
    write(bytes) {
      // bytes is a Uint8Array of one full I2C write transaction (flushed on STOP or repeated START).
      // Optional: return a Uint8Array or byte array to queue as the next read response.
    },
    read() {
      // Return a Uint8Array or byte array for the whole read transaction, or a single byte (0..255) per clock.
      return reply;
    },
    set(nextValues) {}, // optional: notified when sliders change; `values` also updates in place
    reset() {},         // optional: called on power cycle or board reset
  };
}
```

### Example 1: Sensirion SEN66 (0x6B, 16-bit commands + CRC-8)

Sensirion's official driver (`SensirionI2cSen66`) and ESPHome's `sen6x` read the serial number (`0xD033`),
product name (`0xD014`), version (`0xD100`), status (`0xD206`/`0xD210`), data ready (`0x0202`), and all nine
measured values from `0x0300` (each 16-bit big-endian word followed by CRC-8, polynomial `0x31`, init `0xFF`).
Use the `Fault` control (`0` = OK, `1` = not ready, `2` = SEN66 status flags, `3` = unavailable sentinels, `4` = bad CRC-8) to test firmware recovery:

```js
// Sensirion SEN66 at 0x6B: 16-bit commands, and answers in words of two bytes and a CRC-8 each.
// It knows what Sensirion's drivers and ESPHome's sen6x ask for: serial number, name, version, status, data ready, all nine values, and fault injection.
const crc8 = (a, b) => {
  let c = 0xff;
  for (const byte of [a, b]) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x31) & 0xff : (c << 1) & 0xff;
  }
  return c;
};
const words = (...list) => Uint8Array.from(list.flatMap((n) => [(n >> 8) & 0xff, n & 0xff, crc8((n >> 8) & 0xff, n & 0xff)]));
const text = (s) => words(...Array.from({ length: 16 }, (_, i) => ((s.charCodeAt(2 * i) || 0) << 8) | (s.charCodeAt(2 * i + 1) || 0))); // 32 characters

const dust = (name, start) => ({ name, min: 0, max: 1000, step: 1, start, unit: 'ug/m3' });
export const inputs = {
  pm1: dust('PM1.0', 8),
  pm25: dust('PM2.5', 12),
  pm4: dust('PM4.0', 14),
  pm10: dust('PM10', 15),
  humidity: { name: 'Humidity', min: 0, max: 100, step: 1, start: 45, unit: '%' },
  temp: { name: 'Temperature', min: -10, max: 50, step: 0.5, start: 22.5, unit: 'C' },
  voc: { name: 'VOC index', min: 1, max: 500, step: 1, start: 100 },
  nox: { name: 'NOx index', min: 1, max: 500, step: 1, start: 1 },
  co2: { name: 'CO2', min: 400, max: 5000, step: 10, start: 650, unit: 'ppm' },
  fault: { name: 'Fault', min: 0, max: 4, step: 1, start: 0, labels: ['OK', 'Not ready', 'Status', 'Unavailable', 'Bad CRC'] },
};

export default function ({ values: v }) {
  let measuring = false;
  let last = 0;
  const fault = () => Math.round(v.fault ?? 0);
  const x = (value, times) => Math.round(value * times);
  const status = () => (fault() === 2 ? words(0x0020, 0x0ad0) : words(0, 0)); // SEN66 diagnostic bits 21, 11, 9, 7, 6, 4
  const answers = {
    0x0202: () => words(measuring && fault() !== 1 ? 1 : 0),
    0x0300: () =>
      fault() === 3
        ? words(0xffff, 0xffff, 0xffff, 0xffff, 0x7fff, 0x7fff, 0x7fff, 0x7fff, 0xffff) // SEN66 unavailable sentinels
        : words(x(v.pm1, 10), x(v.pm25, 10), x(v.pm4, 10), x(v.pm10, 10), x(v.humidity, 100), x(v.temp, 200), x(v.voc, 10), x(v.nox, 10), x(v.co2, 1)),
    0xd014: () => text('SEN66'),
    0xd033: () => text('SIMULATED'),
    0xd100: () => words(0x0100),
    0x60d0: () => (measuring ? [] : words(100, 12, 12, 180, 50, 230)), // Get VOC Algorithm Tuning Parameters (idle-only probe, SEN6x datasheet §4.8.26)
    0xd206: status,
    0xd210: status,
  };
  return {
    write(bytes) {
      if (bytes.length < 2) return;
      const cmd = (bytes[0] << 8) | bytes[1];
      if (cmd === 0x60d0 && bytes.length > 2) { last = 0; return; } // tuning write must not queue a read reply
      last = cmd;
      if (last === 0x0021) measuring = true;
      else if (last === 0x0104 || last === 0xd304) measuring = false;
    },
    read() {
      const out = answers[last]?.() ?? [];
      if (fault() === 4 && out.length >= 3) {
        const bad = Uint8Array.from(out);
        bad[2] ^= 0xff; // corrupt CRC-8 of the first word
        return bad;
      }
      return out;
    },
    reset() {
      measuring = false;
      last = 0;
    },
  };
}
```

### Example 2: DFRobot SEN0466 (0x74 to 0x77, 9-byte framed CO sensor)

**Life-safety warning:** A DIY carbon monoxide sensor (such as the DFRobot SEN0466) does NOT replace a certified carbon monoxide alarm. Never rely on a home-built monitor for life safety.

DFRobot's official `DFRobot_MultiGasSensor` library and ESPHome's `dfrobot_sen0465_i2c` driver default to `0x77` (DIP switches set `0x74` to `0x77`). DFRobot's library calls `0x86` (CO) and `0x87` (temperature, zeroing CO outside -20 to 40 C); ESPHome uses `0x78` (passive mode), `0x89` (alarm setup) and `0x88` (combined CO + thermistor ADC). Like DFRobot's `FucCheckSum()` and ESPHome's `frame_checksum()`, the checksum sums bytes 1 through 6 only, excluding byte 7 (thanks to `@MartyEarthy` for the ESPHome 2026.12.2 frame captures and SEN66 `0x60D0` recovery check):

```js
// DFRobot SEN0466 (carbon monoxide) at 0x74..0x77: frames of 9 bytes with a checksum over bytes 1..6. A home-made monitor does NOT replace a certified CO alarm.
const csum = (f) => ((~f.slice(1, 7).reduce((s, b) => s + b, 0)) + 1) & 0xff;

export const inputs = {
  co: { name: 'CO', min: 0, max: 1000, step: 1, start: 0, unit: 'ppm' },
  temp: { name: 'Temperature', min: -19, max: 39, step: 1, start: 20, unit: 'C' }, // at 20 the correction of DFRobot's library changes nothing
  fault: { name: 'Fault', min: 0, max: 3, step: 1, start: 0, labels: ['OK', 'Bad checksum', 'Unavailable', 'All 0xFF'] },
};

// Its thermistor, as DFRobot's readTempC() turns it back into degrees.
const adc = (celsius) => {
  const ohms = 10000 * Math.exp(3380.13 * (1 / (celsius + 273.15) - 1 / 298.15));
  return Math.round((1024 * ohms) / (10000 + ohms));
};

export default function ({ values }) {
  let reply = new Uint8Array(9);
  const fault = () => Math.round(values.fault ?? 0);
  return {
    write(bytes) {
      const frame = bytes[0] === 0x00 && bytes.length >= 10 ? bytes.subarray(1, 10) : bytes;
      if (frame.length < 9 || frame[0] !== 0xff || frame[8] !== csum(frame)) return;
      const out = new Uint8Array(9);
      const put = (n) => out.set([(n >> 8) & 0xff, n & 0xff], 2);
      out[0] = 0xff;
      out[1] = frame[2];
      if (frame[2] === 0x86 || frame[2] === 0x88) {
        if (fault() !== 2) {
          put(Math.round(values.co * 10));
          out[4] = 0x04; // the gas: CO
          out[5] = 0x01; // one decimal
          if (frame[2] === 0x88) {
            const t = adc(values.temp);
            out.set([(t >> 8) & 0xff, t & 0xff], 6);
          }
        }
      } else if (frame[2] === 0x87 && fault() !== 2) put(adc(values.temp));
      else if ((frame[2] === 0x78 || frame[2] === 0x89) && fault() !== 2) out[2] = 0x01;
      out[8] = csum(out);
      reply = out;
    },
    read() {
      if (fault() === 3) return new Uint8Array(9).fill(0xff);
      if (fault() === 1) {
        const bad = Uint8Array.from(reply);
        bad[8] ^= 0xff;
        return bad;
      }
      return reply;
    },
  };
}
```

### Power budget and battery life in wiring.json

Keep `ma` as each part's peak current so supply-pin safety checks stay accurate. To estimate average draw and battery runtime,
add optional `avg_ma`, `sleep_ma` and `duty` (0 to 1, default 1) on any part, plus a top-level `battery` object
(`{"mah": 2000, "efficiency": 0.85}`): `run("wiring")` returns `power` with per-part effective average current
(`duty * avg_ma + (1 - duty) * sleep_ma`), `total_avg_ma`, `estimated_hours`, and `estimated_days`. Real battery life also
depends on temperature, regulator quiescent draw, and battery discharge curve.
