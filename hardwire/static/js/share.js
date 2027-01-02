// The button Share in the build guide. It asks what else may go into the file, gathers all of it, and saves it. pack.js makes the file, viewer.js shows it to whoever opens it, and hardwire/guide.py reads it back.
import { caseJob, mountBuildGuide } from '../build_guide.js';
import { partsInside } from '../enclosure.js';
import { drawingOf } from '../netlist.js';
import CATALOGUE from '../parts.json.js';
import { mountWiring3D } from '../workbench3d.js';
import { api, download, fileAt, fitCase, ours } from './api.js';
import { attempt, button, bytes, h, notify, openDialog } from './dom.js';
import { pack } from './pack.js';
import { beside, isWritable, tidy } from './paths.js';
import { state } from './store.js';

const KINDS = { glb: 'model/gltf-binary', gltf: 'model/gltf+json', stl: 'model/stl', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2', svg: 'image/svg+xml' };
const kindOf = (path) => KINDS[path.split('.').at(-1).toLowerCase()] ?? 'application/octet-stream';
const asData = (data, path) => `data:${kindOf(path)};base64,${data.toBase64()}`;
const asText = (data) => new TextDecoder().decode(data);
const files = { read: async (path) => asText(await download(ours(path))), load: async (path) => asData(await download(ours(path)), path) };
const QUIET = { live: () => null, casing: 'off' }; // what the 3D view and the guide may use where nobody sees them

// ---- What goes into the file ---------------------------------------------------------------

// The files that a .gltf needs beside it, or a .glb. In that one, 20 bytes come before what it says, and how long that is stands in the middle of them
function neededBy(name, data) {
  try {
    const { buffers = [], images = [] } = JSON.parse(asText(/\.glb$/i.test(name) ? data.subarray(20, 20 + new DataView(data.buffer, data.byteOffset).getUint32(12, true)) : data));
    return [...buffers, ...images].filter(({ uri }) => uri && !/^[a-z]+:/i.test(uri)).map(({ uri }) => beside(name, uri));
  } catch {
    return []; // it is damaged, and the 3D view says so
  }
}

// Every 3D model that the plan names, with the files that it needs beside it: { name: data: address }. One that can't be read stays out, and one with a name that Hardwire wouldn't take back.
async function modelsOf(plan, session) {
  const found = {};
  const take = async (path) => {
    const name = tidy(path);
    if (name in found || !isWritable(name)) return;
    found[name] = null;
    const data = await download(fileAt(session, path)).catch(() => null);
    found[name] = data && asData(data, name);
    if (data && /\.gl(tf|b)$/i.test(name)) await Promise.all(neededBy(name, data).map(take));
  };
  const { base, lid, pieces = {} } = plan.enclosure ?? {};
  await Promise.all([...plan.parts.map(({ model }) => model), base, lid, ...Object.values(pieces).map(({ file }) => file)].filter(Boolean).map(take));
  return Object.fromEntries(Object.entries(found).filter(([, data]) => data));
}

async function picturesOf(plan) {
  const drawings = [...new Set(plan.parts.map(drawingOf).filter(Boolean))];
  const some = await Promise.all(drawings.map(async (path) => [path.split('/').at(-1), await download(path).then((data) => asData(data, path), () => null)]));
  return Object.fromEntries(some.filter(([, data]) => data));
}

// Only what these parts need of the catalogue, and an LED, whose colours the guide always reads
function catalogueOf(plan) {
  const types = {};
  const add = (name) => {
    if (!name || types[name]) return;
    types[name] = CATALOGUE.types[name];
    add(types[name].like);
  };
  ['led', ...plan.parts.map(({ type }) => type)].forEach(add);
  return { types };
}

// The wiring as a picture, for whoever can't see it in 3D: { src, alt }. If this browser can't draw it either, the server does, in 3D or as a diagram. null if that can't, too
async function pictureOf(plan, session) {
  const box = h('div', { style: { position: 'fixed', top: '0', left: '-4000px', width: '1200px', height: '760px' } });
  document.body.append(box);
  const desk = mountWiring3D(box, QUIET);
  try {
    let whole;
    if (desk.photo) {
      desk.set({ session: { id: session }, wiring: plan, path: 'shared' });
      whole = await desk.photo();
    } else {
      const parts = plan.parts.map(({ model_mm, ...part }) => part); // the server measures them itself
      const drawn = await api.drawn(session, { ...plan, parts }).catch(() => null);
      whole = drawn && h('img', { src: `data:image/png;base64,${drawn.png}` });
      if (drawn?.view !== '3d') return whole && { src: whole.src, alt: 'A diagram of the wiring' }; // as it is, so that its letters stay sharp
      await whole.decode();
    }
    const small = h('canvas', { width: 1200, height: Math.round((1200 * whole.height) / whole.width) });
    const ink = small.getContext('2d');
    ink.imageSmoothingQuality = 'high';
    ink.drawImage(whole, 0, 0, small.width, small.height);
    return { src: small.toDataURL('image/jpeg', 0.86), alt: 'The wiring in 3D' };
  } finally {
    desk.dispose();
    box.remove();
  }
}

// The same without the name of the home folder in any text
function discreet(value) {
  const { home } = state;
  if (typeof value === 'string') return home.length > 3 ? value.replaceAll(home, '~') : value;
  if (Array.isArray(value)) return value.map(discreet);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, discreet(one)])) : value;
}

// build: { plan, problems, session }. more: { program, schematic }, the files that the user wants to have in there -> the text of the .html file
export async function makeGuide(build, { program = [], schematic = [] } = {}) {
  const { plan, problems, session } = discreet(build);
  const { nozzle_mm: nozzle, filament } = state.settings.bench;
  const bench = { ...(nozzle && { nozzle_mm: nozzle }), ...(filament && { filament }) }; // the case is made for these. How large the bed is concerns only this printer
  const isCased = partsInside(plan).length > 0;
  const [models, pictures, picture, { extras }] = await Promise.all([modelsOf(plan, session), picturesOf(plan), pictureOf(plan, session), isCased ? fitCase(caseJob(session, plan, bench)) : {}]);

  const box = h('div');
  const paper = mountBuildGuide(box, QUIET);
  paper.set({ session: { id: session }, wiring: plan, problems, path: 'shared' });
  paper.show(true);
  await paper.settled();
  paper.dispose();

  // Not in it: which part of the own ones it is, the JavaScript of a simulated part, and a model that isn't there
  const wiring = { ...plan, parts: plan.parts.map(({ item, sim, model_mm, model, ...part }) => ({ ...part, ...(model && models[tidy(model)] && { model }) })) };
  const mark = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(wiring))));
  const guide = {
    format: 'hardwire-guide',
    version: 1,
    id: mark.slice(0, 8).toHex(), // the ticks of whoever builds it are kept under this name
    made_with: state.version,
    wiring,
    catalog: catalogueOf(plan),
    steps: paper.told,
    bom: paper.lines.map(({ count, name, detail }) => ({ count, name, ...(detail && { detail }) })),
    review: { problems: problems.map(({ field, level, message }) => ({ field, level, message })) },
    ...(program.length && { firmware: program.map(({ name, text }) => ({ name, text })) }),
    ...(schematic.length && { schematic: schematic.map(({ name, text }) => ({ name, text })) }),
    ...(isCased && { case: extras ?? null, bench }),
    measured: Object.fromEntries(plan.parts.filter(({ model, model_mm: size }) => size && models[tidy(model)]).map(({ id, model_mm: size }) => [id, size])),
    assets: { pictures, files: models },
  };

  const body = box.firstChild;
  for (const it of body.querySelectorAll('.guide-trouble li > button')) it.replaceWith(h('p', ...it.childNodes)); // what is wrong there leads to its place in 3D
  for (const it of body.querySelectorAll('button, .meter, .guide-tools, .guide-have, .thumb, .guide-head span:not(.pill)')) it.remove();
  const still = h('main.guide.paper', picture && h('figure', h('img', picture)), body);
  return pack(guide, still.outerHTML, files);
}

// ---- The question --------------------------------------------------------------------------

const nameOf = ({ title }) => `${(title ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'build-guide'}.hardwire.html`;
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

// One kind of file that can go in, with a look at what exactly would
function choice(what, some) {
  const gone = some.filter(({ hidden: lines }) => lines.length);
  const box = h('input.check', { type: 'checkbox' });
  const size = bytes(new Blob(some.map(({ text }) => text)).size);
  const row = h(
    'div.share-more',
    h('label', box, h('span', what, h('small', `${some.length > 3 ? `${some.length} files` : listed(some.map(({ name }) => name))}, ${size}`))),
    gone.length > 0 && h('p.share-gone', `What looks like a password, a key or the name of a Wi-Fi is taken out: ${listed(gone.map(({ name, hidden: lines }) => `${lines.length > 1 ? 'lines' : 'line'} ${listed(lines)} of ${name}`))}. Hardwire can\u2019t know every one, so look through it.`),
    h('details', h('summary', 'Look through it'), some.map(({ name, text }) => [h('h3.mono', name), h('pre', text)])),
  );
  return { row, get files() { return box.checked ? some : []; } };
}

export async function openShare(build) {
  const { program, schematic } = build.session ? await api.sharable(build.session) : { program: [], schematic: [] };
  const more = { program: program.length > 0 && choice('The program', program), schematic: schematic.length > 0 && choice('The schematic', schematic) };
  openDialog('small', 'Share this build', (sheet, close) => {
    const save = async () => {
      go.disabled = true;
      go.lastChild.textContent = 'Making it\u2026';
      try {
        const text = await makeGuide(build, { program: more.program?.files, schematic: more.schematic?.files });
        const file = new Blob([text], { type: 'text/html;charset=utf-8' });
        const [href, name] = [URL.createObjectURL(file), nameOf(build.plan)];
        h('a', { href, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(href), 60000);
        close();
        notify(`Saved ${name}, ${bytes(file.size)}`);
      } finally {
        go.disabled = false;
        go.lastChild.textContent = 'Save the file';
      }
    };
    const go = button('Save the file', () => attempt(save), { kind: 'primary', name: 'download', autofocus: true });
    sheet.append(
      h(
        'div.sheet-body.stacked',
        h('p', 'You get one .html file with the 3D view, every step and the parts list. It opens in any browser, without Hardwire and without the Internet. Whoever has Hardwire can drop it there and go on with the build.'),
        build.plan.unresolved && h('p', 'It also says what nobody has settled yet.'),
        (more.program || more.schematic) && h('h3', 'Put in, too'),
        more.program && more.program.row,
        more.schematic && more.schematic.row,
        h('p.share-not', 'Your inventory, your chats and the names of your folders stay out of it.'),
      ),
      h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost' }), go),
    );
  });
}
