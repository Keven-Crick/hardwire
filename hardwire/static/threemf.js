// A 3MF file for a slicer: a ZIP with the bodies as XML. Other than an STL file it says that its numbers are mm, and each body is an object of its own with a name, so a slicer
// shows base and lid as two things that can be moved, cut or left out. Nothing in here needs a page.
import { placer } from './solid.js';

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

// ---- ZIP -----------------------------------------------------------------------------------

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

// The checksum that ZIP, PNG and Ethernet use (IEEE 802.3)
export function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ CRC[(crc ^ byte) & 255];
  return ~crc >>> 0;
}

// Numbers as bytes, the lowest first: [[number, how many bytes], ...]
const packed = (fields) => Uint8Array.from(fields.flatMap(([n, size]) => Array.from({ length: size }, (_, i) => (n >>> (8 * i)) & 255)));

// files: [[path, text], ...] -> the bytes of a ZIP file. They are stored as they are, so this needs no library. Each stands behind a header of its own, and at the end there is a list of all of them.
export function zip(files) {
  const text = new TextEncoder();
  const [pieces, list] = [[], []];
  let size = 0;
  const put = (...some) => some.forEach((piece) => (pieces.push(piece), (size += piece.length)));
  for (const [path, content] of files) {
    const [name, data] = [text.encode(path), text.encode(content)];
    // Both headers have this: ZIP version 2.0, names in UTF-8, stored, midnight on 1 January 1980, the checksum, the size packed and unpacked, the length of the name, nothing extra. With a fixed time the
    // same case always gives the same file.
    const about = [[20, 2], [0x0800, 2], [0, 2], [0, 2], [0x0021, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
    // In the list it is preceded by the version that made it, and followed by: no comment, first disk, no attributes, and where its own header is.
    list.push(packed([[0x02014b50, 4], [20, 2], ...about, [0, 2], [0, 2], [0, 2], [0, 4], [size, 4]]), name);
    put(packed([[0x04034b50, 4], ...about]), name, data);
  }
  const start = size;
  put(...list);
  put(packed([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size - start, 4], [start, 4], [0, 2]]));
  const file = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    file.set(piece, at);
    at += piece.length;
  }
  return file;
}

// ---- 3MF -----------------------------------------------------------------------------------

// By name, because lib3mf, which many programs read 3MF files with, knows no numbers of characters
const SIGNS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escaped = (text) => text.replace(/[^\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, ' ').replace(/[&<>"]/g, (sign) => SIGNS[sign]);

// bodies: as for stl() in solid.js, each with a name. left, far: where the far left corner of all of them goes on the bed. There x and y are never below 0.
export function threeMf(bodies, title, left, far) {
  const objects = bodies.map((body, i) => {
    const at = placer(body);
    const known = new Map(); // a corner -> its number. A slicer joins faces only by that
    const corner = (k) => {
      const [x, y, z] = at(k);
      const place = [left + x, far + y, z].map((mm, axis) => `${'xyz'[axis]}="${+mm.toFixed(4)}"`).join(' ');
      if (!known.has(place)) known.set(place, known.size);
      return known.get(place);
    };
    const faces = [];
    for (let k = 0; k < body.mesh.length; k += 9) {
      const [a, b, c] = [corner(k), corner(k + 3), corner(k + 6)];
      if (a !== b && b !== c && c !== a) faces.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`); // one without area would be a mistake here
    }
    return `<object id="${i + 1}" name="${escaped(body.name)}" type="model"><mesh>\n<vertices>\n${[...known.keys()].map((place) => `<vertex ${place}/>`).join('\n')}\n</vertices>\n<triangles>\n${faces.join('\n')}\n</triangles>\n</mesh></object>\n`;
  });
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Target="/3D/3dmodel.model" Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`],
    ['3D/3dmodel.model', `${HEAD}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}">\n<metadata name="Title">${escaped(title)}</metadata>\n<metadata name="Application">Hardwire</metadata>\n<resources>\n${objects.join('')}</resources>\n<build>${bodies.map((_, i) => `<item objectid="${i + 1}"/>`).join('')}</build>\n</model>\n`],
  ]);
}
