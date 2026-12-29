import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partsOf } from '../hardwire/static/js/plan.js';
import { BENCHES } from '../hardwire/static/js/sim/bench.js';
import { readImage } from '../hardwire/static/js/sim/image.js';

const file = (url) => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const planOf = (demo) => JSON.parse(file(demo.plan));
// Browser worker protocol on Node; use real MessageChannel dispatch and real Uno firmware.
globalThis.onmessage = null;
const demo = BENCHES.uno.demos[0];
const bench = BENCHES.uno;
const files = Object.fromEntries(Object.entries(bench.engine ?? {}).map(([k,url])=>[k,file(url)]));
const parts = partsOf(planOf(demo),'uno').parts;
const image = readImage(demo.name,file(demo.url),bench);
const send = data => globalThis.onmessage({data});
globalThis.postMessage = data => {
  if (data.t === 'fault') throw new Error(data.message);
  if (data.t !== 'logic') return;
  if (data.id === 1) {
    assert.equal(data.result.events[1].address,60);
    assert.equal(data.result.events[1].ack,'ACK');
    console.log('ok   worker summary', JSON.stringify(data.result.events.slice(0,2)));
    send({op:'logic',id:2,options:{channels:['D9'],window_ms:50},waveform:true});
  } else {
    assert.ok(data.result.times.length > 40 && data.result.masks instanceof Uint8Array);
    console.log('ok   worker waveform', data.result.times.length, 'states');
    process.exit(0);
  }
};
await import('../hardwire/static/js/sim/worker.js');
send({op:'load',bench:'uno',parts,image,files,world:{knob:50,temp:23.4},driven:new Map(),life:1});
send({op:'run'});
send({op:'logic',id:1,options:{decode:'i2c',window_ms:3}});
