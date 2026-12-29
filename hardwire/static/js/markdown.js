// Markdown to elements. It never parses HTML, so nothing an agent writes can become markup or script.
import { copyButton, h, isDrawn } from './dom.js';
import { state } from './store.js';

// Draws text into element. While a message streams, only its last block can still change, so those before it are neither read nor drawn again.
export function renderMarkdown(element, text) {
  const { before, index } = element.last && text.startsWith(element.last.before) ? element.last : { before: '', index: 0 };
  const blocks = splitBlocks(text.slice(before.length));
  blocks.forEach(({ source }, i) => {
    const old = element.children[index + i];
    if (old?.source === source) return;
    const code = old?.grow && fenced(source);
    const now = code && code.language === old.language ? old : block(source);
    now.source = source;
    if (now === old) old.grow(code.text);
    else if (old) old.replaceWith(now);
    else element.append(now);
  });
  while (element.children.length > index + blocks.length) element.lastChild.remove();
  element.last = { before: text.slice(0, before.length + (blocks.at(-1)?.start ?? 0)), index: index + Math.max(0, blocks.length - 1) };
}

// The same text without its marks, for a place with room for one line. A table becomes a row of its cells, and of a link its words
// stay, also if the text was cut off in the middle of it.
export const plain = (text) =>
  (/\|\s*:?--/.test(text) ? text.replace(/[\s|:-]*\|[\s|:-]*/g, ' · ').replace(/^ · | · $/g, '') : text)
    .replace(/!?\[([^\]]+)\]\([^)]*\)?/g, '$1')
    .replace(/\*\*|`+|^\s*(?:#+|[-*+]|\d+\.)\s/gm, '');

const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

// A block is a run of lines with no blank line, a whole code fence, or a whole list. -> [{ source, start }]
function splitBlocks(text) {
  const blocks = [];
  let lines = [];
  let fence = null;
  let at = 0;
  let start = 0;
  const flush = () => {
    if (lines.length) blocks.push({ source: lines.join('\n'), start });
    lines = [];
    start = at;
  };
  for (const whole of text.split('\n')) {
    const line = whole.replaceAll('\r', '');
    if (!lines.length) start = at;
    const mark = line.match(FENCE)?.[1];
    if (fence) {
      lines.push(line);
      if (mark && mark.startsWith(fence) && line.trim() === mark) {
        fence = null;
        flush();
      }
    } else if (mark && !LIST.test(lines[0] ?? '')) {
      flush();
      fence = mark;
      lines.push(line);
    } else if (!line.trim()) {
      flush();
    } else if (/^#{1,6}\s/.test(line)) {
      flush();
      lines.push(line);
      flush();
    } else {
      const startsList = LIST.test(line) && lines.length && !LIST.test(lines[0]);
      if (startsList) flush();
      lines.push(line);
    }
    at += whole.length + 1;
  }
  flush();
  return blocks;
}

// What is inside of a code fence, also of one that hasn't ended yet. null: this block is none
function fenced(source) {
  const lines = source.split('\n');
  const [, mark, language] = lines[0].match(FENCE) ?? [];
  if (!mark) return null;
  const isClosed = lines.length > 1 && lines.at(-1).trim() === mark;
  return { language, text: lines.slice(1, isClosed ? -1 : undefined).join('\n') };
}

function block(source) {
  const code = fenced(source);
  if (code) return codeBlock(code.text, code.language);
  const lines = source.split('\n');
  const heading = source.match(/^(#{1,6})\s+(.*?)\s*#*$/);
  if (heading) return h(`h${Math.min(4, heading[1].length + 1)}`, inline(heading[2]));
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(source)) return h('hr');
  if (lines.length > 1 && lines[0].includes('|') && /^[\s|:-]+$/.test(lines[1]) && lines[1].includes('-')) return table(lines);
  if (lines.every((line) => /^\s*>/.test(line))) {
    const quote = h('blockquote');
    renderMarkdown(quote, lines.map((line) => line.replace(/^\s*>\s?/, '')).join('\n'));
    return quote;
  }
  if (LIST.test(lines[0])) return list(lines);
  return h('p', inline(source));
}

// Nesting follows indentation. A line that isn't an item continues the one above it.
function list(lines) {
  const items = [];
  for (const line of lines) {
    const [, indent, marker, body] = line.match(LIST) ?? [];
    if (marker) items.push({ depth: indent.length, ordered: /\d/.test(marker), start: parseInt(marker, 10), body });
    else if (items.length) items.at(-1).body += `\n${line.trim()}`;
  }
  const build = (from, depth) => {
    const { ordered, start } = items[from];
    const root = h(ordered ? 'ol' : 'ul', ordered && start > 1 ? { start } : {});
    let i = from;
    while (i < items.length && items[i].depth >= depth) {
      if (items[i].depth > depth && root.lastChild) {
        const [child, next] = build(i, items[i].depth);
        root.lastChild.append(child);
        i = next;
        continue;
      }
      const task = items[i].body.match(/^\[([ xX])\]\s+([\s\S]*)$/);
      root.append(
        task
          ? h('li.task', h('input.check', { type: 'checkbox', disabled: true, checked: task[1] !== ' ', 'aria-label': task[1] === ' ' ? 'To do' : 'Done' }), h('span', inline(task[2])))
          : h('li', inline(items[i].body)),
      );
      i++;
    }
    return [root, i];
  };
  return build(0, items[0].depth)[0];
}

function table(lines) {
  const cells = (line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replaceAll('\\|', '|'));
  const align = cells(lines[1]).map((rule) => (/^:-+:$/.test(rule) ? 'center' : /-:$/.test(rule) ? 'right' : ''));
  const row = (tag, line) => h('tr', cells(line).map((cell, i) => h(tag, { style: align[i] ? { 'text-align': align[i] } : {} }, inline(cell))));
  return h('div.table', h('table', h('thead', row('th', lines[0])), h('tbody', lines.slice(2).map((line) => row('td', line)))));
}

// The address of a link should have no spaces outside of <>. A path that ends like a file may, because agents often write it so.
const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*(?!\*)|__([\s\S]+?)__(?!\w)|\*([^\s*](?:[^*]*[^\s*])?)\*|(?<!\w)_([^\s_](?:[^_]*[^\s_])?)_(?!\w)|~~([\s\S]+?)~~|(?:!\[([^\]]*)\]|\[([^\]]+)\])\((<[^<>\n]+>|\S+?|[^\s()<>"][^()<>"\n]*\.\w{1,6}(?::\d+)*)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;

function inline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const address = m[10]?.replace(/^<|>$/g, '');
    if (m[2]) out.push(h('code', m[2].trim()));
    else if (m[3] ?? m[4]) out.push(h('strong', inline(m[3] ?? m[4])));
    else if (m[5] ?? m[6]) out.push(h('em', inline(m[5] ?? m[6])));
    else if (m[7]) out.push(h('del', inline(m[7])));
    else if (m[8] !== undefined) out.push(picture(address, m[8]));
    else if (m[9]) out.push(link(address, inline(m[9])));
    else out.push(link(m[11], m[11]));
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// A link to the web or to a file of the project. Any other address, such as javascript:, stays as text.
function link(address, label) {
  if (/^https?:\/\//i.test(address)) return h('a', { href: address, target: '_blank', rel: 'noopener noreferrer' }, label);
  const file = fileAt(address);
  return file ? h('a', { href: file.url, download: file.name, title: file.path }, label) : h('span', { title: address }, label);
}

// A file in the folder of the chat on screen, as agents write its address: relative, whole or as file://, some with a line number behind it.
function fileAt(address) {
  const path = address.replace(/#.*$|(?::\d+){1,2}$/, '');
  if (!path || /^(?!file:)[a-z][a-z+.-]+:|^\/\//i.test(path)) return null;
  return { path, name: path.split(/[\\/]/).pop(), url: `/api/file?${new URLSearchParams({ session: state.session, path })}` };
}

// A picture of the project. One on the web stays a link: fetching it would tell its owner that you read this.
function picture(address, name) {
  const file = fileAt(address);
  if (!file) return link(address, name || address);
  const missing = ({ target }) => target.parentElement.replaceWith(link(address, name || address));
  return h('button.shot', { type: 'button', 'aria-label': `Open ${name || 'picture'}` }, h('img', { src: file.url, alt: name, onerror: missing }));
}

// ---- Code ----------------------------------------------------------------------------------

// grow(text) shows the same code once more of it has arrived. Lines that were complete stay, so one can select in them and scroll meanwhile.
export function codeBlock(text, language = '') {
  const code = h('code');
  const pre = h('pre', code);
  const figure = h('figure.code', h('figcaption', h('span', language.toLowerCase() || 'text'), copyButton(() => text, 'Copy code')), pre);
  let settled = ''; // the lines whose colours nothing after them can change
  let lines; // the block with the last of them. When a block changes, a browser lays out all of it again, so they are in several.
  let nodes; // how many of its nodes hold them
  const next = () => {
    lines = code.appendChild(h('span.lines'));
    nodes = 0;
  };
  const draw = () => {
    if (!lines || !text.startsWith(settled)) {
      code.replaceChildren();
      settled = '';
      next();
    }
    while (lines.childNodes.length > nodes) lines.lastChild.remove();
    const pieces = text.length > 60_000 ? [text.slice(settled.length)] : highlight(text.slice(settled.length), language);
    const last = pieces.findLastIndex((piece) => typeof piece === 'string' && piece.includes('\n')); // a line that ends inside of a comment isn't complete
    if (last >= 0) {
      const end = pieces[last].lastIndexOf('\n') + 1;
      const complete = [...pieces.splice(0, last), pieces[0].slice(0, end)];
      pieces[0] = pieces[0].slice(end);
      settled += complete.map((piece) => piece.textContent ?? piece).join('');
      lines.append(...complete);
      nodes += complete.length;
      if (nodes > 150) next();
    }
    lines.append(...pieces);
    pre.classList.toggle('drawn', isDrawn(text));
  };
  draw();
  return Object.assign(figure, {
    language,
    grow(more) {
      const isAtEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight <= 1;
      text = more;
      draw();
      if (isAtEnd) pre.scrollTop = pre.scrollHeight;
    },
  });
}

const HASH_COMMENTS = /^(py|python|sh|bash|shell|zsh|console|yaml|yml|toml|ini|cmake|make|makefile|dockerfile)$/i;
const PLAIN = /^(text|txt|log|output|)$/i;
const KEYWORDS =
  'as asm async await bool break case catch char class const constexpr continue def default del do double elif else enum except export extern false finally float for from function global if import in inline int int16_t int32_t int8_t is lambda let long new None not null nullptr or and pass private public raise return self short signed sizeof static struct super switch template this throw true True False try typedef uint16_t uint32_t uint8_t union unsigned using var void volatile while with yield';
const rules = (comment) =>
  new RegExp(
    `(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*')|\\b(0x[\\da-fA-F]+|0b[01]+|\\d+(?:\\.\\d+)?)\\b|\\b(${KEYWORDS.replaceAll(' ', '|')})\\b|(^[ \\t]*#\\w+)|\\b([A-Za-z_]\\w*)(?=\\()`,
    'gm',
  );
const SLASH = rules('//[^\\n]*|/\\*[\\s\\S]*?\\*/|(?<!\\S)/\\*[\\s\\S]*'); // the last: a comment whose end is still on its way
const HASH = rules('#[^\\n]*');
const KINDS = ['comment', 'string', 'number', 'keyword', 'keyword', 'name'];

function highlight(code, language) {
  if (PLAIN.test(language)) return [code];
  const out = [];
  let last = 0;
  for (const m of code.matchAll(HASH_COMMENTS.test(language) ? HASH : SLASH)) {
    if (m.index > last) out.push(code.slice(last, m.index));
    out.push(h(`span.c-${KINDS[m.slice(1).findIndex((part) => part !== undefined)]}`, m[0]));
    last = m.index + m[0].length;
  }
  out.push(code.slice(last));
  return out;
}
