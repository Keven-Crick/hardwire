// Independent reader of the emitted KiCad subset. Recover connectivity from geometry, not export internals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { base, Circuit, nameOf, places, sizeNamed } from '../hardwire/static/netlist.js';
import { exportKiCad } from '../hardwire/static/kicad.js';

function read(text) {
  const stack = [[]];
  const lexer = /\s+|[()]|"(?:[^"\\\x00-\x1f]|\\["\\nrt])*"|[^\s()"\\\x00-\x1f]+/uy;
  for (let pos = 0; pos < text.length;) {
    const match = lexer.exec(text);
    assert(match, `bad token at ${pos}`);
    pos = lexer.lastIndex;
    const t = match[0];
    if (t === '(') stack.push([]);
    else if (t === ')') {
      const form = stack.pop();
      assert(stack.length && typeof form[0] === 'string');
      stack.at(-1).push(form);
    } else if (t.trim()) {
      assert(stack.length > 1);
      stack.at(-1).push(t.startsWith('"') ? JSON.parse(t) : t);
    }
  }
  assert.equal(stack.length,1);
  assert.equal(stack[0].length,1);
  return stack[0][0];
}
const many = (a,k) => a.filter(e=>Array.isArray(e) && e[0] === k);
function one(a,k) {
  const matches = many(a,k);
  assert.equal(matches.length,1,`${a[0]} must have one ${k}`);
  return matches[0];
}
const val = (a,k) => one(a,k)[1];
function put(map,k,v) { assert(!map.has(k), `duplicate ${k}`); map.set(k,v); }
const pair = a => a.slice(1,3).map(s=>{ assert(Number.isFinite(+s)); return Math.round(1000*Number(s)); });
const coord = a => pair(one(a,'at')).join();
const group = a => [...a].sort().join(' ');
const partition = groups => [...groups.values()].map(group).sort();
const byRole = {power_in:'ground power',power_out:'supply',bidirectional:'io i2c-sda i2c-scl',
  input:'in uart-rx spi-sck spi-mosi spi-cs i2s-sck i2s-ws',output:'analog out uart-tx',
  tri_state:'spi-miso', passive:'contact anode cathode',no_connect:'none'};

function verify(plan, sch, net, native = false) {
  const s = read(sch), n = read(net);
  assert.equal(s[0],'kicad_sch'); assert.equal(val(s,'version'),'20231120');
  assert.equal(n[0],'export'); assert.equal(val(n,'version'),'E');
  assert.equal(val(one(s,'title_block'),'title'),plan.title ?? 'Hardwire');
  if (!native) assert.equal(val(one(one(one(n,'design'),'sheet'),'title_block'),'title'),plan.title ?? 'Hardwire');
  const ids = new Map();
  function walk(a) {
    if (a[0]==='uuid') {
      assert.match(a[1],/^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-a[\da-f]{3}-[\da-f]{12}$/);
      put(ids,a[1],1);
    }
    a.filter(Array.isArray).forEach(walk);
  }
  walk(s);
  const circuit = new Circuit(plan), refs = new Map(), components = new Map(), pads = new Map(), expected = new Map();
  const libs = new Map(), anchors = new Map(), boxes = [], power = new Map(), labels = new Map(), nc = new Map();
  const paper = one(s,'paper');
  for (const lib of many(one(s,'lib_symbols'),'symbol')) put(libs,lib[1],lib);
  for (const item of many(s,'symbol')) {
    const lib = libs.get(val(item,'lib_id')), fields = new Map();
    for (const p of many(item,'property')) put(fields,p[1],p[2]);
    const ref = fields.get('Reference'), value = fields.get('Value');
    put(refs,ref,item);
    const inst = one(one(one(item,'instances'),'project'),'path');
    assert.equal(inst[1],'/'+val(s,'uuid')); assert.equal(val(inst,'reference'),ref);
    const [x,y] = pair(one(item,'at'));
    assert.equal(one(item,'at')[3],'0');
    const children = many(lib,'symbol'), terminals = children.flatMap(l=>many(l,'pin'));
    assert.deepEqual(many(item,'pin').map(a=>a[1]).sort(),terminals.map(p=>val(p,'number')).sort());
    if (ref.startsWith('#')) {
      one(lib,'power'); assert.equal(terminals.length,1);
      assert.equal(terminals[0][1],value === 'PWR_FLAG' ? 'power_out' : 'power_in');
      put(power,coord(item),value);
      continue;
    }
    assert.match(ref,/^[A-Z]+[1-9]\d*$/);
    const rect = one(children[0],'rectangle'), [l,t] = pair(one(rect,'start')), [r,b] = pair(one(rect,'end'));
    const box = [x+l,y-t,x+r,y-b];
    assert(box[0]>0 && box[1]>0 && box[2]<paper[2]*1000 && box[3]<paper[3]*1000);
    for (const [x1,y1,x2,y2] of boxes) assert(box[0]>x2 || box[2]<x1 || box[1]>y2 || box[3]<y1,'overlap');
    boxes.push(box);
    const id = fields.get('Hardwire'), {part,roles,type} = circuit.parts.get(id);
    put(components,id,ref);
    assert.equal(fields.get('Type'),part.type);
    const printed = (type.kind==='small' || type.settings?.size?.includes(type.chip)) && /^\S+$/.test(part.size ?? '') && sizeNamed(part); // a transistor says 2N3904, an op-amp TL072, and one of the kind NPN EBC its name
    assert.equal(value,part.value ?? (part.volts ? part.volts+'V' : printed || nameOf(part)));
    for (const k in type.settings) if (part[k]!=null && k!=='value') assert.equal(fields.get(k),String(part[k]));
    const spots = places(part), sources = new Set();
    assert.equal(terminals.length,spots.length);
    terminals.forEach((pin,i)=>{
      const num = val(pin,'number'), name = val(pin,'name'), addr = ref+':'+num;
      const half = Math.ceil(spots.length/2);
      const reverse = type.dip || ['pico','pico-w','pico2','pico2-w'].includes(part.type);
      const across = part.type.startsWith('raspberry-pi-'); // 1 and 2 are beside each other
      assert.equal(+num,across ? 2*(i%half)+1+(i>=half) : reverse && i>=half ? spots.length+half-i : i+1);
      assert.equal(name,base(spots[i].pin));
      const role = roles.get(name), node = `${id}:${name}`;
      if (role==='supply' && sources.has(name)) assert.equal(pin[1],'passive');
      else assert(byRole[pin[1]].split(' ').includes(role),`${role} -> ${pin[1]}`);
      sources.add(name);
      const key = role==='none' ? addr : group(circuit.net(node));
      if (!expected.has(key)) expected.set(key,[]);
      expected.get(key).push(addr);
      put(pads,addr,[name,pin[1],circuit.level(node)?.volts]);
      const [dx,dy] = pair(one(pin,'at'));
      put(anchors,[x+dx,y-dy].join(),addr);
    });
  }
  assert.deepEqual([...components.keys()].sort(),plan.parts.filter(p=>circuit.kind(p.id+':')!=='breadboard').map(p=>p.id).sort());
  for (const a of many(s,'label')) { assert.match(a[1],/^[\w]+$/); put(labels,coord(a),a[1]); }
  for (const a of many(s,'no_connect')) put(nc,coord(a),true);
  const sheet = new Map(), powered = new Set(), flags = new Set(), used = new Set();
  for (const w of many(s,'wire')) {
    const ends = many(one(w,'pts'),'xy').map(pair);
    assert.equal(ends.length,2);
    const [a,b] = ends.map(e=>e.join());
    assert(a!==b && (ends[0][0]===ends[1][0] || ends[0][1]===ends[1][1]));
    if (power.has(a)) {
      if (power.get(a)==='PWR_FLAG') { assert(power.get(b)?.startsWith('GND')); flags.add(power.get(b)); }
      else { assert.equal(power.get(a),labels.get(b)); powered.add(labels.get(b)); labels.delete(b); }
      used.add(a); continue;
    }
    const addr = anchors.get(a), label = labels.get(b);
    assert(addr && label && !nc.has(a),'dangling wire');
    if (!sheet.has(label)) sheet.set(label,[]);
    sheet.get(label).push(addr); anchors.delete(a); labels.delete(b);
  }
  assert.equal(power.size,used.size);
  for (const at of nc.keys()) { const addr=anchors.get(at); assert(addr); put(sheet,'!'+addr,[addr]); anchors.delete(at); }
  assert.equal(anchors.size+labels.size,0);
  const names = new Map();
  for (const [label,ends] of sheet) {
    if (ends.length===1) { assert(label.startsWith('!')); continue; }
    const volts = ends.map(e=>pads.get(e)[2]).find(v=>v!==undefined);
    if (volts!=null) { assert(powered.delete(label)); if (volts===0) assert(flags.delete(label)); }
    names.set(group(ends),volts==null ? '/'+label : label);
  }
  assert.equal(powered.size+flags.size,0);
  assert.deepEqual(partition(sheet),partition(expected));
  const listed = new Set(), netlibs = new Map();
  for (const l of many(one(n,'libparts'),'libpart')) put(netlibs,val(l,'part'),one(l,'pins'));
  for (const comp of many(one(n,'components'),'comp')) {
    const ref = val(comp,'ref'), item = refs.get(ref);
    assert(!listed.has(ref)); listed.add(ref);
    assert.equal(val(comp,'tstamps'),val(item,'uuid'));
    const fields = new Map(many(one(comp,'fields'),'field').map(f=>[val(f,'name'),f[2]]));
    for (const [,k,v] of many(item,'property')) if(k!=='Reference') assert.equal(k==='Value'? val(comp,'value') : fields.get(k),v,ref+':'+k);
    const pinlist = many(netlibs.get(val(one(comp,'libsource'),'part')),'pin');
    assert.equal(pinlist.length,many(item,'pin').length);
    for (const p of pinlist) assert.deepEqual([val(p,'name'),val(p,'type')],pads.get(ref+':'+val(p,'num')).slice(0,2));
  }
  assert.deepEqual(listed,new Set(components.values()));
  const result = new Map(), codes = new Map();
  for (const line of many(one(n,'nets'),'net')) {
    const name = val(line,'name'), nodes = many(line,'node');
    put(codes,val(line,'code'),true); assert(nodes.length);
    const addrs = nodes.map(node=>{
      const key = val(node,'ref')+':'+val(node,'pin'), [func,type] = pads.get(key);
      assert.equal(val(node,'pinfunction'),func);
      assert.equal(val(node,'pintype').split('+')[0],type);
      return key;
    });
    if(addrs.length>1) assert.equal(name,names.get(group(addrs)));
    else assert(name.startsWith('unconnected-'));
    put(result,name,addrs);
  }
  assert.deepEqual(partition(result),partition(expected));
  return [components.size,pads.size,result.size];
}

const cases = JSON.parse(process.argv.includes('--stdin') ? fs.readFileSync(0,'utf8') : execFileSync('python3',['-B','tests/test_kicad.py','--fixtures']));
const { KICAD_CLI: cli, SAMPLES: samples } = process.env;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'hw-kicad-'));
let counts=[0,0,0];
try {
  if (cli) console.log(`KiCad ${execFileSync(cli,['version']).toString().trim()}`);
  for (const [key,[plan,raw,issues]] of Object.entries(cases)) {
    const out = exportKiCad(plan,issues);
    assert.deepEqual(out,exportKiCad(structuredClone(plan),issues));
    const sizes = verify(plan,out.schematic,out.netlist);
    assert.deepEqual(out.warnings,issues.map(p=>p.message));
    if (raw.parts.every((p,i)=>p.on === plan.parts[i].on)) { // else only complete() knows the place
      const direct = exportKiCad(raw);
      verify(plan,direct.schematic,direct.netlist);
    }
    if (cli) {
      const file = path.join(tmp,'Hardwire.kicad_sch'), dest = path.join(tmp,'native.net');
      fs.writeFileSync(file,out.schematic);
      execFileSync(cli,['sch','export','netlist','-o',dest,file]);
      verify(plan,out.schematic,fs.readFileSync(dest,'utf8'),true);
    }
    if (samples && ['desk-station','mini-arcade-snake','bridges','pocket-synth'].includes(key)) {
      fs.writeFileSync(path.join(samples,key+'.kicad_sch'),out.schematic);
      fs.writeFileSync(path.join(samples,key+'.net'),out.netlist);
    }
    counts = counts.map((x,i)=>x+sizes[i]);
    console.log(`PASS ${key} components/pads/nets ${sizes.join('/')}`);
  }
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
console.log(`PASS ${Object.keys(cases).length} cases: ${counts.join('/')} components/pads/nets`);

// Mutate real documents; each mutation must change bytes and be rejected by the reader or graph audit.
const [desk] = cases['desk-station'];
const { schematic: s, netlist: n } = exportKiCad(desk);
let rejected = 0;
function reject(name,action,reason) {
  assert.throws(action,reason,name);
  console.log(`REJECT ${++rejected} ${name}`);
}
for (const [why,from,to] of [
  ['extra close',/$/,')'],['extra root',/$/,' (extra 1)'],['missing close',/\)\s*$/,''],
  ['bad escape','Desk','\\zDesk'],['raw control','Desk','\x00Desk'],['wrong version','20231120','20000000'],
  ['wrong root','kicad_sch','board'],['duplicate UUID',/\(uuid "[^"]+"\)([\s\S]*?)\(uuid "[^"]+"\)/,'(uuid "'+val(read(s),'uuid')+'")$1(uuid "'+val(read(s),'uuid')+'")'],
  ['wrong UUID','(uuid "','(uuid "G'],['missing library','(lib_symbols','(libs'],
  ['duplicate reference','"Reference" "U2"','"Reference" "U1"'],['unbound project','(path "/','(path "/a'],
  ['missing pin',/\(pin "1" \(uuid "[^\"]+"\)\)/,''],['wrong type','(pin power_out','(pin input'],
  ['wrong pad','(number "1"','(number "123"'],['wrong name','(name "3V3"','(name "5V"'],
  ['open wire',/\(wire .*?\(uuid "[^"]+"\)\)/,''],['diagonal',/\(xy [\d.]+ [\d.]+\)/g,'(xy 1 2)'],
  ['dangling net',/\(label "N\w+"/,'(label "UNMATCHED"'],['missing NC','(no_connect (at','(gap (at'],
  ['power flag removed','(power)','(other)'],['wrong address','"address" "0x3C"','"address" "0x3D"'],
  ['clipped page','(paper "User" 297','(paper "User" 2'],['wrong title','Desk weather','Fake weather'],
]) {
  const bad=s.replace(from,to); assert.notEqual(bad,s,why); reject(why,()=>verify(desk,bad,n));
}
for (const [why,from,to] of [
  ['not E','(version "E"','(version "A"'],['missing net','(net (code','(lost (code'],
  ['duplicate code','(code "2"','(code "1"'],['orphan node','(node (ref "U1"','(node (ref "ZZ9"'],
  ['wrong node pin','(pin "1")','(pin "999")'],['wrong function','(pinfunction "','(pinfunction "?'],
  ['spoiled value','(value "','(value "?'],['missing library pin','(pin (num','(lost (num'],
  ['invalid net name','(name "/N','(name "/XXX'],['missing component','(comp (ref','(lost (ref'],
]) {
  const bad=n.replace(from,to); assert.notEqual(bad,n,why); reject(why,()=>verify(desk,s,bad));
}
for (const [why,change,reason] of [
  ['overvoltage',p=>p.wires.push({from:'mcu:5V',to:'bb:tp'}),/short circuit/],
  ['short through rail',p=>p.wires.push({from:'bb:tn',to:'bb:tp'}),/short circuit/],
  ['bad contact',p=>p.wires[0].to='bb:tp.90',/unknown pad/],
  ['missing endpoint',p=>p.wires[0].to='bb:999t',/unknown pin/],
  ['duplicate ID',p=>p.parts[0].id='BB',/duplicate/],
  ['duplicate wire',p=>p.wires.push(p.wires[0]),/repeated/],
  ['bad custom',p=>p.parts.push({id:'foo',type:'chip',name:'x',pins:['A in','A out']}),/conflicting/],
  ['occupied hole',p=>p.parts.push({id:'r',type:'resistor',on:'bb:3b.a'}),/occupied/],
  ['lone surrogate',p=>p.title='x\ud800',/invalid text/],
  ['NUL title',p=>p.title='\0',/invalid text/],
]) {
  const p=structuredClone(desk); change(p); reject(why,()=>exportKiCad(p),reason);
}
reject('Hardwire error preserved',()=>exportKiCad(desk,[{level:'error',message:'short circuit at MCU'}]),/short circuit at MCU/);
const unicode = {...desk,title:'測定 💡 "Ω" \\ ") (wire (µ))'};
const safe = exportKiCad(unicode,[{level:'warning',message:'check current'}]);
verify(unicode,safe.schematic,safe.netlist);
assert.deepEqual(safe.warnings,['check current']);
console.log(`PASS ${rejected} fail-closed controls; Unicode, escaping and warning round trip`);
