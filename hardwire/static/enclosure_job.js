// The printed case for an agent: its file, and what there is to say about it. The shape comes from enclosure.js, so an agent gets the case that the user sees in the 3D view. And what such a case needs, for the
// shopping list in the build guide.
// Nobody looks at it here, so it needs no page. enclosure_cli.mjs calls this in Node.js, and enclosure_worker.js in a worker of the page, for a computer without Node.js.

// As much of a page as the models of the parts need. Neither of the two has one
const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
globalThis.document = { createElement: () => ({ getContext: () => ink }) };
const [{ Model }, { checked, extrasOf, fit, given, gramsOf, partsInside, printFile, wishes }, { turned }, { surfaceIn }] = await Promise.all(['parts3d', 'enclosure', 'netlist', 'solid'].map((name) => import(`./${name}.js`)));

// plan: with nothing left open. bench: what the user has, see bench.js. base, lid: the .stl files of a case that an agent has drawn, each as an ArrayBuffer. more: those of its other pieces, by name
function make({ plan, bench, base, lid, more = {} }) {
  const parts = partsInside(plan);
  if (!parts.length) throw new Error('No part of this plan goes into a case');
  const shapes = parts.map((part) => new Model(part, false, true).shape);
  return base ? given(shapes, plan.enclosure, { base: surfaceIn(base), lid: lid && surfaceIn(lid), more: Object.fromEntries(Object.entries(more).map(([name, file]) => [name, surfaceIn(file)])) }) : fit(shapes, { ...wishes(plan), bench });
}

export const extrasFor = (job) => extrasOf(job.plan, make(job), job.bench);

// format: '3mf' or 'stl' -> { file: Uint8Array, about: what the verb wiring returns as enclosure }
export function caseFor({ format, ...job }) {
  const made = make(job);
  const { plan, bench } = job;

  // Where the middle of each thing is, counted like `at` in the plan, and how high its underside lies
  const { room: [w, d], size: [width, depth, height], screws, turn } = made;
  const mm = (n) => +n.toFixed(2);
  const at = (x, y, z) => [...turned([x - w / 2, y - d / 2], turn), z].map(mm);
  const named = Map.groupBy(made.rooms.filter(({ id, field }) => id && field), ({ id }) => id); // of slots in a wall each has a box of its own
  const middle = (boxes) => {
    const [low, high] = [Math.min, Math.max].map((most) => (k) => most(...boxes.map(({ box }) => box[k])));
    return at((low(0) + high(2)) / 2, (low(1) + high(3)) / 2, low(4));
  };
  return {
    file: new Uint8Array(printFile(made, plan.title ?? 'Build', 'both', format, bench.bed_mm)),
    about: {
      size: (turn % 180 ? [depth, width, height] : [width, depth, height]).map(mm), // as you see it
      ...(turn && { turned: 360 - turn }), // but that is how it lies in the file
      ...(screws && {
        places: Object.fromEntries([...[...made.places].map(([id, p]) => [id, at(p.x, p.y, p.z)]), ...[...named].map(([id, boxes]) => [id, middle(boxes)])]),
        screws: { count: screws.at.length, thread: screws.thread, head: screws.heads, length: screws.long, insert: screws.insert, insert_width: screws.wide, sunk: mm(screws.sunk) },
      }),
      grams: Math.ceil(gramsOf(made, bench.filament)), filament: bench.filament ?? 'PLA', ...checked(made, bench.bed_mm),
    },
  };
}
