// One session's conversation. Thread turns the event log into items; ThreadView draws them.
// Nothing derived is stored: replaying the log rebuilds the same chat, live or after a reload.
import { button, clock, copyButton, count, dot, duration, endOf, fill, Follower, h, iconButton, write } from './dom.js';
import { icon } from './icons.js';
import { codeBlock, renderMarkdown } from './markdown.js';

export class Thread {
  seq = 0;
  items = [];
  tools = new Map();
  permissions = new Map();
  commands = [];
  options = null; // the agent's own settings: model, reasoning, permission mode
  usage = null; // { used, size } in tokens
  turn = null; // { at } while the agent is working

  // onChange(item) runs for an item that was added or changed, and with no argument for anything else.
  constructor(onChange = () => {}) {
    this.onChange = onChange;
  }

  apply({ seq, at, kind, data }) {
    if (seq <= this.seq) return;
    this.seq = seq;
    this.at = at;
    if (kind === 'acp') this.update(data);
    else if (kind === 'prompt') {
      this.turn ??= { at }; // one that comes during a turn was taken in there, and the turn goes on
      this.add({ type: data.from === 'helpers' ? 'answers' : 'user', blocks: data.prompt });
    } else if (kind === 'permission') {
      const known = this.tools.get(data.toolCall.toolCallId)?.call; // the question only has what is new, and the diff may have come before
      const item = this.add({ type: 'permission', ...data, toolCall: { ...known, ...data.toolCall }, outcome: null });
      this.permissions.set(data.id, item);
    } else if (kind === 'permission_result') {
      const item = this.permissions.get(data.id);
      if (item) this.touch(Object.assign(item, { outcome: data.outcome }));
    } else if (kind === 'stop') {
      this.finish();
      if (data.stopReason !== 'end_turn') this.add({ type: 'stop', reason: data.stopReason });
    } else if (kind === 'error') {
      this.finish();
      this.add({ type: 'error', ...data });
    } else if (kind === 'agent') {
      this.options = null; // the new agent reports its own
      this.usage = null;
      this.add({ type: 'rule', text: `${data.name} answers from here` });
    } else if (kind === 'target') {
      this.add({ type: 'rule', text: data.target ? `On ${data.name} from here` : 'No board from here' });
    } else if (kind === 'voice') {
      const item = { type: 'voice', at, ...data };
      this.items.push(item); // not add(): what the agent is doing goes on around it
      this.touch(item);
    }
    this.onChange();
  }

  update(u) {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        if (u.content.type !== 'text') return void this.add({ type: 'media', block: u.content });
        const { last } = this;
        const same = last?.type === 'text' && (!u.messageId || last.messageId === u.messageId);
        const item = same ? last : this.add({ type: 'text', messageId: u.messageId, text: '' });
        item.text += u.content.text;
        item.until = this.at;
        return this.touch(item);
      }
      case 'agent_thought_chunk': {
        const work = this.work();
        const last = work.rows.at(-1);
        const row = last?.kind === 'thought' ? last : work.rows[work.rows.push({ kind: 'thought', text: '', at: this.at }) - 1];
        row.text += u.content.text ?? '';
        return this.touch(work);
      }
      case 'tool_call':
      case 'tool_call_update': {
        let tool = this.tools.get(u.toolCallId);
        if (!tool) {
          const work = this.work();
          tool = { kind: 'tool', work, at: this.at, call: { status: 'pending' } };
          work.rows.push(tool);
          this.tools.set(u.toolCallId, tool);
        }
        for (const [key, value] of Object.entries(u)) if (value !== null && value !== undefined) tool.call[key] = value;
        if (['completed', 'failed'].includes(tool.call.status)) tool.until ??= this.at;
        return this.touch(tool.work);
      }
      case 'plan': {
        const plan = this.items.findLast((item) => item.type === 'plan' && item.turn === this.turn) ?? this.add({ type: 'plan', turn: this.turn });
        plan.entries = u.entries;
        return this.touch(plan);
      }
      case 'usage_update':
        this.usage = { used: u.used, size: u.size };
        return;
      case 'available_commands_update':
        this.commands = u.availableCommands;
        return;
      case 'config_option_update':
        this.options = u.configOptions;
        return;
      case 'compaction_update':
        if (u.status === 'completed') this.add({ type: 'rule', text: 'The agent summarised the chat up to here' });
        return;
      case 'notice':
        return void this.add({ type: 'notice', severity: u.severity, title: u.title, description: u.description });
    }
  }

  // The open group of thoughts and tool calls, or a new one if text came since.
  work() {
    const { last } = this;
    return last?.type === 'work' ? last : this.add({ type: 'work', rows: [] });
  }

  add(item) {
    this.closeWork();
    item.at = this.at;
    this.items.push(item);
    this.touch(item);
    return item;
  }

  closeWork() {
    const { last } = this;
    if (last?.type !== 'work' || last.until) return;
    last.until = this.at;
    this.touch(last);
  }

  finish() {
    this.closeWork();
    // A tool still open when the turn ends never got a result.
    for (const tool of this.tools.values()) {
      if (tool.until) continue;
      tool.until = this.at;
      tool.call.status = 'stopped';
      this.touch(tool.work);
    }
    this.turn = null;
    const { last } = this;
    if (last?.type === 'text') this.touch(Object.assign(last, { final: true }));
  }

  touch(item) {
    this.onChange(item);
  }

  // Where the agent is. What is said in a call can come in the middle of an answer and doesn't end it.
  get last() {
    return this.items.findLast((item) => item.type !== 'voice');
  }

  get lastText() {
    return this.items.findLast((item) => item.type === 'text')?.text ?? '';
  }
}

// ---- Drawing -------------------------------------------------------------------------------

const TEXT_FILE = /\.(ino|c|cc|cpp|h|hpp|s|ld|rs|py|js|ts|html|css|sh|json|ya?ml|toml|ini|cmake|csv|md|txt|log)$|^(CMakeLists\.txt|Makefile|LICENSE)$/i;

export class ThreadView {
  constructor(thread, actions) {
    this.thread = thread;
    this.actions = actions; // { session(), permit(item, optionId), chooseModel(), signIn(agent), zoom(src), read(link), changed(), scrolled(atEnd) }
    this.nodes = new Map();
    this.dirty = new Set(thread.items);
    this.list = h('div.messages', { role: 'log', 'aria-label': 'Conversation' });
    this.working = h('div.working', dot('working'), h('span'));
    this.element = h('div.thread', { tabIndex: -1 }, this.list, this.working);
    this.end = new Follower(this.element, (isInView) => this.actions.scrolled(isInView));
    this.element.addEventListener('load', () => this.end.keep(), true); // a picture takes its room only once it is there
    // Whoever opens something wants to read it, so the view stays there. If the end is still in sight, it goes along with that as far as both fit.
    this.element.addEventListener('toggle', ({ target }) => {
      this.end.set(false);
      requestAnimationFrame(() => {
        this.end.look();
        this.end.held = target.open ? target : null;
      });
    }, true);
    // Pictures, and the text files that an answer names, open on the page. Other files get saved.
    this.element.addEventListener('click', (event) => {
      const shot = event.target.closest('.prose .shot');
      const file = event.target.closest('.prose a[download]');
      if (shot) this.actions.zoom(shot.firstChild.src);
      if (!file || !TEXT_FILE.test(file.download)) return;
      event.preventDefault();
      this.actions.read(file);
    });
    thread.onChange = (item) => {
      if (item) this.dirty.add(item);
      this.schedule();
    };
    this.ticker = setInterval(() => this.thread.turn && this.tick(), 1000);
    this.draw();
  }

  close() {
    clearInterval(this.ticker);
    this.thread.onChange = () => {};
    this.element.remove();
  }

  // At most once per frame, however many tokens arrived.
  schedule() {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      this.draw();
      this.actions.changed();
    });
  }

  draw() {
    for (const item of this.dirty) {
      let node = this.nodes.get(item);
      if (!node) {
        node = DRAW[item.type].call(this, item);
        this.nodes.set(item, node);
        this.list.append(node.element);
      }
      node.update?.();
    }
    this.dirty.clear();
    this.tick();
    this.end.keep();
  }

  tick() {
    const { turn, last } = this.thread;
    const { status, turn_started_at: since } = this.actions.session() ?? {};
    const waits = status === 'waiting' && (turn ? 'Waiting until another helper is done' : 'Waiting for its helpers');
    const asks = status === 'needs_you' || (last?.type === 'permission' && !last.outcome); // two messages say so, and either can come first
    // An open group shows its own timer. Text that is still arriving speaks for itself.
    const quiet = turn && last && !asks && last.type !== 'work' && !(last.type === 'text' && Date.now() - last.until < 1500);
    this.working.hidden = !waits && !quiet;
    if (waits || quiet) write(this.working.lastChild, waits || `Working for ${duration(Date.now() - (since ?? turn.at))}`);
    if (turn && last?.type === 'work') this.nodes.get(last)?.update();
    for (const tool of this.thread.tools.values()) if (!tool.until && tool.work !== last) this.nodes.get(tool.work)?.update(); // a message came while it runs
  }
}

const isPicture = (block) => block.type === 'image' || !!block.small || (/^image\/(png|jpeg|gif|webp)$/.test(block.mimeType) && block.uri?.startsWith('/api/attachments/'));

function picture(view, block) {
  const src = block.data ? `data:${block.mimeType};base64,${block.data}` : (block.small ?? block.uri);
  return h('button.shot', { type: 'button', 'aria-label': `Open ${block.name ?? 'image'}`, onclick: () => view.actions.zoom(src) }, h('img', { src, alt: block.name ?? '' }));
}

const DRAW = {
  user(item) {
    const text = item.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const pictures = item.blocks.filter(isPicture).map((b) => picture(this, b));
    const isMention = (b) => b.uri.startsWith('file://') && text.includes(`@${b.name}`);
    const files = item.blocks.filter((b) => b.type === 'resource_link' && !isPicture(b) && !isMention(b)).map((b) => h('span.file-chip', { title: b.uri }, icon('file', 13), b.name ?? b.uri.split('/').pop()));
    const body = h('div.prose');
    renderMarkdown(body, text);
    const [how, why] = { aloud: ['Said aloud', 'You said this in a call'], relayed: ['Passed on by the voice', 'The voice you talked with has put this into words'] }[item.blocks.find((b) => b.voice)?.voice] ?? [];
    return {
      element: h('article.message.user', pictures.length > 0 && h('div.shots', { dataset: { count: pictures.length } }, pictures), files.length > 0 && h('div.files', files), text && body, h('footer', how && h('span.by-voice', { title: why }, icon('call', 11), how), h('time', clock(item.at)))),
    };
  },

  // Said in a call, and not a message to the agent
  voice({ who, text }) {
    const isUser = who === 'user';
    return { element: h('p.spoken', { ariaLive: 'off', dataset: { who } }, icon(isUser ? 'mic' : 'speaker', 13), h('span.sr', isUser ? 'You said:' : 'The voice said:'), h('span', text)) };
  },

  // What helpers have answered, each in a block of its own. The first line of it says who, and how it ended.
  answers(item) {
    const answers = item.blocks.map(({ text }) => {
      const [first, ...rest] = text.split('\n');
      return [first.replace(/^Your h/, 'H').replace(/:$/, ''), rest.join('\n')];
    });
    const isOne = answers.length === 1;
    const body = h('div.prose');
    renderMarkdown(body, answers.map(([who, said]) => (isOne ? said || who : `**${who}**\n\n${said}`)).join('\n\n'));
    return { element: h('details.worked', h('summary', icon('branch', 14), h('span', isOne ? answers[0][0] : `${answers.length} helpers have answered`), icon('chevron', 14)), body) };
  },

  text(item) {
    const body = h('div.prose');
    const save = () => {
      const a = h('a', { href: URL.createObjectURL(new Blob([item.text], { type: 'text/markdown' })), download: 'reply.md' });
      a.click();
      URL.revokeObjectURL(a.href);
    };
    const element = h('article.message.agent', body, h('footer', copyButton(() => item.text, 'Copy reply'), iconButton('download', 'Save as Markdown', save), h('time', clock(item.at))));
    return {
      element,
      update: () => {
        renderMarkdown(body, item.text);
        element.classList.toggle('final', !!item.final);
      },
    };
  },

  media(item) {
    return { element: h('article.message.agent', isPicture(item.block) ? picture(this, item.block) : h('p.aside', `The agent sent ${item.block.type} content that this page can't show.`)) };
  },

  work(item) {
    const label = h('span');
    const rows = h('div.worked-rows');
    const element = h('details.worked', h('summary', label, icon('chevron', 14)), rows);
    const drawn = new Map();
    const update = () => {
      const calls = item.rows.filter((row) => row.kind === 'tool');
      const live = !item.until || calls.some((row) => !row.until);
      const failed = calls.filter((row) => row.call.status === 'failed').length;
      const now = live && calls.findLast((row) => !row.until);
      const [does, did] = calls.length ? ['Working', 'Worked'] : ['Thinking', 'Thought'];
      const took = duration((live ? Date.now() : Math.max(item.until, ...calls.map((row) => row.until))) - item.at);
      const facts = [
        `${live ? does : did}${took === '0s' ? '' : ` for ${took}`}`,
        now ? toolTitle(now.call).join(' ') : calls.length && `${calls.length} tool call${calls.length > 1 ? 's' : ''}`,
        failed && `${failed} failed`,
      ];
      write(label, facts.filter(Boolean).join(' · '));
      element.classList.toggle('live', live);
      if (!element.open) return; // a closed group costs nothing to keep
      for (const row of item.rows) {
        if (!drawn.has(row)) {
          drawn.set(row, row.kind === 'thought' ? thoughtRow(row) : toolRow(this, row));
          rows.append(drawn.get(row).element);
        }
        drawn.get(row).update();
      }
    };
    element.addEventListener('toggle', update);
    return { element, update };
  },

  plan(item) {
    const list = h('ul');
    return {
      element: h('section.plan', { 'aria-label': 'Plan' }, list),
      update: () => list.replaceChildren(...item.entries.map((entry) => h('li', { dataset: { status: entry.status } }, entry.status === 'completed' ? icon('check', 13) : dot(entry.status === 'in_progress' ? 'working' : 'off'), entry.content))),
    };
  },

  // A question about something the agent wants to do. Once it is answered, one line stays.
  permission(item) {
    const element = h('section.card', { dataset: { from: item.from } });
    const update = () => {
      const { title, body, line } = question(this, item.toolCall);
      if (!item.outcome) {
        const answers = item.options.map((o) => button(o.name, () => this.actions.permit(item, o.optionId), { kind: o.kind === 'allow_once' ? 'primary' : 'tonal' }));
        element.replaceChildren(h('header', icon('shield', 16), h('strong', title)), ...body, h('footer', answers));
        return;
      }
      const picked = item.options.find((o) => o.optionId === item.outcome.optionId);
      element.className = 'answered';
      element.replaceChildren(icon(picked?.kind.startsWith('allow') ? 'check' : 'x', 14), line, h('span', picked?.name ?? 'Not answered'));
    };
    return { element, update };
  },

  stop(item) {
    const words = {
      cancelled: 'You stopped this turn.',
      refusal: 'The model declined this request. You can send it to another model.',
      max_tokens: 'The reply hit the length limit. Send “continue” to carry on.',
      max_turn_requests: 'The agent hit its limit of steps for one turn. Send “continue” to carry on.',
    };
    return { element: h('p.aside', words[item.reason] ?? `The turn ended: ${item.reason}.`, item.reason === 'refusal' && button('Choose another model', () => this.actions.chooseModel())) };
  },

  error(item) {
    return { element: h('p.aside.error', { role: 'alert' }, icon('warn', 14), h('span', item.message), item.sign_in && button('Sign in', () => this.actions.signIn(item.sign_in))) };
  },

  notice(item) {
    return { element: h('p.aside', { dataset: { severity: item.severity } }, icon('info', 14), h('span', item.title, item.description && ` ${item.description}`)) };
  },

  rule(item) {
    return { element: h('p.rule', h('span', item.text)) };
  },
};

// ---- Tool calls ----------------------------------------------------------------------------

const KIND_ICON = { read: 'file', edit: 'edit', delete: 'trash', move: 'move', search: 'search', execute: 'terminal', think: 'brain', fetch: 'globe', switch_mode: 'swap' };
const VERB_ICON = { find: 'search', flash: 'zap', dump: 'download', build: 'wrench', simulate: 'play', monitor: 'terminal', reset: 'reset', probe: 'usb', screenshot: 'image', pins: 'cpu', erase: 'trash', wiring: 'cable', helper: 'branch', rea: 'scan', sculta: 'cube' };

// Hardwire's own tools are find {query} and run {name, arguments}. Agents wrap them in different ways, so look
// one level down too, and show the verb with what it is about.
function toolTitle(call) {
  const title = (call.title ?? call.name ?? 'Tool').replace(/^mcp__\w+?__/, '');
  const inputs = [call.rawInput, call.rawInput?.arguments].filter((input) => input && typeof input === 'object');
  const run = inputs.find((input) => typeof input.name === 'string' && input.arguments && typeof input.arguments === 'object');
  if (run) return [run.name, words(run.arguments)].filter(Boolean);
  const query = inputs.find((input) => typeof input.query === 'string')?.query;
  return query && !title.includes(query) ? [title, query] : [title];
}
const words = (args) =>
  Object.values(args)
    .filter((value) => typeof value === 'string' || typeof value === 'number')
    .join(' ')
    .slice(0, 90);

// A row stays the same element while it grows, so you can open it, scroll it and select in it meanwhile.
function thoughtRow(row) {
  const body = h('div.thought');
  let shown = 0;
  const update = () => {
    if (shown < row.text.length) body.append(row.text.slice(shown));
    shown = row.text.length;
  };
  return { element: h('details.row', h('summary', icon('brain', 14), h('span', 'Thought'), icon('chevron', 13)), body), update };
}

function toolRow(view, row) {
  const { call } = row;
  const summary = h('summary');
  const body = h('div.row-body');
  const element = h('details.row', summary, body);
  let shown = '';
  const update = () => {
    const now = JSON.stringify([element.open, call.status, call.title, call.content?.length, call.rawOutput !== undefined]);
    if (now === shown) return;
    shown = now;
    const [title, about] = toolTitle(call);
    const glyph = VERB_ICON[title.split(':')[0]] ?? KIND_ICON[call.kind] ?? 'wrench'; // rea:decompile and the like share one
    const took = row.until ? row.until - row.at : 0;
    const status = { completed: icon('check', 13), failed: icon('x', 13), stopped: 'stopped' }[call.status] ?? dot('working');
    element.dataset.status = call.status;
    fill(summary, icon(glyph, 14), h('span', title), about && h('code', about), h('span.row-end', took >= 1000 && duration(took), status), icon('chevron', 13));
    if (element.open) fill(body, details(view, call)); // a closed one costs nothing
  };
  element.addEventListener('toggle', update);
  return { element, update };
}

const isDiff = (entry) => entry.type === 'diff';

function details(view, call) {
  const parts = [];
  const input = call.rawInput?.arguments ?? call.rawInput;
  const isSaid = call.content?.some(isDiff); // better than the fields it was made from could
  if (typeof input?.command === 'string') parts.push(codeBlock(input.command, 'sh'));
  else if (!isSaid && input && typeof input === 'object' && Object.keys(input).length) parts.push(codeBlock(JSON.stringify(input, null, 2), 'json'));
  for (const [i, entry] of (call.content ?? []).entries()) {
    const next = call.content[i + 1];
    if (isDiff(entry)) parts.push(diff(entry));
    else if (entry.type === 'content' && isPicture(entry.content)) parts.push(picture(view, entry.content));
    else if (next?.type === 'content' && isPicture(next.content) && /^https:\S+$/.test(entry.content?.text)) continue; // the address of that picture, for the agent
    else if (entry.type === 'content' && entry.content.type === 'text') parts.push(codeBlock(entry.content.text.replace(/^```\w*\n([\s\S]*?)\n?```\s*$/, '$1')));
  }
  if (!call.content?.length && call.rawOutput !== undefined) parts.push(codeBlock(typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput, null, 2), 'json'));
  return parts.length ? parts : h('p.aside', 'No output.');
}

// What a permission is about: its title, everything the answer depends on, and the line that stays afterwards. Nothing in the
// body is shortened, because nobody should agree to something that is cut off.
function question(view, call) {
  const input = call.rawInput?.arguments ?? call.rawInput;
  const { command: words, ...rest } = input && typeof input === 'object' ? input : {};
  const command = Array.isArray(words) ? words.join(' ') : typeof words === 'string' ? words : null;
  const given = call.title?.replace(/^`([\s\S]*)`$/, '$1');
  const [verb, about] = toolTitle(call);
  const isCommand = !!command && (!given || given === command);
  const isVerb = !!about || !!call.rawInput?.arguments; // some need no arguments
  const title = isCommand ? 'Run this command?' : isVerb ? `Use “${verb}”?` : (given ?? 'The agent asks for permission');

  const body = command ? [codeBlock(command, 'sh')] : [];
  const content = call.content ?? [];
  for (const entry of content) {
    if (isDiff(entry)) body.push(diff(entry, true));
    else if (entry.type === 'content' && isPicture(entry.content)) body.push(picture(view, entry.content));
    else if (entry.type === 'content' && entry.content.type === 'text') {
      const text = h('div.prose');
      renderMarkdown(text, entry.content.text);
      body.push(text);
    }
  }
  // A diff says it better than the fields it was made from.
  if (Object.keys(rest).length && !content.some(isDiff)) {
    const isShort = Object.values(rest).every((value) => ['string', 'number', 'boolean'].includes(typeof value) && !/\n|.{200}/.test(value));
    body.push(isShort ? h('dl.facts', Object.entries(rest).map(([key, value]) => fact(key, value))) : codeBlock(JSON.stringify(rest, null, 2), 'json'));
  }
  const line = isCommand ? h('code.clip', { title: command }, command) : h('span.clip', { title: given ?? '' }, isVerb ? [verb, about].filter(Boolean).join(' ') : title);
  return { title, body, line };
}

const AROUND = 3; // unchanged lines on each side of a change

// The changed lines and those around them.
function diff({ path, oldText, newText }, isWholePath = false) {
  const lines = compare(linesOf(oldText), linesOf(newText));
  const isNear = lines.map((_, i) => lines.slice(Math.max(0, i - AROUND), i + AROUND + 1).some(([mark]) => mark !== ' '));
  const row = ([mark, text], i) => {
    if (isNear[i]) return h(`span.line${{ '+': '.added', '-': '.removed' }[mark] ?? ''}`, `${mark} ${text}\n`);
    return isNear[i - 1] && isNear.includes(true, i) && h('span.line.left-out', '⋯\n');
  };
  const total = (sign) => lines.filter(([mark]) => mark === sign).length;
  return h('figure.code', h('figcaption', h('span', { title: path }, isWholePath ? path : endOf(path, 2)), h('span.tally', `+${total('+')} −${total('-')}`)), h('pre', h('code', lines.map(row))));
}

// A line break at the end doesn't begin another line.
const linesOf = (text) => (text ? text.replace(/\n$/, '').split('\n') : []);
const marked = (mark, lines) => lines.map((line) => [mark, line]);

// Both texts in one: ['-', line] is only in a, ['+', line] only in b, and [' ', line] in both.
function compare(a, b) {
  let head = 0;
  while (head < a.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  return [...marked(' ', a.slice(0, head)), ...between(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...marked(' ', a.slice(a.length - tail))];
}

function between(a, b) {
  if (a.length * b.length > 4e6) return [...marked('-', a), ...marked('+', b)]; // it would take too long
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width); // how many lines a from i on and b from j on share, in the same order
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
  }
  const lines = [];
  let [i, j] = [0, 0];
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push([' ', a[i]]);
      i++;
      j++;
    } else if (common[(i + 1) * width + j] >= common[i * width + j + 1]) lines.push(['-', a[i++]]);
    else lines.push(['+', b[j++]]);
  }
  return [...lines, ...marked('-', a.slice(i)), ...marked('+', b.slice(j))];
}

// One named value. Only a hash is cut on screen, and it is whole on copy.
export function fact(key, value) {
  const name = key.replaceAll('_', ' ').replace('sha256', 'SHA-256');
  let shown = String(value);
  if (/offset|address/.test(key) && typeof value === 'number') shown = `0x${value.toString(16)}`;
  else if (/^(size|length|bytes)$/.test(key) && typeof value === 'number') shown = `${value.toLocaleString()} bytes`;
  const long = /^[0-9a-f]{40,}$/i.test(shown);
  return h('div', h('dt', name), h('dd', { title: long ? shown : '' }, long ? `${shown.slice(0, 16)}…${shown.slice(-8)}` : shown, long && copyButton(() => shown, `Copy ${name}`)));
}

export const contextShare = (usage) => (usage?.size ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : null);
export const contextWords = (usage) => (usage?.size ? `${count(usage.used)} of ${count(usage.size)} tokens` : 'The agent has not reported its context use yet');
