// A build guide that was saved as one file, as somebody sees it who opens it: the 3D view and the guide of Hardwire, without Hardwire. pack.js puts it together, and packed.js gives it what is in the file.
import { mountBuildGuide } from '../build_guide.js';
import { Desk, mountWiring3D } from '../workbench3d.js';
import { copyButton, h, iconButton, openDialog, segmented } from './dom.js';
import { icon } from './icons.js';
import { guide } from './packed.js';
import { set, state } from './store.js';

const { wiring, review, firmware = [], schematic = [], measured = {} } = guide;
const plan = { ...wiring, parts: wiring.parts.map((part) => (measured[part.id] ? { ...part, model_mm: measured[part.id] } : part)) };
const files = [...firmware, ...schematic];
const HOME = 'https://github.com/Keven-Crick/hardwire';

const TABS = [['wiring', '3D'], ['guide', 'Guide'], ...(files.length ? [['files', 'Files']] : [])];
const panes = Object.fromEntries(TABS.map(([id, name]) => [id, h('section.viewer-pane', { 'aria-label': name, dataset: { pane: id } })]));
const views = {};
const wide = matchMedia('(min-width: 900px)'); // then the 3D view stands beside the others all the time
let open = 'guide';

function show(tab) {
  open = tab;
  tabs.select(tab);
  for (const [id, pane] of Object.entries(panes)) pane.toggleAttribute('data-open', id === 'wiring' ? wide.matches || tab === id : id === (wide.matches && tab === 'wiring' ? 'guide' : tab));
  views.wiring?.show(!document.hidden && panes.wiring.hasAttribute('data-open'));
}

const tabs = segmented('View', TABS, show);

// What is picked in one of the two lights up in the other
const hostFor = (id) => ({
  live: () => null, // no virtual board runs in here
  select: (item) => views[id === 'wiring' ? 'guide' : 'wiring']?.highlight(item),
  open: (tab, item) => {
    show(tab);
    if (item) views[tab]?.reveal(item);
  },
});

function save(name, text) {
  const href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  h('a', { href, download: name.split('/').at(-1) }).click();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}

const about = () => openDialog('small', 'About this file', (sheet) => sheet.append(h(
  'div.sheet-body.stacked.viewer-about',
  h('p', `It was saved from Hardwire ${guide.made_with}, a free workbench for microcontroller boards. It works without the Internet and sends nothing anywhere.`),
  h('p', 'To change the build or to go on with it, open Hardwire and drop this file on 3D Wiring.'),
  h('p', h('a', { href: HOME, target: '_blank', rel: 'noopener noreferrer' }, HOME.slice(8))),
  h('details', h('summary', 'Licences'), h('pre', document.getElementById('licences').textContent)),
)));

const bar = h(
  'header.viewer-bar',
  h('strong.clip', plan.title ?? 'Build guide'),
  tabs,
  iconButton('info', 'About this file', about),
);
document.getElementById('viewer').append(bar, h('div.viewer-panes', Object.values(panes)));

set({ settings: { ...state.settings, bench: guide.bench ?? {} } }); // the case is as it was for whoever saved it
const shown = { session: { id: guide.id }, wiring: plan, problems: review.problems, path: `shared ${guide.id}` };
const paper = h('div.module');
panes.guide.append(paper);
views.guide = mountBuildGuide(paper, hostFor('guide'));
views.guide.set(shown);
views.guide.show(true);
panes.files?.append(...files.map(({ name, text }) => h('article', h('header', h('h2.mono.clip', name), copyButton(() => text, `Copy ${name}`), iconButton('download', `Save ${name}`, () => save(name, text))), h('pre', h('code', text)))));
show('guide');
document.documentElement.classList.add('is-live'); // from here on the plain guide further down in the file isn't needed

Promise.allSettled([
  new Promise((done) => document.addEventListener('DOMContentLoaded', done)), // the picture for a browser without 3D stands further down in the file
  ...['500 12px Inter', '500 12px "JetBrains Mono"'].map((font) => document.fonts.load(font)), // what is printed on the parts is drawn only once
]).then(() => {
  const desk = h('div.module');
  panes.wiring.append(desk);
  views.wiring = mountWiring3D(desk, hostFor('wiring'));
  if (views.wiring instanceof Desk) {
    views.wiring.set(shown);
    show(open);
  } else {
    const picture = document.querySelector('.paper img');
    if (picture) desk.replaceChildren(h('figure.viewer-still', picture, h('figcaption', icon('info', 14), 'This browser can\u2019t show 3D, so here is a picture of it. The guide has every wire as a list.')));
  }
});

for (const source of [wide, document]) source.addEventListener(source === wide ? 'change' : 'visibilitychange', () => show(open));
