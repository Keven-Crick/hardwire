// The printed case without a page: node enclosure_cli.mjs JOB.json. wiring.py writes that file and starts this. The shape comes from enclosure.js, so an agent gets the case that the user sees in the 3D view.
//
// JOB: { plan: with nothing left open, bench: what the user has, see bench.js, files: { base, lid } of a case that an agent made, out: where the .3mf or .stl file goes, report: where the answer goes }
import { readFileSync, writeFileSync } from 'node:fs';

if (process.versions.node.split('.')[0] < 22) throw new Error(`The case needs Node.js 22 or newer, and this is ${process.versions.node}`);

// As much of a page as the models of the parts need while nobody looks at them
const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
globalThis.document = { createElement: () => ({ getContext: () => ink }) };
const [{ Model }, { checked, fit, given, gramsOf, partsInside, printFile, wishes }, { turned }, { surfaceIn }] = await Promise.all(['parts3d', 'enclosure', 'netlist', 'solid'].map((name) => import(`./${name}.js`)));

const { plan, bench, files, out, report } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const parts = partsInside(plan);
if (!parts.length) throw new Error('No part of this plan goes into a case');
const shapes = parts.map((part) => new Model(part, false, true).shape);
const surface = (path) => path && surfaceIn(new Uint8Array(readFileSync(path)).buffer);
const made = files.base ? given(shapes, plan.enclosure, { base: surface(files.base), lid: surface(files.lid) }) : fit(shapes, { ...wishes(plan), bench });
writeFileSync(out, new Uint8Array(printFile(made, plan.title ?? 'Build', 'both', out.endsWith('.stl') ? 'stl' : '3mf', bench.bed_mm)));

// Where the middle of each thing is, counted like `at` in the plan, and how high its underside lies
const { room: [w, d], size: [width, depth, height], screws, turn } = made;
const mm = (n) => +n.toFixed(2);
const at = (x, y, z) => [...turned([x - w / 2, y - d / 2], turn), z].map(mm);
const named = Map.groupBy(made.rooms.filter(({ id, field }) => id && field), ({ id }) => id); // of slots in a wall each has a box of its own
const middle = (boxes) => {
  const [low, high] = [Math.min, Math.max].map((most) => (k) => most(...boxes.map(({ box }) => box[k])));
  return at((low(0) + high(2)) / 2, (low(1) + high(3)) / 2, low(4));
};
writeFileSync(report, JSON.stringify({
  size: (turn % 180 ? [depth, width, height] : [width, depth, height]).map(mm), // as you see it
  ...(turn && { turned: 360 - turn }), // but that is how it lies in the file
  ...(screws && {
    places: Object.fromEntries([...[...made.places].map(([id, p]) => [id, at(p.x, p.y, p.z)]), ...[...named].map(([id, boxes]) => [id, middle(boxes)])]),
    screws: { count: screws.at.length, thread: screws.thread, length: screws.long, insert: screws.insert, sunk: mm(screws.sunk) },
  }),
  grams: Math.ceil(gramsOf(made, bench.filament)), filament: bench.filament ?? 'PLA', ...checked(made, bench.bed_mm),
}));
