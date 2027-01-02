// Makes one .html file of a build guide: the 3D view and the guide of Hardwire together with the plan, so that it needs neither Hardwire nor a server nor the Internet. A page that is opened from a disk can't load
// any module, so all of them go into one script. share.js calls this in the page. Nothing in here needs a page, so tests/test_guide.mjs can run it in Node.js.

const STANDS = { 'js/api.js': 'js/packed.js', 'parts.json.js': 'js/packed.js' }; // in there, packed.js has what the server and the catalogue have here
const STYLES = ['tokens', 'ui', 'dialogs', 'workbench3d', 'build_guide', 'viewer'];
const LICENCES = { Hardwire: 'licenses/hardwire.txt', 'three.js': 'vendor/three.LICENSE', 'Icons from Lucide': 'licenses/lucide.txt', 'Icons from LobeHub': 'licenses/lobehub-icons.txt', Inter: 'vendor/fonts/inter.LICENSE', 'JetBrains Mono': 'vendor/fonts/jetbrains-mono.LICENSE' };

// ---- One script out of many modules --------------------------------------------------------

// What is between the braces of an import or an export: [[name, what it is called on the other side], ...]
const named = (list) => list.split(',').filter((one) => one.trim()).map((one) => {
  const [, name, as = name] = one.match(/^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/) ?? [];
  if (!name) throw new Error(`${one.trim()} is no name`);
  return [name, as];
});

// The code of a module as the inside of a function that returns what the module exports. It knows the forms in which our modules are written and refuses all others, so nobody gets a file that can't work.
// -> { code, gives: [[name, what it is in the code], ...], needs: Map(module -> the names that it wants from there) }
function unfold(name, text) {
  const [gives, needs] = [[], new Map()];
  const use = (path, names = []) => {
    const whole = new URL(path, `file:///${name}`).pathname.slice(1);
    const from = STANDS[whole] ?? whole;
    needs.set(from, [...(needs.get(from) ?? []), ...names]);
    return `$use('${from}')`;
  };
  const code = text
    .replace(/^import \{([^{}]*)\} from '([^']+)';$/gm, (_, list, path) => {
      const names = named(list);
      return `const { ${names.map(([one, as]) => (one === as ? one : `${one}: ${as}`)).join(', ')} } = ${use(path, names.map(([one]) => one))};`;
    })
    .replace(/^import (\w+) from '([^']+)';$/gm, (_, as, path) => `const ${as} = ${use(path, ['default'])}.default;`)
    .replace(/^export \{([^{}]*)\} from '([^']+)';$/gm, (_, list, path) => {
      const names = named(list);
      const from = use(path, names.map(([one]) => one));
      gives.push(...names.map(([one, as]) => [as, `${from}.${one}`]));
      return '';
    })
    .replace(/^export default /m, () => (gives.push(['default', '$default']), 'const $default = '))
    .replace(/^export (?=(?:async )?function\*? (\w+)|class (\w+))/gm, (_, made, kind) => (gives.push([made ?? kind, made ?? kind]), ''))
    .replace(/^export (?=const (?:(\w+)|\{([^{}]*)\}) = )/gm, (_, one, some) => {
      const names = one ? [one] : some.split(',').map((it) => it.split(':').at(-1).trim());
      gives.push(...names.map((it) => [it, it]));
      return '';
    })
    .replace(/(^|[;}\n])export ?\{([^{}]*)\};?\s*$/, (_, before, list) => (gives.push(...named(list).map(([one, as]) => [as, one])), before)) // at the end of a file that somebody else has packed
    .replace(/\bimport\('([^']+)'\)/g, (_, path) => use(path));
  const left = code.split('\n').find((line) => /^(?:import|export)\b/.test(line) || /^(?!\s*\/\/).*\bimport\s*(?:\(|\.meta)/.test(line));
  if (left) throw new Error(`${name} can\u2019t go into one file with the others: ${left.trim().slice(0, 100)}`);
  return { code, gives, needs };
}

// entry: the module that starts everything. read(path) -> the text of one of our files -> a script that needs no other
export async function bundle(entry, read) {
  const all = new Map();
  const add = async (name) => {
    if (all.has(name)) return;
    all.set(name, null); // it is on its way
    all.set(name, unfold(name, await read(name)));
    await Promise.all([...all.get(name).needs.keys()].map(add));
  };
  await add(entry);
  for (const [name, { needs }] of all) for (const [from, names] of needs) for (const one of names) if (!all.get(from).gives.some(([as]) => as === one)) throw new Error(`${name} wants ${one}, and ${from} doesn\u2019t have it`);
  const modules = [...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, { code, gives }]) => `'${name}'() {\n${code}\nreturn { ${gives.map(([as, what]) => (as === what ? as : `${as}: ${what}`)).join(', ')} };\n},`);
  return ["'use strict';", 'const $made = {};', 'const $use = (name) => ($made[name] ??= $all[name]());', 'const $all = {', ...modules, '};', `$use('${entry}');`].join('\n')
    .replace(/<(?=\/script|!--)/gi, '\\x3c'); // in the text of a script these would end it
}

// ---- The file ------------------------------------------------------------------------------

const plain = (text) => text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`);

// Our styles, with the fonts in them. load(path) -> one of our files as a data: address
async function styled(read, load) {
  const text = (await Promise.all(STYLES.map((name) => read(`css/${name}.css`)))).join('\n');
  const fonts = new Map(await Promise.all([...new Set(text.match(/(?<=url\(\.\.\/)[^)]+/g))].map(async (path) => [path, await load(path)])));
  return text.replace(/url\(\.\.\/([^)]+)\)/g, (_, path) => `url(${fonts.get(path)})`);
}

// guide: what contracts/guide.schema.json says. still: the same as plain HTML, for a program that runs no script, such as the preview of a phone -> the text of the file
export async function pack(guide, still, { read, load }) {
  const [script, style, icon, licences] = await Promise.all([
    bundle('js/viewer.js', read),
    styled(read, load),
    load('icon.svg'),
    Promise.all(Object.entries(LICENCES).map(async ([what, path]) => `${what}\n\n${(await read(path)).trim()}`)),
  ]);
  const mark = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)))));
  // Nothing may be loaded from anywhere or sent there, and only this one script may run
  const rules = `default-src 'none'; script-src 'sha256-${mark}'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<!-- A build guide from Hardwire, https://github.com/Keven-Crick/hardwire. It needs no Internet and sends nothing anywhere. Drop this file on Hardwire to change the build: Hardwire takes only the block
     hardwire-guide out of it. The licences of what shows it are at the end. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${rules}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="Hardwire ${plain(guide.made_with)}">
<title>${plain(guide.wiring.title ?? 'Build guide')}</title>
<link rel="icon" href="${icon}">
<style>
${style}
</style>
</head>
<body>
<script type="application/json" id="hardwire-guide">${JSON.stringify(guide).replaceAll('<', '\\u003c')}</script>
<div id="viewer"></div>
<script>${script}</script>
${still}
<script type="text/plain" id="licences">${licences.join('\n\n\n').replaceAll('</', '< /')}</script>
</body>
</html>
`;
}
