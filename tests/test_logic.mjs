import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partsOf } from '../hardwire/static/js/plan.js';
import { Avr } from '../hardwire/static/js/sim/avr.js';
import { BENCHES } from '../hardwire/static/js/sim/bench.js';
import { Esp32 } from '../hardwire/static/js/sim/esp32.js';
import { readImage } from '../hardwire/static/js/sim/image.js';
import { connect } from '../hardwire/static/js/sim/parts.js';
import { Pico } from '../hardwire/static/js/sim/pico.js';

const CHIPS = { avr: Avr, rp2040: Pico, rp2350: Pico, esp32: Esp32 };
const file = (url) => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const planOf = (demo) => JSON.parse(file(demo.plan));
import {RISCV, THUMB} from '../hardwire/static/js/sim/calls.js';
import {isError, Logic, probes, Ring, summary, vcd} from '../hardwire/static/js/sim/logic.js';
import {writeFileSync} from 'node:fs';
function rig(id, index = 0, remove) {
  const bench = BENCHES[id], demo = bench.demos[index];
  const files = Object.fromEntries(Object.entries(bench.engine ?? {}).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  const board = new CHIPS[bench.kind](bench, readImage(demo.name, file(demo.url), bench), files);
  const parts = partsOf(planOf(demo), id).parts.filter(p => p.id !== remove);
  for (const p of parts) {
    const part = connect(board, p);
    if (p.id === 'knob') part.set(50);
    if (p.id === 'temp') part.set(23.4);
  }
  const run = ms => {
    const end = board.nanos + ms * 1e6;
    while (board.nanos < end - 1 && !board.fault) board.run(Math.min(end, board.nanos + 16e6) / 1e9, Infinity);
    assert.equal(board.fault, null);
  };
  const take = (window_ms, decode, channels) => {
    const capture = new Logic(board, parts, {window_ms, decode, channels});
    run(window_ms);
    const trace = capture.finish();
    return {trace, ...summary(trace, {decode})};
  };
  return {board, parts, take, run};
}

let negatives = 0;
function reject(name, check) {
  check();
  console.log('rejected:', name);
  negatives++;
}

// VCD scalar changes must round-trip every timestamp and bit, including simultaneous changes.
function sample(name, {trace, ...report}) {
  const text = vcd(trace);
  assert.match(text, /\$timescale 1 ns \$end/);
  const ids = [...text.matchAll(/^\$var wire 1 (\S) (\w+) \$end$/gm)].map(m => m[1]);
  assert.equal(new Set(ids).size, trace.channels.length);
  let at = -1, mask = 0, index = 0;
  for (const line of text.split('\n')) {
    if (line[0] === '#') {
      assert.ok(+line.slice(1) > at);
      at = +line.slice(1);
    } else if (/^[01]/.test(line)) {
      const i = ids.indexOf(line.slice(1));
      assert.ok(i >= 0);
      mask = (mask & ~(1 << i)) | (Number(line[0]) << i);
      if (mask === trace.masks[index] && at === trace.times[index]) index++;
    }
  }
  assert.equal(at, trace.end_ns);
  assert.equal(index, trace.times.length);
  console.log('ok', name, report.total, 'events,', index, 'VCD states');
  if (process.env.LOGIC_SAMPLES) {
    const base = `${process.env.LOGIC_SAMPLES}/${name}`;
    writeFileSync(base + '.vcd', text);
    writeFileSync(base + '.json', JSON.stringify(report, null, 2) + '\n');
  }
}

const uno = rig('uno');
const oled = uno.take(3, 'i2c');
assert.deepEqual(oled.channels, ['A4', 'A5']);
assert.deepEqual(oled.events.slice(0, 2).map(e => e.type), ['START', 'ADDRESS']);
assert.deepEqual(oled.events[1], {type:'ADDRESS', t_ns:454500, end_ns:474500, address:'0x3C', direction:'WRITE', ack:'ACK', hz:400000, pc:'0x00000584'});
assert.deepEqual(oled.events.slice(2, 28).map(e => e.byte), [0,0xae,0xd5,0x80,0xa8,0x3f,0xd3,0,0x40,0x8d,0x14,0x20,0,0xa1,0xc8,0xda,0x12,0x81,0xcf,0xd9,0xf1,0xdb,0x40,0xa4,0xa6,0xaf]);
assert.ok(oled.events.slice(2,28).every(e => e.ack === 'ACK'));
assert.equal(oled.events[28].type, 'STOP');
sample('uno-ssd1306', oled);
const serial = uno.take(300, 'uart', ['D1']);
const bytes = summary(serial.trace, {decode:'uart'}, 4096).events;
assert.deepEqual(bytes.map(e => e.byte), uno.board.serialOut);
assert.match(Buffer.from(uno.board.serialOut).toString(), /Hardwire bench demo, ATmega328P at 16 MHz/);
assert.equal(serial.errors, 0);
sample('uno-uart', serial);
uno.run(97);
const pwm = uno.take(50, 'pwm', ['D9']);
assert.ok(Math.abs(pwm.signals.D9.hz - 976.5625) < 0.01);
assert.ok(Math.abs(pwm.signals.D9.duty_pct - 25) < 0.05);
assert.equal(pwm.signals.D9.pc, undefined);
sample('uno-pwm', pwm);

const weather = rig('pico',3).take(50,'i2c');
assert.deepEqual(weather.channels,['GP4','GP5']);
assert.deepEqual(weather.reconstructed, []); // GP4/GP5 are moved by firmware, not the I2C controller
const bme = weather.events;
assert.deepEqual(bme.slice(0,5).map(e => e.type), ['START','ADDRESS','DATA','RESTART','ADDRESS']);
assert.deepEqual([bme[1].address,bme[1].direction,bme[2].byte,bme[4].address,bme[4].direction],['0x76','WRITE',0x88,'0x76','READ']);
assert.deepEqual(bme.slice(5,31).map(e => e.byte),[112,107,67,103,24,252,125,142,67,214,208,11,39,11,140,0,249,255,140,60,248,198,112,23,0,75]);
assert.ok(bme.slice(5,30).every(e => e.ack === 'ACK'));
assert.deepEqual([bme[30].ack,bme[30].last],['NACK',true]); // the end of a read
assert.deepEqual([bme.filter(isError),weather.first_error.address,weather.errors],[[weather.first_error],'0x48',1]); // which is no error, but nobody is at 0x48
assert.equal(bme[31].type,'STOP');
assert.match(bme[1].pc, /^0x1000[0-9a-f]{4}$/);
sample('pico-bme280',weather);
const pico = rig('pico');
pico.run(129.27);
const tft = pico.take(1,'spi');
// Capture a short window instead for the exact window-address sequence (the TFT keeps CS low).
const init = rig('pico');
init.run(129.25);
// From the ELF file of this demo: window(), reset() and main(), see calls.js.
const demoTable = Uint32Array.from([[0x10000e68,2,0,0],[0x10000e72,64,4,0],[0x10000e8e,96,4,0],[0x10000fe4,-1,0,0],[0x10001054,2,0,0],[0x1000105a,32,4,0],[0x100010ac,2,0,0],[0x100010ae,80,4,8],[0x100010b8,144,4,8],[0x100010c0,1056,4,8],[0x10002200,-1,0,0]].flat());
const analyzer = new Logic(init.board,init.parts,{decode:'spi',table:demoTable});
init.run(0.1);
const trace = analyzer.finish();
const commands = {trace,...summary(trace,{decode:'spi'})};
assert.deepEqual(commands.events.slice(0,16).map(e=>e.mosi), [0x3a,0x55,0x36,0,0x21,0x2a,0,0,0,239,0x2b,0,0,0,239,0x2c]);
assert.equal(commands.events[0].hz,62500000);
assert.deepEqual([0,5].map(n=>[commands.events[n].pc,...commands.events[n].calls]),[['0x10001626','0x10001092'],['0x10000eb6','0x100016f4','0x10001092']]); // main() and window(), as reset() called the one and that the other
sample('pico-tft',commands);
// Jumps and calls from real programs, as objdump reads them: where, the bytes, where to, is it a call
for (const [code, at, bytes, to, isCall = false, size = bytes.length / 2] of [
  [RISCV,0x420001ec,'c924',0x420004ae,true],[RISCV,0x42000226,'31a0',0x42000232],[RISCV,0x42000206,'975038fee780400d',0x403852da,true],[RISCV,0x42000238,'8287',null],[RISCV,0x42000238,'8280'],
  [THUMB,0x10003392,'01f0c2bb',0x10004b1a],[THUMB,0x10003702,'00f08980',0x10003818],[THUMB,0x1000061a,'00f00bf8',0x10000634,true],[THUMB,0x2000040a,'e1e7',0x200003d0],[THUMB,0x10000100,'1847',null],[THUMB,0x10000100,'7047'],[THUMB,0x10000100,'9847',null,true]
]) {
  const memory = Buffer.from('0000'+bytes.padEnd(16,'0'),'hex'), got = code.step({memory,place:a=>a-at+2},at); // place 0 means that there is nothing
  assert.deepEqual([got.size,got.to,!!got.isCall],[size,to,isCall],at.toString(16));
}
{
  // Two transfers wait in the FIFO of a Pico's I2C unit, put there from two places in the program. Each byte belongs to the place that it comes from, whatever the program does by then.
  const {board, run} = rig('pico');
  run(130);
  const {chip, chip:{core}, mcu, mcu:{i2c:[unit]}} = board, here = core.get(0,15);
  board.hardI2c({SDA:'GP4',SCL:'GP5'},{address:0x35,start(){},write(){},read(){return 0;},stop(){}});
  for (const pin of [4,5]) mcu.writeUint32(0x40014004+pin*8,3);
  for (const [register, value] of [[0x6c,0],[0x04,0x35],[0x6c,1]]) unit.writeUint32(register,value);
  const capture = new Logic(board,[],{channels:['GP4','GP5'],decode:'i2c',window_ms:1});
  chip.acts = true;
  for (const [at, word] of [[0x10000200,1],[0x10000200,0x202],[0x10000300,0x203]]) core.set(0,15,at), unit.writeUint32(0x10,word); // with a stop behind the second and the third
  chip.acts = false;
  core.set(0,15,here);
  run(1);
  const {events, reconstructed} = summary(capture.finish(),{decode:'i2c'});
  assert.deepEqual(reconstructed.map(l=>l.pins),[['GP4','GP5']]);
  assert.deepEqual(events.map(e=>[e.byte ?? e.type,e.pc]),[...['START','ADDRESS',1,2,'STOP'].map(what=>[what,'0x10000200']),...['START','ADDRESS',3,'STOP'].map(what=>[what,'0x10000300'])]);
  console.log('ok pico queued I2C bytes,',events.length,'events');
}
// All that a chip prints from its first microsecond on, with the baud rate that its boot ROM works out for itself from the crystal.
for (const id of ['esp32','esp32-c3','esp32-c6','esp32-s3']) {
  const chip = rig(id), boot = chip.take(400,'uart'), text = Buffer.from(summary(boot.trace,{decode:'uart'},4096).events.map(e=>e.byte)).toString();
  assert.equal(boot.errors,0);
  assert.equal(text,Buffer.from(chip.board.serialOut).toString());
  assert.match(text,/POWERON[^]*moods: calm/);
  console.log('ok',id,'boot messages,',text.length,'bytes at',Math.round(boot.trace.baud),'baud');
}
for (const [id, pair] of [['esp32',[95,111]],['esp32-c3',[0,66]],['esp32-c6',[127,143]],['esp32-s3',[151,127]]]) {
  const frame = rig(id).take(400,'spi');
  assert.ok(frame.total > 3000 && frame.wrapped);
  assert.deepEqual(frame.events.slice(0,16).map(e=>e.mosi),Array(8).fill(pair).flat());
  assert.ok(frame.events.every(e=>e.hz === 40000000 && /^0x[0-9a-f]{8}$/.test(e.pc)));
  sample(id+'-tft',frame);
}
{
  // Hardware I2C0 of an ESP32-C6, where only 0x3C answers. A program in its RAM starts the transactions: main calls probe, which finds its stack by s0 and calls wrap,
  // which ends with a jump to send, and that writes to the register. A capture has the way there from the numbers that crashes.py takes from an ELF file.
  const c6 = rig('esp32-c6');
  c6.run(300);
  const {board} = c6, {cpu, unit:{I2C0:i2c, GPIO:gpio, PCR:pcr}, map:{pins:{signals}}} = board;
  const write = (unit, register, value, n = 0) => cpu.poke(unit.block.base + unit.block.at(register, n) * 4, value);
  board.hardI2c({SDA:'GPIO23',SCL:'GPIO22'},{address:0x3c,start(){},write(){},read(){return 0;},stop(){}});
  for (const [pin, sig] of [[23,'I2C0_SDA'],[22,'I2C0_SCL']]) {
    write(gpio.mux,'GPIO#',0x1300,pin);
    write(gpio,'FUNC#_OUT_SEL_CFG',signals[sig],pin);
  }
  write(pcr,'I2C_SCLK_CONF',1<<22); // 40 MHz XTAL
  write(i2c,'SCL_LOW_PERIOD',199);
  write(i2c,'SCL_HIGH_PERIOD',200);
  const main = 0x40870000, name = at => '0x' + (main + at).toString(16);
  [0x8000ef,0x6f,0xfe010113,0x112e23,0x812c23,0x2010413,0xfc010113,0x18000ef,0xfe040113,0x1c12083,0x1812403,0x2010113,0x8067,0x10001,0x1a011,0xb52023,0x8067].forEach((word,i)=>cpu.poke(main+i*4,word));
  const tableOf = () => Uint32Array.from([[0,2,0,0],[8,2,0,0],[0xc,128,0,0],[0x10,128,4,0],[0x14,128,4,8],[0x18,1,4,8],[0x34,2,0,0],[0x3c,2,0,0],[0x44,-1,0,0]].flatMap(([at,...how])=>[main+at,...how]));
  const capture = new Logic(board,[],{channels:['GPIO23','GPIO22','GPIO4'],decode:'i2c',window_ms:10,table:tableOf()});
  const byProgram = (at, value) => { for (const [reg, to] of [[32,main],[10,at],[11,value],[12,main+0x34],[0x1341,main+4]]) cpu.core.set(0,reg,to); }; // pc, a0 to a2, mepc
  const xfer = (addr, start = byProgram) => {
    write(i2c,'FIFO_CONF',(1<<12)|(1<<13));
    write(i2c,'FIFO_CONF',0);
    write(i2c,'DATA',addr<<1);
    write(i2c,'COMD#',6<<11,0); // START
    write(i2c,'COMD#',(1<<11)|0x100|1,1); // WRITE 1 byte, check ACK
    write(i2c,'COMD#',2<<11,2); // STOP
    start(i2c.block.base+i2c.block.at('CTR')*4,(1<<4)|(1<<5)); // MS_MODE | TRANS_START
    c6.run(1);
  };
  xfer(0x3c);
  xfer(0x55);
  xfer(0x56,(at,value)=>cpu.poke(at,value));
  board.drive('GPIO4',!board.pin.GPIO4.line);
  const trace = capture.finish(), report = summary(trace,{decode:'i2c'}), at = address => report.events.find(e=>e.type==='ADDRESS' && Number(e.address)===address);
  assert.equal(report.errors,2);
  assert.equal(at(0x3c).ack,'ACK');
  assert.equal(report.first_error.address,'0x55');
  assert.equal(report.first_error.ack,'NACK');
  for (const e of [at(0x3c),report.first_error]) assert.deepEqual([e.pc,e.calls],[name(0x3c),[0x38,0x1c,0].map(name)]);
  sample('esp32-c6-i2c-nack',{trace,...report});
  reject('a program blamed for what others did',()=>assert.deepEqual([at(0x56).ack,at(0x56).pc,report.signals.GPIO4.edges,report.signals.GPIO4.pc],['NACK',undefined,1,undefined]));
  const again = (table) => {
    const capture = new Logic(board,[],{channels:['GPIO23','GPIO22'],decode:'i2c',window_ms:10,table});
    xfer(0x55);
    return summary(capture.finish(),{decode:'i2c'}).first_error;
  };
  reject('calls without unwind data',()=>assert.deepEqual([again().pc,again().calls],[name(0x3c),undefined]));
  cpu.poke(main+0x34,0xa0190001); // now wrap has two jumps to send, and none of them is where it begins
  reject('a guess between two jumps',()=>assert.deepEqual(again(tableOf()).calls,[0x34,0x1c,0].map(name))); // where wrap begins
  [0x07b77139,0x960200ef].forEach((word,i)=>cpu.poke(main+0x18+i*4,word)); // jalr a2: only the processor knew where to. Its two bytes and the two before them, which belong to a lui, look like another call
  reject('a guess where a call went, or where it is',()=>assert.deepEqual(again(tableOf()).calls,[0x1e,0].map(name)));
  cpu.poke(main+0x30,0x30200073); // mret: probe is an interrupt handler
  reject('an interrupted program blamed for its interrupt',()=>assert.deepEqual(again(tableOf()).calls,[name(0x1e)]));
}
{
  // An ESP32-S3 sends a byte from twelve calls down. The registers have room for the latest of them, the others are on the stack.
  const s3 = rig('esp32-s3');
  s3.run(300);
  const {board, board:{cpu}} = s3, start = 0x403b0000;
  [0x3b0cca0c,0x4c01bb30,0x651c,0xffff06,0x8c004136,0xbda20b92,0x6504cd03,0xf01dffff,0xf01d0349].forEach((word,i)=>cpu.poke(start+i*4,word));
  const capture = new Logic(board,[],{channels:['GPIO43'],decode:'uart',window_ms:1});
  cpu.core.set(0,16,start);
  s3.run(1);
  const {events:[sent]} = summary(capture.finish(),{decode:'uart'});
  assert.deepEqual([sent.byte,sent.pc,...sent.calls.slice(0,13)],[65,'0x403b0020',...Array(12).fill('0x403b001b'),'0x403b0009']);
  console.log('ok esp32-s3 calls through',sent.calls.length,'windows');
}

reject('hardware NACK without SSD1306', () => {
  const missing = rig('uno',0,'oled').take(1,'i2c',['A4','A5']);
  assert.equal(missing.first_error.address,'0x3C');
  assert.equal(missing.first_error.ack,'NACK');
  assert.equal(missing.first_error.pc,'0x00000584');
  sample('uno-missing',missing);
});
reject('bit-banged NACK without BME280', () => {
  const missing = rig('pico',3,'air').take(50,'i2c',['GP4','GP5']);
  assert.equal(missing.first_error.address,'0x76');
  assert.equal(missing.first_error.ack,'NACK');
  assert.match(missing.first_error.pc, /^0x1000[0-9a-f]{4}$/);
});
reject('SPI bytes that the core has collected blamed on where the program is by then', () => {
  const bench = BENCHES.pico, url = '/static/firmware/pico-spi.uf2', board = new Pico(bench,readImage(url,file(url),bench),{wasm:file(bench.engine.wasm)});
  board.run(0.02,Infinity);
  const capture = new Logic(board,[],{channels:['GP18','GP19','GP17'],decode:'spi',window_ms:50});
  board.run(0.07,Infinity);
  const {total, events, signals} = summary(capture.finish(),{decode:'spi'});
  assert.ok(total > 1000 && events.every(e=>e.pc === undefined));
  assert.match(signals.GP17.pc,/^0x1000[0-9a-f]{4}$/); // CS, which the program moves itself
});
reject('overwritten DMA history',()=>{
  assert.equal(tft.wrapped,true);
  assert.ok(tft.start_ns > 129270000 && tft.trace.times.length <= 65536);
});
for (const mode of [1,2,3]) reject(`wrong TFT mode ${mode}`,()=>assert.equal(summary(trace,{decode:'spi',mode}).total,0));
for (const [key, values] of Object.entries({
  channels:[[],['A4','A4'],['GP0'],['A6'],['D20'],['GND'],['__proto__'],['@net'],['A4',null],['d9'],['A4',{}],'A4',null,uno.board.bench.pins.slice(0,9)],
  mode:[-1,4,1.5,'1'],baud:[0,10000001,NaN,'9600'],window_ms:[0,-1,2001,1.2,Infinity],decode:['can','SPI',null]
})) for (const bad of values) reject(`${key}=${JSON.stringify(bad)}`,()=>assert.throws(()=>new Logic(uno.board,uno.parts,{[key]:bad}),/Choose|expected|decoder/));
{
  // The numbers of the chip work on a board that has other names for its pins. And a chip that gives up after a NACK sends no STOP.
  const bench = BENCHES['xiao-esp32-s3'], still = () => ({bench,nanos:0,pin:Object.fromEntries(bench.pins.map(n=>[n,{line:1,edges:[]}]))});
  const nack = (rest) => {
    const board = still(), capture = new Logic(board,[],{channels:['GPIO5','GPIO6'],decode:'i2c',window_ms:1});
    capture.i2c('D4','D5',0,10000,'start');
    capture.i2c('D4','D5',10000,10000,0x78,false);
    board.nanos = 100000+rest;
    return summary(capture.finish(),{decode:'i2c'});
  };
  const {channels,first_error,warning} = nack(100000);
  assert.deepEqual([channels,first_error.address,first_error.ack,warning],[['D4','D5'],'0x3C','NACK',undefined]);
  reject('a window that ends right after a NACK',()=>assert.equal(nack(5000).warning,'Incomplete transaction'));
  // The same on wires that a program moves by itself: [time, SDA | SCL << 1] of what comes after the NACK at 95 us.
  const after = (more,end_ns=500000) => {
    const edges = [[0,3],[5000,2],...[0,1,1,1,1,0,0,0,1].flatMap((bit,i)=>[[10000*(i+1),bit],[10000*(i+1)+5000,bit|2]]),...more];
    const {events,warning} = summary({paths:[],channels:['SDA','SCL'],times:edges.map(e=>e[0]),masks:edges.map(e=>e[1]),end_ns},{decode:'i2c'});
    assert.deepEqual(events.slice(0,2).map(e=>e.ack ?? e.type),['START','NACK']);
    return warning;
  };
  for (const more of [[],[[101000,1],[106000,3]]]) assert.equal(after(more),undefined);
  for (const [name,...late] of [['ends early',[],101000],['ends with both lines low',[[101000,1],[499000,0]]],['ends with SCL low',[[101000,1]]],['changes just before the end',[[101000,1],[499000,3]]]])
    reject(`a bus at rest that ${name}`,()=>assert.equal(after(...late),'Incomplete transaction'));
  // Whoever reads ends with a NACK. A written byte that the part doesn't take is an error.
  const end = (address) => {
    const board = still(), capture = new Logic(board,[],{channels:['GPIO5','GPIO6'],decode:'i2c',window_ms:1});
    ['start',address,0x10,'stop'].forEach((value,i)=>capture.i2c('D4','D5',100000*i,10000,value,value===address));
    board.nanos = 500000;
    const {errors,first_error,events} = summary(capture.finish(),{decode:'i2c'});
    return [errors,first_error?.byte,events[2].ack,events[2].last];
  };
  assert.deepEqual(end(0x79),[0,undefined,'NACK',true]);
  reject('a byte that the part refuses',()=>assert.deepEqual(end(0x78),[1,0x10,'NACK',undefined]));
  assert.deepEqual(new Logic(still(),[],{channels:['GPIO21','D5']}).channels,['LED','D5']);
  reject('a pin that the board does not have',()=>assert.throws(()=>new Logic(still(),[],{channels:['GPIO21','GPIO46']}),/no pin GPIO46\. Choose from D0, D1, .*LED, BOOT$/));
  reject('two names of one pin',()=>assert.throws(()=>new Logic(still(),[],{channels:['GPIO21','LED']}),/distinct/));
}
for (const decode of ['i2c','spi']) reject(`incomplete ${decode} pins`,()=>assert.throws(()=>new Logic(uno.board,uno.parts,{decode,channels:['A4']}),/enough/));
const held = new Ring(32,0,0);
reject('stuck-low I2C',()=>{
  const report = summary(held.trace(['D0','D1'],100000),{decode:'i2c'});
  assert.equal(report.warning,'Bus held low');
  assert.equal(report.total,0);
});
reject('DC is not PWM',()=>assert.equal(summary(held.trace(['D0'],1000)).signals.D0.hz,undefined));
reject('UART stop low',()=>{
  const line = new Ring(32,0,1);
  line.push(200,0);
  const result = summary(line.trace(['D1'],12000),{decode:'uart',baud:1000000});
  assert.deepEqual(result.events.map(e=>e.type),['FRAMING_ERROR']);
});
reject('truncated stop bit',()=>{
  const line = new Ring(32,0,1);
  line.push(200,0);
  assert.equal(summary(line.trace(['D1'],9000),{decode:'uart',baud:1000000}).total,0);
});
for (const mode of [0,1,2,3]) {
  // Independent GPIO vectors: change data on launch and sample on the opposite edge.
  const idle = mode >> 1, bus = new Ring(128,0,4|idle);
  bus.push(20,idle);
  let data = 0;
  for (let i=0;i<8;i++) {
    const t = 100 + 100*i;
    if (mode & 1) bus.push(t,(idle^1)|data);
    data = ((0xa5 >> (7-i)) & 1)*2 + ((0x3c >> (7-i)) & 1)*8;
    bus.push(t+10,(idle^(mode&1))|data);
    if (!(mode&1)) bus.push(t+25,(idle^1)|data);
    bus.push(t+75,idle|data);
  }
  bus.push(905,4|idle|data);
  const frame = bus.trace(['clk','tx','cs','rx'],1000);
  const answer = summary(frame,{decode:'spi',mode});
  assert.equal(answer.total,1);
  assert.deepEqual([answer.events[0].mosi,answer.events[0].miso,answer.events[0].hz],[0xa5,0x3c,1e7]);
  reject(`inactive CS mode ${mode}`,()=>assert.equal(summary({...frame,masks:frame.masks.map(m=>m|4)},{decode:'spi',mode}).total,0));
}
{
  // An ESP32 can wait between a command and the answer: clocks without data. They are in the waveform and in no byte, and the decoder names them.
  // Here through the registers, as a driver does it: command 0x0B at 80 MHz, the dummy phase, and one byte from a part that says 0xA5.
  const {board} = rig('esp32-c3'), {cpu, unit:{SPI2:spi, GPIO:gpio}, map:{pins:{signals}}} = board;
  const write = (unit, register, value, n = 0) => cpu.poke(unit.block.base + unit.block.at(register,n)*4,value);
  const wires = {SCK:'GPIO5',MOSI:'GPIO18',CS:'GPIO19',MISO:'GPIO20'};
  board.hardSpi(wires,{exchange:()=>0xa5});
  for (const [pin, signal] of [[5,'FSPICLK'],[18,'FSPID'],[19,'FSPICS0'],[20,'own']]) {
    write(gpio.mux,'GPIO#',0x1200,pin); // the matrix, and it may be read
    write(gpio,'FUNC#_OUT_SEL_CFG',signals[signal],pin);
  }
  write(gpio,'FUNC#_IN_SEL_CFG',0x40|20,signals.FSPIQ);
  const read = (clocks, mode = 0, more = {}, wait = 1000) => {
    write(spi,'USER',0);
    for (const [field, value] of Object.entries({
      'USER.USR_COMMAND':1,USR_COMMAND_BITLEN:7,USR_COMMAND_VALUE:0x0b,'USER.USR_DUMMY':+(clocks > 0),USR_DUMMY_CYCLELEN:clocks-1,'USER.USR_MISO':1,MS_DATA_BITLEN:7,
      MST_CLK_SEL:1,CLK_EQU_SYSCLK:1,CK_IDLE_EDGE:mode>>1,CK_OUT_EDGE:(mode>>1)^(mode&1),...more
    })) spi.field(field).value = value;
    cpu.time = Math.ceil(cpu.time);
    const capture = new Logic(board,[],{channels:Object.values(wires),decode:'spi',window_ms:1});
    const start = cpu.time += wait;
    write(spi,'CMD',spi.field('CMD.USR').bits);
    cpu.time = spi.done.at;
    cpu.ring(spi.done);
    const trace = capture.finish(), report = summary(trace,{decode:'spi',mode});
    const edges = vcd(trace).split('$end\n').at(-1).split('\n').filter(line => line === (mode>>1 ? '0A' : '1A')); // the first one of each clock, in the file
    return {start,trace,report,said:[report.events.map(e=>[e.t_ns-start,e.dummy_bits ?? [e.mosi,e.miso]]),edges.length,report.warning]};
  };
  // events: [how many clocks come before it, what it says]
  const expected = (mode, events, clocks, warning) => [events.map(([before, what])=>[Math.round((before+(mode&1 ? 0.75 : 0.25))*12.5),what]),clocks,warning];
  for (const mode of [0,1,2,3]) for (const clocks of [0,1,4,8,12,256]) {
    const {start,trace,report,said} = read(clocks,mode), {times,masks} = trace, from = start+103, to = start+100+clocks*12.5;
    assert.deepEqual(said,expected(mode,[[0,[0x0b,0]],...(clocks ? [[8,clocks]] : []),[8+clocks,[0,0xa5]]],16+clocks));
    assert.ok(masks.every((m,i)=>!(m&10) || times[i] < from || times[i] >= to)); // both data lines rest meanwhile
    if (clocks === 8 && !mode) sample('esp32-c3-dummy',{trace,...report});
    if (clocks % 8) reject(`${clocks} dummy clocks as data, mode ${mode}`,()=>assert.notEqual(summary({...trace,dummies:[]},{decode:'spi',mode}).events[1]?.miso,0xa5));
  }
  for (const [name, {said}, ...what] of [
    ['without a clock',read(8,0,{USR_DUMMY_IDLE:1}),[[0,[0x0b,0]],[16,[0,0xa5]]],16],
    ['after half a byte',read(4,0,{USR_DUMMY_IDLE:0,USR_COMMAND_BITLEN:3}),[[4,4],[8,[0,0xa5]]],16,'Partial SPI byte'],
    ['after an address on four lines',read(8,0,{'USER.USR_ADDR':1,USR_ADDR_BITLEN:23,FADDR_QUAD:1}),[[0,[0x0b,0]],[14,8],[22,[0,0xa5]]],24],
    ['cut off by the end',read(8,0,{},1e6-150),[[0,[0x0b,0]]],12,'Open CS frame']
  ]) reject(`dummy phase ${name}`,()=>assert.deepEqual(said,expected(0,...what)));
}
{
  // Straight into the analyzer, as a peripheral does it, at 80 MHz. words: [when, value, bits, reply]. CS falls at `from` and stays low.
  const names = ['SCK','MOSI','CS','MISO'], byte = [200,0x0b,8,0xa5];
  const take = (from, ...words) => {
    const pin = Object.fromEntries(names.map(n=>[n,{line:n === 'CS',edges:[]}])), board = {bench:{pins:names},pin,nanos:0};
    const capture = new Logic(board,[],{channels:names,decode:'spi'});
    for (const [at, value, bits, reply] of words) capture.spi('SCK','MOSI','MISO',80e6,0,value,reply,bits,at);
    pin.CS.edges[0](false,from);
    board.nanos = 1000;
    const trace = capture.finish();
    return {trace,...summary(trace,{decode:'spi'})};
  };
  // A program that moves CS by itself can be late: here it falls in the middle of a dummy phase, and a second transfer follows in the same frame.
  reject('half a dummy phase counted into the next one',()=>assert.deepEqual(
    take(250,[100,0x0b],[200,null],[300,0,8,0x11],[500,0x0c],[600,null],[700,0,8,0xa5]).events.map(e=>[e.t_ns,e.end_ns,e.dummy_bits ?? [e.mosi,e.miso]]),
    [[303,391,[0,0x11]],[503,591,[0x0c,0]],[603,691,8],[703,791,[0,0xa5]]]));
  // What can't be a dummy phase leaves the capture as it is without it, and an answer in one changes nothing.
  for (const [name, word, same] of [['of 65536 clocks',[100,null,65536]],['of 257 clocks',[100,null,257]],['of NaN clocks',[100,null,NaN]],['at NaN ns',[NaN,null]],['with an answer',[100,null,8,0xa5],[100,null]]])
    reject(`dummy phase ${name}`,()=>assert.deepEqual(take(50,word,byte),same ? take(50,same,byte) : take(50,byte)));
}
const picks = uno.board.bench.pins.slice(0,8);
const watched = uno.board.pin.D0.edges.length;
const eight = new Logic(uno.board,uno.parts,{channels:picks},8);
reject('overlapping capture',()=>assert.throws(()=>new Logic(uno.board,uno.parts),/progress/));
for(let i=0;i<40;i++) { uno.board.drive(picks[i%8],!(uno.board.pin[picks[i%8]].line)); uno.run(0.01); }
const wrapped = eight.finish();
reject('old GPIO edges evicted',()=>{
  assert.equal(wrapped.wrapped,true);
  assert.equal(wrapped.times.length,8);
  assert.ok(wrapped.times[0] > eight.start);
  assert.ok(wrapped.paths.every(path=>!path)); // whoever moved these pins, it wasn't the program
  assert.equal(uno.board.pin.D0.edges.length,watched);
});
reject('synthetic ring without pc emits no fake pc', () => {
  const line = new Ring(32, 0, 1);
  line.push(200, 0);
  line.push(1200, 1);
  const res = summary(line.trace(['D1'], 12000), { decode: 'uart', baud: 1000000 });
  assert.equal(res.signals.D1.pc, undefined);
  assert.ok(res.events.every(e => e.pc === undefined));
});
reject('ESP32-C6 refuses wrong-chip and corrupt boot images', () => {
  const bench = BENCHES['esp32-c6'];
  const c3 = file(BENCHES['esp32-c3'].demos[0].url);
  const files = Object.fromEntries(Object.entries(bench.engine).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  assert.throws(() => new Esp32(bench, readImage('esp32-c3-face.bin', c3, bench), files), /another chip/);
  const broken = Uint8Array.from(file(bench.demos[0].url));
  broken[0] = 0x00;
  assert.throws(() => new Esp32(bench, readImage('broken-c6.bin', broken, bench), files), /no boot loader/);
});
// Dual-pin 20 kHz PWM regression across all 4 ESP32 families (C3, S3, C6, classic ESP32 HS+LS) + ESP32-S3 MCPWM0.
// Captures exceed MANY=400 (20 ms at 20 kHz) and verify steady 20,000 Hz and exact duty in first half, second half, and full trace.
{
  const sliceTrace = (tr, lo, hi) => {
    let i0 = 0;
    while (i0 + 1 < tr.times.length && tr.times[i0 + 1] <= lo) i0++;
    let i1 = i0;
    while (i1 < tr.times.length && tr.times[i1] <= hi) i1++;
    const times = new Float64Array(i1 - i0), masks = new Uint8Array(i1 - i0), paths = tr.paths.slice(i0, i1);
    for (let i = i0; i < i1; i++) {
      times[i - i0] = i === i0 ? Math.max(lo, tr.times[i]) : tr.times[i];
      masks[i - i0] = tr.masks[i];
    }
    return { ...tr, times, masks, paths, end_ns: hi };
  };
  for (const [id, pins, group] of [
    ['esp32-c3', ['GPIO3', 'GPIO4'], ''],
    ['esp32-s3', ['GPIO4', 'GPIO5'], ''],
    ['esp32-c6', ['GPIO3', 'GPIO4'], ''],
    ['esp32', ['GPIO16', 'GPIO17'], 'HS'],
    ['esp32', ['GPIO16', 'GPIO17'], 'LS'],
  ]) {
    const r = rig(id);
    r.run(250);
    const { board } = r, { cpu, unit: { LEDC: ledc, GPIO: gpio }, map: { pins: { signals } } } = board;
    const write = (unit, reg, val, n = 0) => cpu.poke(unit.block.base + unit.block.at(reg, n) * 4, val >>> 0);
    const nums = pins.map((p) => board.pin[p].chip);
    const chBase = group === 'LS' ? 8 : 0;
    const [CH, TIMER] = [`${group}CH#`, `${group}TIMER#`];
    for (let i = 0; i < 2; i++) {
      const sig = signals[`LEDC${chBase + i}`];
      const muxVal = id === 'esp32' ? (2 << 12) | (1 << 9) : (1 << 12) | (1 << 9);
      if (gpio.mux.has('GPIO#')) write(gpio.mux, 'GPIO#', muxVal, nums[i]);
      else write(gpio.mux, `GPIO${nums[i]}`, muxVal);
      write(gpio, 'FUNC#_OUT_SEL_CFG', sig, nums[i]);
    }
    if (group) {
      write(ledc, 'CONF', 1); // APB_CLK_SEL=1 (80 MHz slow_clk for LS)
      const divField = ledc.field(`${TIMER}_CONF.DIV_NUM`, 0);
      const div = 1000 << (31 - Math.clz32(divField.bits & -divField.bits)); // 80 MHz / (1000/256) / 1024 = 20,000 Hz
      const rst = ledc.field(`${TIMER}_CONF.RST`, 0).bits;
      const fast = ledc.field(`${TIMER}_CONF.TICK_SEL`, 0).bits;
      const tUp = ledc.maybe(`${TIMER}_CONF.PARA_UP`, 0).bits;
      write(ledc, `${TIMER}_CONF`, fast | rst | div | 10 | tUp, 0);
      write(ledc, `${TIMER}_CONF`, fast | div | 10 | tUp, 0);
    } else {
      if (id === 'esp32-c6') board.unit.PCR.field('LEDC_SCLK_SEL').value = 3; // 40 MHz XTAL
      else write(ledc, 'CONF', 3); // 40 MHz XTAL
      const divField = ledc.field('TIMER#_CONF.CLK_DIV', 0);
      const div = 500 << (31 - Math.clz32(divField.bits & -divField.bits)); // 40 MHz / (500/256) / 1024 = 20,000 Hz
      const rst = ledc.field('TIMER#_CONF.RST', 0).bits;
      const tUp = ledc.field('TIMER#_CONF.PARA_UP', 0).bits;
      write(ledc, 'TIMER#_CONF', rst | div | 10 | tUp, 0);
      write(ledc, 'TIMER#_CONF', div | 10 | tUp, 0);
    }
    const setDuty = (ch, duty10) => {
      write(ledc, `${CH}_HPOINT`, 0, ch);
      write(ledc, `${CH}_DUTY`, duty10 << 4, ch);
      write(ledc, `${CH}_CONF1`, ledc.field(`${CH}_CONF1.DUTY_START`, ch).bits, ch);
      const on = ledc.field(`${CH}_CONF0.SIG_OUT_EN`, ch).bits;
      const up = ledc.maybe(`${CH}_CONF0.PARA_UP`, ch).bits;
      write(ledc, `${CH}_CONF0`, on | up, ch);
    };
    for (const [d0, d1] of [[102, 512], [512, 922], [922, 102]]) {
      setDuty(0, d0);
      setDuty(1, d1);
      r.run(5);
      // Single 60 ms capture (> MANY=400 at 20 kHz = 20 ms) run in one uninterrupted 60 ms step + regular slices.
      for (const singleStep of [false, true]) {
        const cap = new Logic(board, [], { channels: pins, decode: 'pwm', window_ms: 60 });
        if (singleStep) board.run((board.nanos + 60e6) / 1e9, Infinity);
        else r.run(60);
        const tr = cap.finish();
        const rep = summary(tr, { decode: 'pwm' });
        if (id === 'esp32-c3' && !singleStep && d0 === 102 && d1 === 512) {
          const vcdText = vcd(tr);
          assert.match(vcdText, /\$timescale 1 ns \$end/);
          assert.match(vcdText, /\$var wire 1 A ch0_GPIO3 \$end/);
          assert.match(vcdText, /\$var wire 1 B ch1_GPIO4 \$end/);
          const risesA = [];
          let curT = 0;
          for (const line of vcdText.split('\n')) {
            if (line.startsWith('#')) curT = Number(line.slice(1));
            else if (line === '1A') risesA.push(curT);
          }
          assert.ok(risesA.length > 1000, `expected >1000 20 kHz rises, got ${risesA.length}`);
          const meanPeriod = (risesA.at(-1) - risesA[1]) / (risesA.length - 2);
          assert.ok(Math.abs(meanPeriod - 50000) < 10, `expected 50000 ns period, got ${meanPeriod}`);
        }
        const mid = (tr.times[0] + tr.end_ns) / 2;
        const h1 = summary(sliceTrace(tr, tr.times[0], mid), { decode: 'pwm' });
        const h2 = summary(sliceTrace(tr, mid, tr.end_ns), { decode: 'pwm' });
        for (const [idx, exp] of [[0, (d0 / 1024) * 100], [1, (d1 / 1024) * 100]]) {
          for (const view of [rep, h1, h2]) {
            const s = view.signals[pins[idx]];
            assert.ok(Math.abs(s.hz - 20000) < 0.2, `${id} ${group} ${pins[idx]} step=${singleStep} hz=${s.hz}`);
            assert.ok(Math.abs(s.duty_pct - exp) < 0.05, `${id} ${group} ${pins[idx]} step=${singleStep} duty=${s.duty_pct} exp=${exp}`);
          }
        }
      }
    }
    // 0% and 100% edge cases: steady DC, 0 edges.
    setDuty(0, 0);
    setDuty(1, 1024);
    r.run(5);
    const dc = r.take(50, 'pwm', pins);
    assert.deepEqual([dc.signals[pins[0]].edges, dc.signals[pins[0]].level, dc.signals[pins[0]].hz], [0, 0, undefined]);
    assert.deepEqual([dc.signals[pins[1]].edges, dc.signals[pins[1]].level, dc.signals[pins[1]].hz], [0, 1, undefined]);
    // Shadow-register duty latching: writing CH#_DUTY before PARA_UP must not rewrite un-flushed prior periods.
    if (group !== 'HS') {
      setDuty(0, 256); // 25%
      r.run(5);
      const latchCap = new Logic(board, [], { channels: [pins[0]], decode: 'pwm', window_ms: 40 });
      board.cpu.run(board.nanos + 20e6, Infinity); // advance 20 ms without catchUp
      write(ledc, `${CH}_DUTY`, 768 << 4, 0); // shadow write 75% WITHOUT PARA_UP
      board.catchUp(); // first 20 ms must still flush at 25%
      setDuty(0, 768); // now latch 75% for second 20 ms
      r.run(20);
      const lTr = latchCap.finish();
      const lMid = lTr.times[0] + 19e6;
      const firstHalf = summary(sliceTrace(lTr, lTr.times[0], lMid), { decode: 'pwm' }).signals[pins[0]];
      const secondHalf = summary(sliceTrace(lTr, lTr.times[0] + 21e6, lTr.end_ns), { decode: 'pwm' }).signals[pins[0]];
      assert.ok(Math.abs(firstHalf.duty_pct - 25) < 0.2, `${id} ${group} shadow write leaked: ${firstHalf.duty_pct}`);
      assert.ok(Math.abs(secondHalf.duty_pct - 75) < 0.2, `${id} ${group} latched duty: ${secondHalf.duty_pct}`);
    }
    console.log(`ok ${id}${group ? '-' + group : ''} dual-pin 20 kHz LEDC PWM (10%/50%/90%/0%/100%, >MANY)`);
  }
  // Mid-capture plain GPIO toggle alongside 20 kHz LEDC PWM on ESP32-C3 must keep timestamps strictly ordered.
  {
    const c3 = rig('esp32-c3');
    c3.run(250);
    const { board } = c3, { cpu, unit: { LEDC: ledc, GPIO: gpio }, map: { pins: { signals } } } = board;
    const write = (unit, reg, val, n = 0) => cpu.poke(unit.block.base + unit.block.at(reg, n) * 4, val >>> 0);
    write(gpio.mux, 'GPIO#', 0x1200, 3);
    write(gpio, 'FUNC#_OUT_SEL_CFG', signals.LEDC0, 3);
    write(gpio.mux, 'GPIO#', 0x1200, 1);
    write(gpio, 'FUNC#_OUT_SEL_CFG', signals.own, 1);
    write(gpio, 'ENABLE_W1TS', 1 << 1);
    write(ledc, 'CONF', 3);
    const tUp = ledc.field('TIMER#_CONF.PARA_UP', 0).bits;
    write(ledc, 'TIMER#_CONF', (500 << 4) | 10 | tUp, 0);
    write(ledc, 'CH#_DUTY', 512 << 4, 0);
    write(ledc, 'CH#_CONF1', ledc.field('CH#_CONF1.DUTY_START', 0).bits, 0);
    write(ledc, 'CH#_CONF0', ledc.field('CH#_CONF0.SIG_OUT_EN', 0).bits | ledc.field('CH#_CONF0.PARA_UP', 0).bits, 0);
    c3.run(5);
    const cap = new Logic(board, [], { channels: ['GPIO3', 'GPIO1'], decode: 'pwm', window_ms: 50 });
    for (let i = 0; i < 5; i++) {
      board.cpu.run(board.nanos + 10e6, Infinity);
      write(gpio, i & 1 ? 'OUT_W1TC' : 'OUT_W1TS', 1 << 1);
    }
    const rep = summary(cap.finish(), { decode: 'pwm' });
    assert.ok(Math.abs(rep.signals.GPIO3.hz - 20000) < 0.2, `GPIO+LEDC hz=${rep.signals.GPIO3.hz}`);
    assert.ok(Math.abs(rep.signals.GPIO3.duty_pct - 50) < 0.1, `GPIO+LEDC duty=${rep.signals.GPIO3.duty_pct}`);
    assert.equal(rep.signals.GPIO1.edges, 5);
    console.log('ok esp32-c3 mixed GPIO toggle + 20 kHz LEDC capture');
  }
  // ESP32-S3 MCPWM0 dual-output 20 kHz PWM (0A=25%, 0B=75%) over 50 ms (> MANY=400).
  {
    const s3 = rig('esp32-s3');
    s3.run(250);
    const { board } = s3, { cpu, unit: { MCPWM0: mcpwm, GPIO: gpio }, map: { pins: { signals } } } = board;
    const write = (unit, reg, val, n = 0) => cpu.poke(unit.block.base + unit.block.at(reg, n) * 4, val >>> 0);
    for (const [pin, sig] of [[4, 'MCPWM0_0A'], [5, 'MCPWM0_0B']]) {
      write(gpio.mux, 'GPIO#', 0x1200, pin);
      write(gpio, 'FUNC#_OUT_SEL_CFG', signals[sig], pin);
    }
    write(mcpwm, 'CLK_CFG', 0);
    write(mcpwm, 'TIMER0_CFG0', (7999 << 8)); // prescale=0, period=7999 -> 8000 ticks @ 160 MHz = 20 kHz
    write(mcpwm, 'OPERATOR_TIMERSEL', 0);
    write(mcpwm, 'CMPR#_VALUE0', 2000, 0); // 25%
    write(mcpwm, 'CMPR#_VALUE1', 6000, 0); // 75%
    write(mcpwm, 'GEN#_A', 2 | (1 << 4), 0); // UTEZ=HIGH(2), UTEA=LOW(1)
    write(mcpwm, 'GEN#_B', 2 | (1 << 6), 0); // UTEZ=HIGH(2), UTEB=LOW(1)
    write(mcpwm, 'TIMER#_CFG1', 2 | (1 << 3), 0); // START=RUNS(2), MOD=UP(1)
    s3.run(5);
    const cap = new Logic(board, [], { channels: ['GPIO4', 'GPIO5'], decode: 'pwm', window_ms: 50 });
    board.run((board.nanos + 50e6) / 1e9, Infinity);
    const rep = summary(cap.finish(), { decode: 'pwm' });
    assert.ok(Math.abs(rep.signals.GPIO4.hz - 20000) < 0.2, `MCPWM0 0A hz=${rep.signals.GPIO4.hz}`);
    assert.ok(Math.abs(rep.signals.GPIO4.duty_pct - 25) < 0.1, `MCPWM0 0A duty=${rep.signals.GPIO4.duty_pct}`);
    assert.ok(Math.abs(rep.signals.GPIO5.hz - 20000) < 0.2, `MCPWM0 0B hz=${rep.signals.GPIO5.hz}`);
    assert.ok(Math.abs(rep.signals.GPIO5.duty_pct - 75) < 0.1, `MCPWM0 0B duty=${rep.signals.GPIO5.duty_pct}`);
    console.log('ok esp32-s3 MCPWM0 dual-output 20 kHz PWM (>MANY)');
  }
  // probes() auto-discovers DRV8833 PWM pins for decode='pwm'.
  {
    const fakeBoard = { bench: BENCHES['esp32-c3-supermini'] };
    const found = probes(fakeBoard, [{ type: 'drv8833', pins: { AIN1: 'GPIO3', AIN2: 'GPIO4', BIN1: 'GPIO5', BIN2: 'GPIO6', nSLEEP: 'GPIO7' } }], 'pwm');
    assert.deepEqual(found.slice(0, 4), ['GPIO3', 'GPIO4', 'GPIO5', 'GPIO6']);
    console.log('ok probes() auto-discovers DRV8833 AIN1/AIN2/BIN1/BIN2 for pwm');
  }
}
assert.ok(negatives>=72);
console.log('PASS', negatives, 'negative controls');
