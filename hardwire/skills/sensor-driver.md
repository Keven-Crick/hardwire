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

The simulator worker loads the module via `GET /api/wiring/sim`. Export an optional `inputs` map for live sliders
in the Virtual Screen (also controllable by agents via `simulate`) and a default factory function:

```js
export const inputs = {
  pm25: { name: 'PM2.5', min: 0, max: 500, step: 1, start: 12, unit: 'ug/m3' },
  temp: { name: 'Temperature', min: -40, max: 85, step: 0.5, start: 22.5, unit: 'C' },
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

Sensirion sensors use 16-bit big-endian commands (`0x0202` data ready, `0x0300` read measured values) and reply with
16-bit big-endian words followed by CRC-8 (polynomial `0x31`, init `0xFF`):

```js
const crc8 = (a, b) => {
  let c = 0xff;
  for (const byte of [a, b]) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x31) & 0xff : (c << 1) & 0xff;
  }
  return c;
};
const word = (v) => [(v >> 8) & 0xff, v & 0xff, crc8((v >> 8) & 0xff, v & 0xff)];

export const inputs = {
  pm25: { name: 'PM2.5', min: 0, max: 500, step: 1, start: 12, unit: 'ug/m3' },
  temp: { name: 'Temperature', min: -40, max: 85, step: 0.5, start: 22.5, unit: 'C' },
};

export default function ({ values }) {
  let measuring = false;
  let lastCmd = 0;
  return {
    write(bytes) {
      if (bytes.length < 2) return;
      lastCmd = (bytes[0] << 8) | bytes[1];
      if (lastCmd === 0x0021) measuring = true;
      else if (lastCmd === 0x0104) measuring = false;
    },
    read() {
      if (lastCmd === 0x0202) return word(measuring ? 1 : 0);
      if (lastCmd === 0x0300) {
        const pm25 = Math.round(values.pm25 * 10);
        const temp = Math.round(values.temp * 200) & 0xffff;
        return new Uint8Array([...word(pm25), ...word(temp)]);
      }
      return new Uint8Array(0);
    },
    reset() { measuring = false; lastCmd = 0; },
  };
}
```

### Example 2: DFRobot SEN0466 (0x74, 9-byte framed CO sensor)

**Life-safety warning:** A DIY carbon monoxide sensor (such as the DFRobot SEN0466) does NOT replace a certified carbon monoxide alarm. Never rely on a home-built monitor for life safety.

```js
const csum = (f) => ((~(f.slice(1, 8).reduce((s, b) => s + b, 0) & 0xff) + 1) & 0xff);

export const inputs = {
  co: { name: 'CO', min: 0, max: 1000, step: 1, start: 0, unit: 'ppm' },
};

export default function ({ values }) {
  let reply = new Uint8Array(9);
  return {
    write(bytes) {
      const frame = bytes[0] === 0x00 && bytes.length >= 10 ? bytes.subarray(1, 10) : bytes;
      if (frame.length < 9 || frame[0] !== 0xff || frame[8] !== csum(frame)) return;
      const cmd = frame[2];
      const out = new Uint8Array(9);
      out[0] = 0xff;
      out[1] = cmd;
      if (cmd === 0x86 || cmd === 0x87) {
        const raw = Math.round(values.co * 10); // 0.1 ppm resolution
        out[2] = (raw >> 8) & 0xff;
        out[3] = raw & 0xff;
        out[4] = 0x04; // CO gas type
        out[5] = 0x01; // 1 decimal place
      } else if (cmd === 0x78) {
        out[2] = 0x01;
      }
      out[8] = csum(out);
      reply = out;
    },
    read() { return reply; },
  };
}
```

### Power budget and battery life in wiring.json

Keep `ma` as each part's peak current so supply-pin safety checks stay accurate. To estimate average draw and battery runtime,
add optional `avg_ma`, `sleep_ma` and `duty` (0 to 1, default 1) on any part, plus a top-level `battery` object
(`{"mah": 2000, "efficiency": 0.85}`): `run("wiring")` returns `power` with per-part effective average current
(`duty * avg_ma + (1 - duty) * sleep_ma`), `total_avg_ma`, `estimated_hours`, and `estimated_days`. Real battery life also
depends on temperature, regulator quiescent draw, and battery discharge curve.
