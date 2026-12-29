// Pictures that DMA sends over SPI on the RP2040 and RP2350. rp2350js moves each word of them by itself, which takes longer than a real chip needs. Here
// the display gets all of them at once, and then the time passes that they take on the wire. Only the last few go the ordinary way, so that everything
// ends as it should: first DMA, then SPI, each with its interrupt.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const [RAM, FLASH] = [0x20000000, 0x10000000];
const LAST = 8; // words that go the ordinary way: as many as an SPI unit can hold
const [WORTH, MOST] = [32, 1 << 20]; // words. For fewer, the ordinary way is as good. More are no picture, but a DMA without an end
const READ_GOES_ON = 1 << 4; // a bit of a channel's CTRL: the next word is at the next address
const WRITE_GOES_ON = { rp2040: 1 << 5, rp2350: 1 << 6 };
const LOW_BYTE_FIRST = 1; // transferKind in rp2350js: 16 bits as they are in memory. SPI sends the high byte first

// Each SPI unit gets a method onBlock(bytes) to be set by whoever has the wires, beside onTransmit(word).
export function sendBlocks(mcu) {
  const { channels } = mcu.dma;
  const writeGoesOn = WRITE_GOES_ON[mcu.identifier];
  const units = mcu.spi.map((unit) => ({ unit, port: portOf(mcu, unit), next: null }));
  let wire = new Uint8Array(0); // the bytes in the order in which they are sent

  // The words of a channel from its present address on, as bytes on the wire, or null if they are not in memory.
  const bytesOf = ({ readAddr, dataSize, ctrl, transferKind }, words) => {
    const memory = readAddr >= RAM ? mcu.sram : mcu.flash;
    const from = readAddr >= RAM ? readAddr - RAM : (readAddr - FLASH) & 0xffffff;
    const size = ctrl & READ_GOES_ON ? words * dataSize : dataSize;
    if (readAddr < FLASH || from + size > memory.length) return null;
    const bytes = memory.subarray(from, from + size);
    const isSwapped = transferKind === LOW_BYTE_FIRST;
    if (bytes.length === words * dataSize && !isSwapped) return bytes;
    if (wire.length < words * dataSize) wire = new Uint8Array(words * dataSize);
    if (!(ctrl & READ_GOES_ON)) for (let i = 0; i < words * dataSize; i++) wire[i] = bytes[isSwapped ? 1 - (i & 1) : i % dataSize];
    else for (let i = 0; i < size; i += 2) [wire[i], wire[i + 1]] = [bytes[i + 1], bytes[i]];
    return wire.subarray(0, words * dataSize);
  };

  // The channel that takes away what comes back, if there is one.
  const taker = ({ unit }) => channels.find((channel) => channel.treqValue === unit.dreq.rx && channel.waiting);

  const begin = (channel) => {
    const words = channel.transCount - LAST;
    if (words < WORTH || words > MOST || !channel.dreqCounter || channel.ringMask || channel.ctrl & writeGoesOn) return false;
    const target = units.find(({ unit, port }) => channel.treqValue === unit.dreq.tx && channel.writeAddr === port);
    if (!target) return false;
    const { unit } = target;
    if (channel.dataSize * 8 !== unit.dataBits || !unit.masterMode || !unit.clockFrequency || taker(target)?.ctrl & writeGoesOn) return false;
    if (unit.busy || !unit.txFIFO.empty) {
      target.next = channel; // when that has been sent
      return true;
    }
    const bytes = bytesOf(channel, words);
    if (!bytes) return false;
    unit.onBlock(bytes);
    unit.busy = true;
    channel.block = { target, words };
    channel.transferAlarm.schedule((words * unit.dataBits * 1e9) / unit.clockFrequency);
    return true;
  };

  for (const channel of channels) {
    const schedule = channel.scheduleTransfer.bind(channel);
    const fire = channel.fire.bind(channel);
    channel.block = null; // what is on its way now
    channel.scheduleTransfer = () => begin(channel) || schedule();
    channel.fire = () => {
      const { block } = channel;
      channel.block = null;
      if (!block || channel.transCount !== block.words + LAST) return fire(); // or the program has ended it
      const other = taker(block.target);
      if (other) other.transCount -= Math.min(block.words, other.transCount - 1);
      channel.transCount = LAST;
      if (channel.ctrl & READ_GOES_ON) channel.readAddr += block.words * channel.dataSize;
      block.target.unit.busy = false;
      schedule();
    };
  }

  for (const target of units) {
    const { unit } = target;
    const complete = unit.completeTransmit.bind(unit);
    unit.completeTransmit = (value) => {
      complete(value);
      const { next } = target;
      if (!next || unit.busy || !unit.txFIFO.empty) return;
      target.next = null;
      if (next.waiting) next.scheduleTransfer();
    };
  }
}

// The address of a unit's data register.
function portOf({ peripherals }, unit) {
  return Object.keys(peripherals).find((key) => peripherals[key] === unit) * 0x1000 + 0x08;
}
