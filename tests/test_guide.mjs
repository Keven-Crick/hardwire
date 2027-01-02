// node tests/test_guide.mjs [GUIDE.json FILE.html]: packs all modules of the 3D view and the guide into one file, as the page does it, and looks at what comes out. With two names it makes such a file for test_guide.py.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { bundle, pack } from '../hardwire/static/js/pack.js';
import { beside, isWritable } from '../hardwire/static/js/paths.js';

const at = (path) => new URL(`../hardwire/static/${path}`, import.meta.url);
const files = {
  read: async (path) => (path.endsWith('.json.js') ? `export default ${await readFile(at(path.slice(0, -3)), 'utf8')}` : readFile(at(path), 'utf8')), // as static() in server.py sends it
  load: async (path) => `data:${path.endsWith('.svg') ? 'image/svg+xml' : 'font/woff2'};base64,${(await readFile(at(path))).toString('base64')}`,
};
const [from, to] = process.argv.slice(2);
const evil = 'A </script><script>alert(1)</script><!-- lamp & "more"';
const guide = from ? JSON.parse(await readFile(from, 'utf8')) : { format: 'hardwire-guide', version: 1, id: '0123456789abcdef', made_with: '1.4.0', wiring: { schema: 'hardwire-wiring/1', title: evil, parts: [], wires: [] }, catalog: { types: {} }, steps: [], bom: [], review: { problems: [] }, assets: { pictures: {}, files: {} } };

const page = await pack(guide, '<main class="guide paper"></main>', files);
if (to) await writeFile(to, page);

// The blocks of the file, found as a browser finds them: each ends at the first </script>
const blocks = [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script/gi)].map(([, kind, text]) => [kind.trim(), text]);
assert.deepEqual(blocks.map(([kind]) => kind), ['type="application/json" id="hardwire-guide"', '', 'type="text/plain" id="licences"']);
assert.deepEqual(JSON.parse(blocks[0][1]), guide); // whatever is written in the plan
if (!from) assert(page.includes('<title>A &#60;/script&#62;'));

// Only this script may run, and nothing can be loaded or sent
const rules = page.match(/Content-Security-Policy" content="([^"]+)"/)[1];
const mark = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(blocks[1][1]))).toString('base64');
assert(rules.startsWith(`default-src 'none'; script-src 'sha256-${mark}'; `), rules);
assert(!/https?:|\*|'self'|'unsafe-eval'|script-src[^;]*'unsafe-inline'/.test(rules), rules);
const rest = page.replace(/<script[\s\S]*?<\/script>/gi, '');
assert.deepEqual([...rest.matchAll(/\b(?:src|href)="(?!data:)[^"]*|url\((?!data:)[^)]*|@import/g)].map(([it]) => it), []);

new Script(blocks[1][1]); // it is one script: a module that is left over would be a mistake here
for (const name of ['workbench3d.js', 'build_guide.js', 'kicad.js', 'js/packed.js', 'vendor/three.js']) assert(blocks[1][1].includes(`\n'${name}'() {`), name);
for (const name of ['js/api.js', 'parts.json.js', 'js/share.js', 'js/pack.js']) assert(!blocks[1][1].includes(`\n'${name}'() {`), name);

// What the packer doesn't know it refuses, and it notices a name that isn't there
const some = (texts) => bundle('a.js', async (path) => texts[path]);
const run = async (texts) => new Script(`${await some(texts)}`).runInNewContext({ said: [], ...globalThis });
assert.equal(await run({ 'a.js': "import two, { one as eins } from './b/b.js';" }).catch((error) => error.message.slice(0, 41)), 'a.js can\u2019t go into one file with the othe');
for (const [text, why] of [['export let one = 1;', /can\u2019t go/], ['const it = import.meta.url;', /can\u2019t go/], ['await import(name);', /can\u2019t go/], ["import { two } from './b.js';", /wants two/], ['export * from "./b.js";', /can\u2019t go/]]) await assert.rejects(some({ 'a.js': text, 'b.js': 'export const one = 1;' }), why, text);
const told = [];
new Script(await some({
  'a.js': "import { one, two as zwei, Three } from './b/b.js';\nimport table from './t.json.js';\nimport {\n  four,\n} from './b/c.js';\ntell(one, zwei(), new Three().it, table.x, four);",
  'b/b.js': "export { four } from './c.js';\nexport const one = '</script>';\nexport function two() { return 2; }\nexport class Three { it = 3; }",
  'b/c.js': 'const x = { a: 4 };\nexport const { a: four } = x;',
  't.json.js': 'export default {"x": 5}',
})).runInNewContext({ tell: (...all) => told.push(...all) });
assert.deepEqual(told, ['</script>', 2, 3, 5, 4]);

// Only models that guide.py takes back go into a file, and what a .gltf needs is found
const names = { "models/Kevin's #1 (50%).stl": true, '\u5916\u58f3.stl': true, '../x.stl': false, 'a/.x.stl': false, 'what?.stl': false, 'con.stl': false, 'a /x.stl': false, 'a/b/c/d/e/f/g/h.stl': true, 'a/b/c/d/e/f/g/h/i.stl': false, [`${'x'.repeat(200)}.stl`]: false, 'x\u202egpj.stl': false };
assert.deepEqual(Object.fromEntries(Object.keys(names).map((name) => [name, isWritable(name)])), names);
assert.deepEqual([beside('models\\robot.gltf', '../tex/old%20wood.png'), beside('robot.gltf', './100%.png')], ['tex/old wood.png', '100%.png']);
console.log(`PASS one file of ${(page.length / 1e6).toFixed(1)} MB out of ${blocks[1][1].match(/^'[^']+'\(\) \{$/gm).length} modules`);
