// Building blocks for the interface: elements, menus, dialogs, and how numbers and times are written.
import { photoAt, pictureAt } from './api.js';
import { icon } from './icons.js';

export { s } from './svg.js';

const present = (children) => children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false);

// h('button.send', { title: 'Send', onclick }, child, ...). Properties are optional, and so is every child: null and false are left out.
export function h(spec, ...rest) {
  const [tag, ...classes] = spec.split('.');
  const element = document.createElement(tag || 'div');
  if (classes.length) element.className = classes.join(' ');
  const isProps = rest[0] && typeof rest[0] === 'object' && !(rest[0] instanceof Node) && !Array.isArray(rest[0]);
  const props = isProps ? rest.shift() : {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'dataset') Object.assign(element.dataset, value);
    else if (key === 'style') for (const [name, v] of Object.entries(value)) element.style.setProperty(name, v);
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key in element) element[key] = value;
    else if (value !== false) element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...present(rest));
  return element;
}

// Puts these children in place of what an element holds now. The element's own replaceChildren() would write "null" and "false".
export const fill = (element, ...children) => element.replaceChildren(...present(children));

// The same, but only if there is something new to show. key: everything that draw() depends on. The page hears of a change all the time, and most of
// them don't concern most of it.
export function keep(element, key, draw) {
  const now = JSON.stringify(key);
  if (element.kept === now) return;
  element.kept = now;
  refill(element, draw());
}

const CONTROLS = 'button, input, select, textarea, a[href]';

// Like fill(), but if the control with the focus is drawn again, the one in its place gets it.
export function refill(element, ...children) {
  const at = [...element.querySelectorAll(CONTROLS)].indexOf(document.activeElement);
  fill(element, ...children);
  element.querySelectorAll(CONTROLS)[at]?.focus({ preventScroll: true });
}

// Writes a text if it isn't there yet. A browser lays the page out again even for the same one.
export function write(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

// Text that draws with lines and blocks. They touch those in the next line only at the font's own line height, which .drawn sets.
export const isDrawn = (text) => /[\u2500-\u259f]/.test(text);

// A quiet square button that holds only an icon, so its name has to come from the label.
export const iconButton = (name, label, onclick, props = {}) =>
  h('button.icon-button', { type: 'button', title: label, 'aria-label': label, onclick, ...props }, icon(name));

export const button = (label, onclick, { kind = 'tonal', name, ...props } = {}) =>
  h(`button.button.${kind}`, { type: 'button', onclick, ...props }, name && icon(name, 14), label);

export const dot = (state) => h('i.dot', { dataset: { state } });

// A recessed switch between a few views. Call element.select(value) to show which one is on.
export function segmented(label, options, onpick) {
  const buttons = options.map(([value, text]) => h('button', { type: 'button', value, onclick: () => onpick(value) }, text));
  const element = h('div.segmented', { role: 'group', 'aria-label': label }, buttons);
  element.select = (value) => buttons.forEach((b) => (b.ariaPressed = String(b.value === value)));
  return element;
}

// ---- Menus ---------------------------------------------------------------------------------

// Opens a floating panel beside its button, or at a point of the window: at, as a DOMRect. The browser closes it on Escape or a press outside.
export function openPanel(anchor, className, fill, { align = 'start', at } = {}) {
  // The press that closed this button's panel also clicks the button. Don't open it again.
  if (!at && performance.now() - (anchor.panelClosed ?? -1e9) < 250) return null;
  const panel = h(`div.panel.${className}`, { popover: 'auto' });
  let isPicked = false; // what was picked may open another panel here at once
  const close = () => {
    isPicked = true;
    panel.hidePopover();
  };
  fill(panel, close);
  document.body.append(panel);
  panel.addEventListener('beforetoggle', ({ newState }) => {
    if (newState !== 'closed') return;
    if (!isPicked) anchor.panelClosed = performance.now();
    anchor.setAttribute('aria-expanded', 'false');
  });
  const follow = ({ target }) => target.contains(anchor) && close(); // what it belongs to was scrolled away from it
  addEventListener('scroll', follow, true);
  panel.addEventListener('toggle', ({ newState }) => {
    if (newState !== 'closed') return;
    removeEventListener('scroll', follow, true);
    panel.remove();
  });
  panel.showPopover();
  anchor.setAttribute('aria-expanded', 'true');
  place(panel, anchor, align, at);
  return panel;
}

// Above the anchor if there is more room there, and always inside the window. At a point, below it as long as it fits.
export function place(panel, anchor, align = 'start', at = null) {
  const a = at ?? anchor.getBoundingClientRect();
  const gap = at ? 0 : 6;
  const under = innerHeight - a.bottom;
  const above = a.top > under && !(at && panel.offsetHeight + 8 <= under);
  panel.style.maxHeight = `${Math.floor((above ? a.top : innerHeight - a.bottom) - gap - 8)}px`;
  const { width } = panel.getBoundingClientRect();
  const left = align === 'end' && !at ? a.right - width : a.left;
  panel.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
  // By the edge at the anchor, where it stays when a filter makes it lower
  if (above) panel.style.bottom = `${innerHeight - a.top + gap}px`;
  else panel.style.top = `${a.bottom + gap}px`;
}

// Opens a menu of its own where the browser would open one: at the pointer, or at what has the focus. open(at)
export function onContextMenu(element, open) {
  element.addEventListener('contextmenu', (event) => {
    if (event.target.closest('input')) return; // the browser's own has Paste
    event.preventDefault();
    event.stopPropagation();
    const at = new DOMRect(event.clientX, event.clientY);
    // macOS and Linux ask for it when the button goes down, and the browser closes every panel when it comes up again.
    if (event.buttons) addEventListener('pointerup', () => open(at), { once: true });
    else open(at);
  });
}

// A menu of choices. Items are { label, detail, icon, selected, disabled, danger, pick } or { heading }.
export function openMenu(anchor, items, options = {}) {
  return openPanel(
    anchor,
    'menu',
    (panel, close) => {
      const list = h('div.menu-list', { role: 'menu' });
      for (const item of items) {
        if (item.heading) {
          list.append(h('div.menu-heading', item.heading));
          continue;
        }
        list.append(
          h(
            `button.menu-item${item.danger ? '.danger' : ''}`,
            {
              type: 'button',
              role: item.selected === undefined ? 'menuitem' : 'menuitemradio',
              ariaChecked: item.selected === undefined ? null : String(item.selected),
              disabled: !!item.disabled,
              onclick: () => {
                close();
                item.pick();
              },
            },
            item.icon,
            h('span.menu-text', h('span', item.label), item.detail && h('small', item.detail)),
            item.selected && icon('check', 14),
          ),
        );
      }
      const field = options.filter && h('input.field', { type: 'search', placeholder: options.filter, 'aria-label': options.filter });
      const nothing = h('p.menu-heading', { hidden: true }, 'Nothing like that');
      field?.addEventListener('input', () => {
        const words = field.value.toLowerCase().split(/\s+/);
        for (const row of list.children) row.hidden = !words.every((w) => row.textContent.toLowerCase().includes(w));
        nothing.hidden = !!rowsOf(list).length;
        panel.scrollTop = 0;
      });
      fill(panel, field, list, nothing);
      panel.addEventListener('keydown', (event) => {
        const isTyped = event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (isTyped) field?.focus(); // whatever has the focus, letters go into the field
        if (event.key === 'Tab' && !field) return close(); // and the focus goes on from where it was
        if (event.key !== 'Enter' || event.target !== field) return moveFocus(event, rowsOf(list));
        event.preventDefault(); // or this Enter would also press the button that gets the focus back
        rowsOf(list)[0]?.click();
      });
      requestAnimationFrame(() => {
        const chosen = list.querySelector('[aria-checked="true"]');
        // A finger scrolls first. The keyboard of a phone would cover half of the choices.
        const start = (matchMedia('(pointer: coarse)').matches ? null : field) ?? chosen ?? rowsOf(list)[0];
        start?.focus({ preventScroll: true });
        chosen?.scrollIntoView({ block: 'center' });
      });
    },
    options,
  );
}

const rowsOf = (list) => [...list.querySelectorAll('button:not(:disabled, [hidden])')];

function moveFocus(event, rows) {
  const at = rows.indexOf(document.activeElement); // -1 in the field above them
  const next = { ArrowDown: at + 1, ArrowUp: Math.max(at, 0) - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  rows.at(next % rows.length)?.focus();
}

// ---- Pictures ------------------------------------------------------------------------------

// Shows what a part looks like: a photo that its owner has of it, else our own picture of such a part, else an icon.
export function thumb(element, { image, drawing, enrichment_status: status }, glyph) {
  const src = image ? photoAt(image) : pictureAt(drawing);
  element.dataset.photo = !!image;
  element.dataset.waiting = status === 'wanted' && !src;
  keep(element, src ?? glyph, () => (src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : icon(glyph, 18)));
  return element;
}

// Shows a picture as large as there is room for it.
export function zoom(src, title = 'Picture') {
  openDialog('lightbox', title, (sheet) => sheet.append(h('img', { src, alt: '' })));
}

// ---- Files from outside --------------------------------------------------------------------

export const hasFiles = ({ dataTransfer }) => !!dataTransfer?.types.includes('Files');

// Files can be dropped anywhere on area, and hint shows as long as they are over it.
export function takeDrops(area, hint, take) {
  // The innermost element below them. They enter the next one before they leave this one, so while that is inside, they are too. Safari doesn't say in
  // any other way where they go.
  let over;
  const move = (element) => {
    over = element;
    hint.hidden = !element;
  };
  move(null);
  area.append(hint);
  area.addEventListener('dragenter', (event) => hasFiles(event) && move(event.target));
  area.addEventListener('dragleave', (event) => event.target === over && move(null));
  area.addEventListener('dragover', (event) => hasFiles(event) && event.preventDefault());
  area.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    move(null);
    take([...event.dataTransfer.files]);
  });
}

// ---- Dialogs -------------------------------------------------------------------------------

// A modal sheet. The browser keeps focus inside it and closes it on Escape.
export function openDialog(className, title, fill) {
  const dialog = h(`dialog.sheet.${className}`, { 'aria-label': title });
  const close = () => dialog.close();
  dialog.append(h('header.sheet-head', h('h2', title), iconButton('x', 'Close', close)));
  fill(dialog, close);
  dialog.addEventListener('close', () => dialog.remove());
  // A press on the scrim, not one that started inside the sheet and slid out.
  dialog.addEventListener('pointerdown', (event) => event.target === dialog && close());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// Keeps the end of something that grows in view. Any move up lets go of it, so nobody has to scroll against new lines, and coming near the end takes
// hold again. changed(on) says so.
export class Follower {
  on = true;
  at = 0; // where it was last, and how high the view was then
  height = 0;
  held = null; // what the user has opened in there

  constructor(element, changed) {
    this.element = element;
    this.changed = changed;
    element.addEventListener('scroll', () => this.look());
    new ResizeObserver(() => this.keep()).observe(element);
  }

  look() {
    const { scrollTop, scrollHeight, clientHeight } = this.element;
    const way = scrollHeight - scrollTop - clientHeight;
    // Only a hand that moves up lets go. The browser moves up too when the view gets higher, such as when a message is sent and its box gets smaller.
    const isUp = scrollTop < this.at && clientHeight === this.height;
    const isOn = isUp ? way <= 1 : this.on || way <= 40;
    [this.at, this.height] = [scrollTop, clientHeight];
    if (isOn && !this.on) this.held = null; // the user has gone on from there
    this.set(isOn);
  }

  set(on) {
    if (on === this.on) return;
    this.on = on;
    this.changed(on);
  }

  // Goes along until what is held would leave the view at its top.
  keep() {
    const { element, held } = this;
    if (!element.clientHeight) return; // it isn't on show
    this.height = element.clientHeight;
    const way = element.scrollHeight - element.clientHeight - element.scrollTop;
    if (way <= 1) this.set(true); // all of it is in view, because it got shorter or the view higher
    if (!this.on) return;
    if (held && way > held.getBoundingClientRect().top - element.getBoundingClientRect().top) this.set(false);
    else this.go();
  }

  toEnd() {
    this.held = null;
    this.go();
    this.set(true);
  }

  go() {
    this.element.scrollTop = this.element.scrollHeight;
    this.at = this.element.scrollTop;
  }
}

let toast;
export function notify(message, kind = 'info') {
  toast?.remove();
  toast = h('div.toast', { role: kind === 'error' ? 'alert' : 'status', popover: 'manual', dataset: { kind }, onclick: () => mine.remove() }, message);
  document.body.append(toast);
  toast.showPopover(); // the top layer, so it shows over an open dialog
  const mine = toast;
  setTimeout(() => mine.remove(), kind === 'error' ? 8000 : 2500);
}

// Runs an action and reports its failure in the server's own words.
export const attempt = (action) =>
  Promise.resolve()
    .then(action)
    .catch((error) => notify(error.message, 'error'));

// Puts a text on the clipboard. A browser that doesn't let a page do that may still copy what is selected. If it refuses that too, the text is there to be copied by hand.
export async function copyText(text, title = 'Copy this') {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea.field.mono', { value: text, readOnly: true, rows: 12, 'aria-label': title });
    const dialog = openDialog('small', title, (sheet) => sheet.append(h('div.sheet-body.stacked', h('p.aside', 'This browser doesn\u2019t let a page copy. The text is selected, so press Ctrl+C or \u2318C.'), area)));
    area.select();
    const isCopied = document.execCommand('copy');
    if (isCopied) dialog.close();
    return isCopied;
  }
}

// A copy button that says so in place.
export function copyButton(getText, label = 'Copy') {
  const copy = async () => {
    if (!(await copyText(getText()))) return;
    it.replaceChildren(icon('check'));
    setTimeout(() => it.replaceChildren(icon('copy')), 1200);
  };
  const it = iconButton('copy', label, () => attempt(copy));
  return it;
}

// How to get a program: an address, perhaps with a remark behind it, or a command for the terminal.
export function howToGet(get, label = 'How to install it') {
  const [, address, remark] = get.match(/^(https?:\/\/\S+)\s*(.*)$/s) ?? [];
  if (!address) return h('span.command', h('code', get), copyButton(() => get, 'Copy the command'));
  return h('span', h('a', { href: address, target: '_blank', rel: 'noopener noreferrer' }, label), remark && ` ${remark}`);
}

// ---- Words for numbers ---------------------------------------------------------------------

// Times are in milliseconds, as the server sends them.

export function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function ago(at) {
  const seconds = (Date.now() - at) / 1000;
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

export const bytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} bytes`);

export const shortPath = (path, home) => (home && (path === home || (path.startsWith(home) && /^[\\/]/.test(path.slice(home.length)))) ? `~${path.slice(home.length)}` : path);
// The last names of a path. Windows writes it with backslashes.
export const endOf = (path, names = 1) => path.split(/[\\/]/).slice(-names).join('/') || path;
