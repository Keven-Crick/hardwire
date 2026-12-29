// Wi-Fi and ESP-NOW inside the page, with real programs: tests/build_radio.sh FOLDER, then node tests/test_wifi_espnow.mjs FOLDER
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BENCHES } from '../hardwire/static/js/sim/bench.js';
import { Esp32 } from '../hardwire/static/js/sim/esp32.js';
import { readImage } from '../hardwire/static/js/sim/image.js';
import { action, PEER, receive, sumOf, withFcs } from '../hardwire/static/js/sim/wifi/now.js';
import { ARP, EVERYBODY, IP, keyMessage, packetOf, readKeyMessage } from '../hardwire/static/js/sim/wifi/frames.js';
import { readSegment } from '../hardwire/static/js/sim/wifi/tcp.js';
import { HomeNet } from '../hardwire/static/js/sim/wifi/net.js';
import { getPage, preview } from '../hardwire/static/js/sim/wifi/http.js';

const bytes = Uint8Array.of.bind(Uint8Array);
const file = url => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const mac = bytes(2, 1, 2, 3, 4, 5);
let negatives = 0;
function rejects(reason, rejected) {
  assert.ok(rejected, reason);
  console.log('blocked', ++negatives, reason);
}
assert.equal(sumOf(Buffer.from('123456789')), 0xcbf43926);
const good = action(mac, PEER, bytes(10, 20), 42);
assert.deepEqual(receive(good, PEER).data, bytes(10, 20));
rejects('FCS mismatch', !receive(good.map((v,i) => v ^ +(i === 39)), PEER));
rejects('wrong receiver', !receive(good, bytes(2,1,2,3,4,6)));
rejects('runt action', !receive(good.slice(0, 30), PEER));
for (const [name, index, mask] of [['frame type',0,16],['protected',1,64],['group sender',10,1],['third address',16,1],['fragment',22,1],['category',24,1],['outer OUI',25,1],['element id',32,1],['element length',33,1],['inner OUI',34,1],['vendor type',37,1],['unsupported version',38,4]]) {
  const bad = good.slice(0, -4);
  bad[index] ^= mask;
  rejects(`ESP-NOW ${name}`, !receive(withFcs(bad), PEER));
}
const seg = new Uint8Array(24);
seg.set([0,80,1,2]); seg.set([96,2],12); seg.set([2,4,5,180],20);
assert.ok(readSegment(seg));
for (const [name, i, n] of [['short header',12,64],['past end',12,112],['SYN+FIN',13,3],['SYN+RST',13,6],['invalid option',21,0],['option overrun',21,5],['bad MSS',21,3]]) {
  const bad = seg.slice(); bad[i] = n;
  rejects(`TCP ${name}`, !readSegment(bad));
}
seg.fill(0,22);
rejects('TCP zero MSS', !readSegment(seg));
const mock = new HomeNet({}, { mac: PEER, give: () => assert.fail('answered bad packet') });
const arp = bytes(0,1,8,0,6,4,0,1,...mac,192,168,1,100,0,0,0,0,0,0,192,168,1,1);
for (const [name, type, data, from = mac] of [
  ['runt Ethernet source', ARP, arp, bytes(2)], ['ARP sender mismatch', ARP, arp, PEER], ['short ARP', ARP, arp.slice(0,27)],
  ['invalid IPv4 checksum', IP, bytes(69,0,0,28,0,0,0,0,64,1,0,0,192,168,1,100,192,168,1,1,8,0,247,255,0,0,0,0)],
  ['bad IPv4 length', IP, bytes(69,0,0,60)], ['unknown ether type', 0x1234, arp],
]) {
  mock.take({ from, to: EVERYBODY, type, data });
  rejects(name, !mock.other && !mock.count);
}
rejects('short LLC', !packetOf({ body: bytes(170,170) }));
rejects('truncated DNS question', !mock.services[53].call(mock, bytes(0,1,1,0,0,1,0,0,0,0,0,0,10,1,2,3,4)));
rejects('short NTP', !mock.services[123].call(mock, bytes(35)));
const msg = keyMessage({ what: 0x8a, count: 1 }).data;
msg[98] = 1;
rejects('truncated EAPOL key data', !readKeyMessage(msg));
for (const path of ['https://example.com', '//host', '/x\r\nGET /', '/\\host']) assert.throws(() => getPage({ ip: 'local' }, path), /local path/);
const html = preview('<h1>OK</h1><img src="//host"><a href="/">a</a><style>x</style><script>x</script><meta http-equiv=refresh><svg onload=x>');
assert.ok(html.includes('<h1>OK</h1>'));
rejects('active HTML stripped', !/<(?:img|a |script|style|svg|meta http-equiv=refresh)/i.test(html));

function boot(id, sketch) {
  const bench = BENCHES[id];
  const files = Object.fromEntries(Object.entries(bench.engine).map(([k, url]) => [k, k === 'registers' ? JSON.parse(file(url)) : file(url)]));
  const path = `${process.argv[2]}/${bench.model.replace('-', '')}/${sketch}/${sketch}.ino.merged.bin`;
  const chip = new Esp32(bench, readImage('test.bin', new Uint8Array(readFileSync(path)), bench), files);
  const log = () => Buffer.from(chip.serialOut).toString().replaceAll('\r', '');
  let t = 0;
  function run(ms, until = () => false) {
    const end = t + ms;
    while (t < end && !chip.fault && !until()) chip.run((t += 10) / 1000, Infinity);
    if (sketch !== 'ble') assert.equal(chip.fault, null, `${chip.fault}\n${log()}`);
  }
  function page(path, expected) {
    let result;
    getPage(chip.air.networks[0], path, value => { result = value; });
    run(3000, () => result);
    assert.match(result?.status ?? '', / 200 /, JSON.stringify(result) + log());
    assert.match(result.body, expected);
    console.log(id, 'GET', path, result.status, result.body.length, 'bytes');
  }
  return { chip, air: chip.air, log, run, page };
}
const ssid = 'Villa Kunterbunt';
for (const id of ['esp32-devkitc','esp32-s3','esp32-c3']) {
  const { air, run, log, page } = boot(id, 'wifi');
  air.configure(ssid, 'Pippi & Herr Nilsson');
  run(11000, () => log().includes('serving'));
  console.log(id, log().slice(-260));
  assert.ok(air.home.member?.isIn && air.home.member.keys && air.home.member.count >= 2);
  assert.equal(air.homeNet.lease.ip.join('.'), '192.168.1.100');
  assert.match(log(), /STA_GOT_IP/);
  assert.ok(air.homeNet.names.has('pool.ntp.org') && air.homeNet.names.has('example.com'));
  assert.match(log(), /the time is 20\d\d-/);
  assert.ok(air.refused.has('192.168.1.1:80'));
  page('/', /lamp is off/);
  page('/lamp?on=1', /lamp is on/);
  assert.match(log(), /lamp 1/);
  const ap = boot(id, 'apwifi');
  ap.air.configure('Lamp-Setup', 'open sesame 42', true);
  ap.run(5000, () => ap.log().includes('guests: 1') && ap.air.guest.net.lease);
  console.log(id, ap.log().slice(-185), ap.air.guest.problem);
  assert.equal(ap.air.guest.state, 'in');
  assert.match(ap.log(), /guests: 1/);
  assert.equal(ap.air.networks[0].ip, '192.168.4.1');
  assert.ok(ap.air.guest.net.lease);
  ap.page('/', /Which Wi-Fi/);
  const now = boot(id, 'now');
  now.run(2000, () => now.log().includes('hello'));
  console.log(id, now.log().slice(-95));
  assert.equal(now.air.echo.count, 1);
  assert.equal(now.air.echo.last.hex, '68 65 6c 6c 6f');
  assert.match(now.log(), /TX 0/);
  assert.match(now.log(), /RX 02:48:57:00:03:01 hello/);
  if (id === 'esp32-devkitc') {
    const wrong = boot(id, 'wifi');
    wrong.air.configure(ssid, 'wrong test value');
    wrong.run(4000);
    rejects('wrong WPA2 passphrase', wrong.log().includes('STA_START') && !wrong.log().includes('STA_GOT_IP') && !wrong.air.networks.length && !wrong.air.homeNet.lease);
    const ble = boot(id, 'ble');
    ble.run(1000);
    rejects('real BLE init', ble.log().includes('starting BLE') && !ble.log().includes('BLE started') && /Bluetooth/.test(ble.chip.fault));
    console.log(ble.chip.fault);
  }
}
assert.ok(negatives >= 25);
console.log('PASS', negatives, 'negative controls');
