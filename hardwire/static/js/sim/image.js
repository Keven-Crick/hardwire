// Turns a firmware file into the bytes that go into flash, and refuses one that is for another chip.

const UF2_MAGIC = [0x0a324655, 0x9e5d5157, 0x0ab16f30];

export function readImage(name, bytes, bench) {
  const format = name.match(/\.(uf2|hex|ihex|bin)$/i)?.[1].toLowerCase();
  if (!format) throw new Error(`${name} isn't a firmware image. The ${bench.name} takes ${bench.files.join(', ')}.`);
  if (format === 'bin') return bytes;
  if (format === 'uf2') {
    if (!bench.families) throw new Error(`${name} is a UF2 file. The ${bench.name} takes ${bench.files.join(' or ')}.`);
    return readUf2(bytes, bench);
  }
  const { base, data } = readHex(new TextDecoder().decode(bytes));
  const { base: from = 0, flash } = bench;
  if (base < from || base >= from + flash) throw new Error(`${name} is for another chip: its first address is 0x${base.toString(16)}. This board has an ${bench.chip}.`);
  return place([[base - from, data]]);
}

function readUf2(bytes, { base, chip, families, flash, name }) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks = [];
  let other = 0; // one file can hold programs for several chips
  for (let at = 0; at + 512 <= bytes.length; at += 512) {
    const word = (i) => view.getUint32(at + i, true);
    const [flags, address, count, family] = [word(8), word(12), word(16), word(28)];
    if (word(0) !== UF2_MAGIC[0] || word(4) !== UF2_MAGIC[1] || word(508) !== UF2_MAGIC[2] || count > 476) throw new Error('This UF2 file is damaged.');
    if (flags & 1) continue; // not meant for flash
    if (flags & 0x2000 && !families.includes(family)) {
      other = family;
      continue;
    }
    if (address < base || address >= base + flash) throw new Error(`This UF2 has data for the address 0x${address.toString(16)}, where the ${name} has no flash.`);
    blocks.push([address - base, bytes.subarray(at + 32, at + 32 + count)]);
  }
  if (!blocks.length) throw new Error(other ? `This UF2 is for another chip (family 0x${other.toString(16)}). The ${name} has an ${chip}.` : 'This UF2 file holds no data.');
  return place(blocks);
}

function readHex(text) {
  const blocks = [];
  let upper = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(':')) continue;
    const row = Uint8Array.from(line.slice(1).match(/../g) ?? [], (pair) => parseInt(pair, 16));
    if (row.length < 5 || row.length !== row[0] + 5 || row.reduce((a, b) => a + b, 0) & 0xff) throw new Error('This HEX file is damaged: a line fails its checksum.');
    const data = row.subarray(4, -1);
    if (row[3] === 0) blocks.push([upper + ((row[1] << 8) | row[2]), data]);
    else if (row[3] === 2) upper = ((data[0] << 8) | data[1]) * 16;
    else if (row[3] === 4) upper = ((data[0] << 8) | data[1]) * 65536;
  }
  if (!blocks.length) throw new Error('This HEX file holds no data.');
  const base = blocks.reduce((low, [at]) => Math.min(low, at), Infinity);
  return { base, data: place(blocks.map(([at, data]) => [at - base, data])) };
}

// Lays blocks out in one array. Gaps read as erased flash.
function place(blocks) {
  const size = blocks.reduce((end, [at, data]) => Math.max(end, at + data.length), 0);
  if (size > 0x1000000) throw new Error('This image is larger than any supported flash.');
  const out = new Uint8Array(size).fill(0xff);
  for (const [at, data] of blocks) out.set(data, at);
  return out;
}
