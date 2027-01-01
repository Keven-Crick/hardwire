// The buses between a chip and its parts. A part gets whole bytes or whole blocks, whichever way the chip sends them: with a unit made
// for that bus, or with pins that the program moves by hand.
//
// The far ends of the wires are those of board.js. The last argument of each call is the part, an object with the methods named there.
//
// An engine overrides hardSpi(), hardI2c() and so on, and keeps the port that it gets. When its unit begins to send, it hands the data to
// the ports on its pins and then lets the time pass that the wire would take. CS and DC have to be at their level by then, also when the
// unit moves CS by itself. What an engine doesn't have, it leaves out: pins moved by hand always work.
//
// Every engine also has later(ns, fn), which calls fn once that much time of the chip has passed. Parts use it for what they do by themselves.

export class Buses {
  hardI2c() {}
  hardSpi() {}
  hardParallel() {}
  hardI2s() {}
  hardPdm() {}

  // ---- I2C ---------------------------------------------------------------------------------

  // part: address, start(isRead), write(byte), read() -> byte, stop(). All but address and write are optional. A repeated start is another start.
  // An engine gets { address, start, write, read, stop } on its pins, and calls the four in the same way. Some parts change their address when they
  // are reset, so it asks for it each time.
  i2c(sda, scl, part) {
    const wires = [this.end(sda), this.end(scl)];
    const port = {
      // A wire that stays low carries nothing, because something holds it there or nothing pulls it up. Then nobody answers the unit of the chip, which lets go of both wires before it begins. What a
      // program does by hand goes over the wires themselves, see below.
      get address() {
        return wires.some(({ line }) => line === false) ? null : part.address;
      },
      start: (isRead) => part.start?.(isRead),
      write: (byte) => part.write(byte),
      read: () => part.read?.() ?? 0xff,
      stop: () => part.stop?.(),
    };
    this.hardI2c({ SDA: sda, SCL: scl }, port);
    let mine = null; // null until the address byte has come
    let isRead = false;
    twoWire(this, scl, sda, {
      start: () => (mine = null),
      byte: (value) => {
        if (mine === null) {
          mine = value >> 1 === part.address;
          isRead = mine && !!(value & 1);
          if (mine) port.start(isRead);
        } else if (mine) port.write(value);
        return mine;
      },
      reply: () => (isRead ? port.read() : null),
      stop: () => mine && port.stop(),
    });
  }

  // ---- SPI, with one, two or four data lines -------------------------------------------------

  // pins: { SCK, MOSI, MISO, CS }, and for four lines { D2, D3 }, where MOSI is D0 and MISO is D1. A part that answers on the wire on which it
  // listens has the same pin for MOSI and MISO.
  // part: write(byte, lines). Optional: block(bytes, lines) for many at once, read() -> the byte that it sends while the next one comes in, or
  // null, select(isOn) when CS changes, lines: how many of them it listens on now.
  //
  // An engine gets { exchange(value, bits = 8, lines = 1) -> what the part sent meanwhile, block(bytes, lines = 1), speaks }. block is for data that
  // nobody wants an answer to. Its array only has to stay as it is during the call. speaks: whether the part would answer the next byte. One that has
  // `answer` only does so while that isn't null.
  spi(pins, part) {
    const { SCK, MOSI, MISO, CS = 'GND' } = pins;
    const select = this.end(CS);
    const data = [MOSI, MISO, pins.D2, pins.D3].map((name) => this.end(name));
    let have = 0; // bits of the byte that is coming in
    let value = 0;

    const take = (bits, count, lines) => {
      value = (value << count) | bits;
      have += count;
      if (have < 8) return;
      have -= 8;
      part.write((value >> have) & 0xff, lines);
      value &= (1 << have) - 1;
    };
    const exchange = (sent, bits = 8, lines = 1) => {
      if (select.line === true) return 0;
      if (bits > 8) return (exchange(sent >> 8, bits - 8, lines) << 8) | exchange(sent, 8, lines);
      if (bits < 8) return take(sent & ((1 << bits) - 1), bits, lines), 0;
      const answer = part.read?.() ?? 0;
      part.write(sent & 0xff, lines);
      return answer;
    };
    const block = (bytes, lines = 1) => {
      if (select.line === true) return;
      if (part.block) part.block(bytes, lines);
      else for (const byte of bytes) exchange(byte, 8, lines);
    };
    this.hardSpi(pins, {
      exchange,
      block,
      get speaks() {
        return select.line !== true && !!part.read && part.answer !== null;
      },
    });

    // By hand. Data counts when the clock rises. The part puts its next bit on the wire when it falls, and the first one when it is selected.
    let answer = null;
    const put = () => {
      if (!part.read || !MISO || (part.lines ?? 1) > 1) return;
      if (!have) answer = part.read();
      this.drive(MISO, answer === null ? null : !!((answer >> (7 - have)) & 1));
    };
    this.watch(CS, (level) => {
      have = value = 0;
      part.select?.(!level);
      if (level && part.read) this.drive(MISO, null);
      else if (!level && !this.level(SCK)) put();
    });
    if (select.line === false) part.select?.(true);
    this.watch(SCK, (level) => {
      if (select.line === true) return;
      if (!level) return put();
      const lines = part.lines ?? 1;
      let bits = 0;
      for (let i = 0; i < lines; i++) bits |= data[i].line << i;
      take(bits, lines, lines);
    });
  }

  // ---- 8 or 16 lines side by side (8080) -------------------------------------------------------

  // pins: { WR, CS, D: [D0, D1, ...] }. part: write(byte), and optional block(bytes). 16 lines carry two bytes at a time, the high one first.
  // An engine gets { write(byte), block(bytes) }.
  parallel(pins, part) {
    const select = this.end(pins.CS ?? 'GND');
    const data = pins.D.map((name) => this.end(name));
    const block = (bytes) => {
      if (select.line === true) return;
      if (part.block) part.block(bytes);
      else for (const byte of bytes) part.write(byte);
    };
    this.hardParallel(pins, { block, write: (byte) => select.line !== true && part.write(byte) });
    this.watch(pins.WR, (level) => {
      if (!level || select.line === true) return;
      let value = 0;
      for (let i = 0; i < data.length; i++) value |= data[i].line << i;
      if (data.length > 8) part.write(value >> 8);
      part.write(value & 0xff);
    });
  }

  // ---- Sound ---------------------------------------------------------------------------------

  // I2S. pins: { BCLK, WS, DATA }. Samples are an Int16Array or an Int32Array, left and right in turn, each as large as its type allows.
  // A loudspeaker has play(samples, rate). A microphone has side, 0 for left, and record(samples, rate), which puts that side into the array and leaves
  // the other one as it is.
  // An engine gets { play, record }, of which only one is there. Some milliseconds at a time are best. If it has only the wires, but knows what is on them, it
  // can take wire(clock, ws, data, ns) instead: what the part does when the clock changes. For a microphone that returns what it puts on its data wire then,
  // null if it lets go of it, or undefined if nothing changes there.
  i2s(pins, part) {
    const wire = part.play ? listener(part) : speaker(part);
    this.hardI2s(pins, { ...(part.play && { play: (samples, rate) => part.play(samples, rate) }), ...(part.record && { record: (samples, rate) => part.record(samples, rate) }), wire });
    const [ws, data] = [this.end(pins.WS), this.end(pins.DATA)];
    this.watch(pins.BCLK, (clock, now) => {
      const level = wire(clock, ws.line, data.line, now);
      if (level !== undefined) this.drive(pins.DATA, level);
    });
  }

  // PDM: a microphone with two wires. pins: { CLK, DATA }. part: record(samples, rate) as above, and bit(ns) -> the next bit of the stream, for
  // programs that filter it themselves. An engine with a filter of its own gets { record }.
  pdm(pins, part) {
    this.hardPdm(pins, { record: (samples, rate) => part.record(samples, rate) });
    this.watch(pins.CLK, (level, now) => level === !!part.side && this.drive(pins.DATA, part.bit(now)));
  }
}

// A loudspeaker with I2S: a word begins one clock after WS changes. Low is left.
function listener(part) {
  const samples = new Int32Array(512);
  let [before, side, bits, value, at, since] = [null, null, 0, 0, 0, 0];
  return (clock, ws, data, now) => {
    if (clock === before) return;
    before = clock;
    if (!clock) return;
    if (bits < 32) value |= data << (31 - bits);
    bits++;
    if (+ws === side) return;
    if (side !== null) samples[at + side] = value; // the last bit of a word comes with the change
    if (side) {
      if (at === 0) since = now;
      at += 2;
      if (at === samples.length) {
        part.play(samples, Math.round((1e9 * (at / 2 - 1)) / (now - since)));
        at = 0;
      }
    }
    [side, bits, value] = [+ws, 0, 0];
  };
}

// A microphone with I2S looks at WS when the clock rises, and changes its bit when it falls. Its word has 24 bits. After that it lets go of the wire.
function speaker(part) {
  const pair = new Int32Array(2);
  let [before, side, bit, since, rate] = [null, null, 32, 0, 16000];
  return (clock, ws, data, now) => {
    if (clock === before) return undefined;
    before = clock;
    if (!clock) {
      const n = bit++;
      return part.side !== +side || n > 24 ? undefined : n < 24 ? !!((pair[+side] >> (31 - n)) & 1) : null;
    }
    if (ws === side) return undefined;
    [side, bit] = [ws, 0];
    if (side) return undefined;
    if (since) rate = 1e9 / (now - since);
    since = now;
    part.record(pair, rate);
    return undefined;
  };
}

// A clock wire and a data wire, as in I2C: data falling while the clock is high starts, data rising ends, and after eight bits the listener
// pulls the data wire low to say it got them. byte(value) returns whether it did. After that, reply() is asked for a byte to send. null means that it
// goes on listening.
export function twoWire(board, clock, data, { start, byte, reply, stop, lowFirst = false }) {
  let bits = -1; // -1: nothing going on
  let value = 0;
  let sent = null; // the byte that the part is sending, or null while it listens
  let more = true; // the other side wants the next one
  let holds = false; // is it this part that pulls the data wire low. Others share the wire, and only the one that holds it may let go
  const hold = (isLow) => {
    if (isLow === holds) return;
    holds = isLow;
    board.drive(data, isLow ? false : null);
  };
  const put = () => hold(!((sent >> (7 - bits)) & 1));
  board.watch(data, (level) => {
    if (!board.level(clock)) return;
    if (!level) {
      bits = value = 0;
      sent = null;
      start?.();
    } else if (bits >= 0) {
      bits = -1;
      stop?.();
    }
  });
  board.watch(clock, (level) => {
    if (bits < 0) return;
    if (level) {
      if (bits === 8) more = !board.level(data);
      else if (sent === null) value = lowFirst ? value | (board.level(data) << bits) : (value << 1) | board.level(data);
      bits++;
    } else if (bits === 8) {
      hold(sent === null && byte(value));
    } else if (bits === 9) {
      bits = value = 0;
      sent = more ? (reply?.() ?? null) : null;
      if (sent === null) hold(false);
      else put();
    } else if (sent !== null) put();
  });
}
