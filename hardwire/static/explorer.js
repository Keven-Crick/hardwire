// Hardware Explorer: the parts the user owns, and parts lists. It reads and changes them through the same verbs that agents
// use, so a button here and an agent can't behave differently.
//
// mountHardwareExplorer(element, host) fills a tab of the workbench. workbench.js says what host offers.
import { ago, attempt, button, h, iconButton, keep, notify, openDialog, openMenu, openPanel, segmented, takeDrops, thumb, zoom } from './js/dom.js';
import { icon } from './js/icons.js';
import { remember, remembered, state, watch } from './js/store.js';

export const mountHardwareExplorer = (element, host) => new Explorer(element, host);

const CATEGORIES = {
  board: ['Boards', 'cpu'],
  sensor: ['Sensors', 'thermometer'],
  display: ['Displays', 'screen'],
  light: ['Lights', 'bulb'],
  input: ['Buttons and knobs', 'sliders'],
  actuator: ['Motors and relays', 'gear'],
  audio: ['Audio', 'speaker'],
  radio: ['Radio', 'antenna'],
  power: ['Power', 'zap'],
  chip: ['Chips', 'cpu'],
  passive: ['Resistors and capacitors', 'parts'],
  wiring: ['Wiring', 'cable'],
  tool: ['Tools', 'wrench'],
  other: ['Other', 'parts'],
};
const INTERFACES = ['I2C', 'SPI', 'UART', 'I2S', '1-Wire', 'ADC', 'PWM', 'GPIO', 'CAN', 'RS-485', 'USB', 'Ethernet', 'WiFi', 'BLE', 'LoRa', 'Zigbee'];
const STATUS = { in_stock: 'In stock', ordered: 'Ordered', in_use: 'In use', broken: 'Broken' };
const KINDS = { project_bom: ['Project parts', 'list'], shopping_list: ['Shopping list', 'cart'], kit: ['Kit', 'parts'] };

const SCREENFUL = 60; // parts that are read at a time
const EDITABLE = 300; // rows of a dropped file that can be changed before they are added; a longer file is added as it is

const many = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const site = (url) => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : 'Link');
const select = (options, value, props = {}) => h('select.field', props, Object.entries(options).map(([id, name]) => h('option', { value: id, selected: id === value }, name)));

// "3x BME280" typed into a name means three of them.
function counted(text, count) {
  const [, n, name] = /^\s*(\d{1,5})\s*[x×]\s+(.+)$/i.exec(text) ?? [null, count, text];
  return { name: name.trim(), count: Math.max(0, Math.round(+n) || 0) };
}

// Reads again when asked, but never twice at once and with a pause between: an agent that adds a hundred parts one by one
// leads to a few readings, not to a hundred.
function steady(read) {
  let running = null;
  let isWanted = false;
  return () => {
    isWanted = true;
    running ??= (async () => {
      try {
        while (isWanted) {
          isWanted = false;
          await read();
          if (isWanted) await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

// Puts these elements into a parent in this order. What is in its place already isn't touched, so a field keeps its focus.
function arrange(parent, elements) {
  const wanted = new Set(elements);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  let at = parent.firstElementChild;
  for (const element of elements) {
    if (element === at) at = at.nextElementSibling;
    else parent.insertBefore(element, at);
  }
}

const pickFiles = (props) =>
  new Promise((resolve) => {
    const input = h('input', { type: 'file', ...props, onchange: () => resolve([...input.files]) });
    input.click();
  });

// A small form in a dialog. fields are [name, label, value, props]; save() gets what was typed. The dialog stays open if it fails.
function openForm(title, fields, action, save) {
  openDialog('small', title, (sheet, close) => {
    const inputs = fields.map(([, , value, { options, isLong, ...props } = {}], i) => (options ? select(options, value, props) : h(isLong ? 'textarea.field' : 'input.field', { value: value ?? '', autofocus: i === 0, ...props })));
    const problem = h('p.bad', { role: 'alert' });
    const submit = async (event) => {
      event.preventDefault();
      try {
        await save(Object.fromEntries(fields.map(([name], i) => [name, inputs[i].value.trim()])));
        close();
      } catch (error) {
        problem.textContent = error.message;
      }
    };
    sheet.append(
      h(
        'form.explorer-form',
        { onsubmit: submit },
        h('div.sheet-body', fields.map(([, label], i) => h('label.label', label, inputs[i])), problem),
        h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost' }), button(action, null, { kind: 'primary', type: 'submit' })),
      ),
    );
  });
}

function confirmDelete(what, about, remove) {
  openDialog('small', `Delete ${what}?`, (sheet, close) => {
    const go = () => {
      close();
      attempt(remove);
    };
    sheet.append(h('div.sheet-body', h('p', about)), h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost', autofocus: true }), button('Delete', go, { kind: 'danger' })));
  });
}

// ---- The tab -------------------------------------------------------------------------------

class Explorer {
  session = null;
  isSeen = false;
  isStale = true;

  constructor(element, host) {
    this.element = element;
    this.host = host;
    this.run = host.run;
    this.parts = new Parts(this);
    this.lists = new Lists(this);
    this.refresh = steady(() => this.view.refresh());
    this.tabs = segmented('Explorer', [['parts', 'My parts'], ['lists', 'Lists']], (tab) => this.open(tab));
    this.printer = iconButton('print', 'Print', () => attempt(() => this.print()));
    this.sharer = iconButton('download', 'Export', () => this.exportMenu());
    const files = button('Add from files', async () => this.take(await pickFiles({ multiple: true })), { name: 'upload' });
    element.classList.add('explorer');
    element.append(h('header.explorer-head', this.tabs, h('span.explorer-tools', files, this.printer, this.sharer)), this.parts.element, this.lists.element);
    // Anything can be dropped anywhere on the tab, or pasted.
    takeDrops(element, h('div.drop', icon('upload', 28), h('strong', 'Drop to add parts'), h('span', 'Invoices, spreadsheets, PDF, Pages, Keynote, web pages, mail, photos')), (files) => this.take(files));
    element.addEventListener('paste', (event) => this.take([...event.clipboardData.files]));
    host.on('inventory', () => this.reread());
    this.open(remembered('explorer', 'parts'));
    watch('settings', () => this.reread()); // the look-up can be turned off there
  }

  // The chat on screen. A list that was made in it is marked.
  set({ session }) {
    if (session?.id === this.session?.id) return;
    this.session = session;
    this.reread();
  }

  show(visible) {
    this.isSeen = visible;
    if (visible && this.isStale) this.reread();
  }

  reread() {
    this.isStale = !this.isSeen;
    if (this.isSeen) attempt(this.refresh);
  }

  open(tab) {
    this.view = tab === 'lists' ? this.lists : this.parts;
    for (const view of [this.parts, this.lists]) view.element.hidden = view !== this.view;
    this.tabs.select(tab);
    remember('explorer', tab);
    this.reread();
  }

  // A list that another tab has saved
  reveal(list) {
    this.open('lists');
    this.lists.open(list);
  }

  take(files) {
    if (files.length) new Import(this, files);
  }

  // ---- Paper and files ---------------------------------------------------------------------

  exportMenu() {
    openPanel(
      this.sharer,
      'menu',
      (panel, close) => {
        const withPictures = h('input.switch', { type: 'checkbox', role: 'switch', checked: remembered('explorer.pictures', true), onchange: () => (remember('explorer.pictures', withPictures.checked), explain()) });
        const item = (label, glyph, pick) => {
          const detail = h('small');
          return { detail, element: h('button.menu-item', { type: 'button', onclick: () => (close(), attempt(pick)) }, icon(glyph, 14), h('span.menu-text', h('span', label), detail)) };
        };
        const [pdf, csv, md, html] = [
          item('Print or save as PDF', 'print', () => this.print()),
          item('CSV', 'table', () => this.download('csv')),
          item('Markdown', 'file', () => this.download('md')),
          item('Web page', 'globe', () => this.download('html')),
        ];
        const explain = () => {
          const more = withPictures.checked ? ', in a ZIP with the pictures' : '';
          pdf.detail.textContent = 'Black on white, whatever the screen looks like';
          csv.detail.textContent = `For Excel, Numbers and other programs${more}`;
          md.detail.textContent = `For a README${more}`;
          html.detail.textContent = 'One file to keep or to send';
        };
        explain();
        panel.append(h('div.menu-heading', this.view.exported().title), h('label.menu-item', h('span.menu-text', 'Include pictures'), withPictures), pdf.element, csv.element, md.element, html.element);
      },
      { align: 'end' },
    );
  }

  async export(format) {
    const { list } = this.view.exported();
    const response = await fetch(`/api/inventory/export?format=${format}&images=${remembered('explorer.pictures', true) ? 1 : 0}${list ? `&list=${list}` : ''}`);
    if (!response.ok) throw new Error((await response.json()).error.message);
    return response;
  }

  async download(format) {
    const response = await this.export(format);
    const [, name] = /filename\*=UTF-8''(.+)/.exec(response.headers.get('content-disposition'));
    const link = h('a', { href: URL.createObjectURL(await response.blob()), download: decodeURIComponent(name) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  // Prints the sheet of the HTML export, so there is only one layout. The server has escaped every name in it.
  async print() {
    const page = await (await this.export('html')).text();
    const main = page.slice(page.indexOf('<main'), page.indexOf('</main>')); // its style is in css/parts-sheet.css too
    const sheet = document.adoptNode(new DOMParser().parseFromString(main, 'text/html').querySelector('main'));
    this.element.append(sheet);
    await Promise.allSettled([...sheet.querySelectorAll('img')].map((picture) => picture.decode()));
    addEventListener('afterprint', () => sheet.remove(), { once: true });
    print();
  }
}

// ---- My parts ------------------------------------------------------------------------------

class Parts {
  filter = { query: '', category: '', voltage: '', interface: '', status: '', sort: 'name' };
  wanted = SCREENFUL;
  rows = new Map(); // part id -> its row
  known = []; // the categories that there is something in
  opened = null; // id of the part whose details are open

  constructor(explorer) {
    this.explorer = explorer;
    this.search = h('input.field', { type: 'search', placeholder: 'Search: oled i2c, 10k, box 3 …', 'aria-label': 'Search your parts', oninput: () => this.narrow({ query: this.search.value }) });
    this.categories = h('div.strip', { role: 'group', 'aria-label': 'Category' });
    this.filters = h('div.strip');
    this.adder = this.addForm();
    this.list = h('ul.parts');
    this.note = h('div.explorer-note');
    const end = h('div');
    this.scroller = h('div.explorer-scroll', { tabIndex: -1 }, h('div.strips', this.categories, this.filters), this.adder, this.note, this.list, end);
    const add = () => {
      this.adder.hidden = !this.adder.hidden;
      if (!this.adder.hidden) this.adder.querySelector('input').focus();
    };
    const mat = h('a.icon-button', { href: '/static/workmat.html', target: '_blank', rel: 'noopener', title: 'Work mat to print', 'aria-label': 'Work mat to print' }, icon('table'));
    this.element = h('div.explorer-view', h('div.explorer-search', this.search, button('Add a part', add, { name: 'plus' }), mat), this.scroller);
    this.ends = new IntersectionObserver(([entry]) => entry.isIntersecting && this.more(), { root: this.scroller, rootMargin: '600px' });
    this.watchEnd = () => (this.ends.unobserve(end), this.ends.observe(end)); // says at once whether the end is in view
  }

  exported = () => ({ title: 'All my parts' });

  get isFiltered() {
    return Object.entries(this.filter).some(([name, value]) => value && name !== 'sort');
  }

  narrow(change) {
    Object.assign(this.filter, change);
    this.wanted = SCREENFUL;
    this.scroller.scrollTop = 0;
    attempt(this.explorer.refresh);
  }

  more() {
    if (this.shown >= this.total || this.wanted > this.shown) return;
    this.wanted = this.shown + SCREENFUL;
    attempt(this.explorer.refresh);
  }

  async refresh() {
    const { voltage, ...words } = this.filter;
    const filter = Object.fromEntries(Object.entries(words).filter(([, value]) => value));
    if (voltage) filter.voltage = +voltage;
    const parts = [];
    let answer;
    let limit;
    do {
      limit = Math.min(this.wanted - parts.length, 500);
      answer = await this.explorer.run('inventory_search', { ...filter, full: true, limit, offset: parts.length });
      parts.push(...answer.parts);
    } while (answer.parts.length === limit && parts.length < this.wanted);
    this.draw(parts, answer);
  }

  draw(parts, { total, categories, similar = [] }) {
    const { isFiltered } = this;
    this.total = total;
    this.shown = parts.length;
    const shown = (parts.length ? parts : similar).map((part) => {
      const row = this.rows.get(part.id) ?? new PartRow(this, part);
      this.rows.set(part.id, row);
      row.update(part);
      return row;
    });
    arrange(this.list, shown.map((row) => row.element));
    this.rows = new Map(shown.map((row) => [row.part.id, row]));

    const all = Object.values(categories).reduce((sum, n) => sum + n, 0);
    this.drawFilters(categories, all);
    this.explorer.printer.disabled = this.explorer.sharer.disabled = !all && !isFiltered;
    keep(this.note, [total, isFiltered, similar.length > 0, state.settings.look_up], () => {
      if (total) return h('p', many(total, 'part'));
      if (!isFiltered) return this.welcome();
      return [h('p', similar.length ? 'You have nothing with all these words. These have some of them:' : 'You have nothing like this.'), button('Show everything', () => this.clear(), { kind: 'ghost' })];
    });
    this.watchEnd();
  }

  welcome = () =>
    h(
      'div.empty',
      icon('parts', 28),
      h('strong', 'What is in your drawers?'),
      h('p', 'Drop invoices, spreadsheets, PDFs or photos here. Hardwire makes a list of your parts, and every agent knows what you have.'),
      state.settings.look_up && h('p', 'It looks for pictures and datasheets on the web by the names of your parts. You can turn that off in Settings.'),
      button('Choose files', async () => this.explorer.take(await pickFiles({ multiple: true })), { kind: 'primary', name: 'upload' }),
    );

  clear(change) {
    this.search.value = '';
    this.narrow({ query: '', category: '', voltage: '', interface: '', status: '', ...change });
  }

  drawFilters(categories, all) {
    const { filter } = this;
    const pill = (id, name, n) => h('button.choice', { type: 'button', ariaPressed: String(filter.category === id), disabled: !n && filter.category !== id, onclick: () => this.narrow({ category: filter.category === id ? '' : id }) }, name, h('small', n.toLocaleString()));
    if (!this.isFiltered) this.known = Object.keys(categories); // they keep their places while a search has nothing in some of them
    const known = Object.keys(CATEGORIES).filter((id) => this.known.includes(id) || categories[id] || filter.category === id);
    this.categories.hidden = this.filters.hidden = !all && !this.isFiltered;
    // Drawn again only if it changes, so that a click always finds the button it was meant for
    keep(this.categories, [filter.category, known, categories], () => [pill('', 'All', all), known.map((id) => pill(id, CATEGORIES[id][0], categories[id] ?? 0))]);

    const menu = (name, label, options, none) => {
      const value = filter[name];
      const it = h(
        'button.choice.with-menu',
        {
          type: 'button',
          ariaPressed: String(!!value && name !== 'sort'),
          'aria-haspopup': 'menu',
          onclick: () => openMenu(it, [...(none ? [['', none]] : []), ...options].map(([id, text]) => ({ label: text, selected: id === value, pick: () => this.narrow({ [name]: id }) }))),
        },
        value ? options.find(([id]) => id === value)[1] : label,
        icon('down', 12),
      );
      return it;
    };
    keep(this.filters, [filter.voltage, filter.interface, filter.status, filter.sort], () => [
      menu('voltage', 'Voltage', [['1.8', 'Runs at 1.8 V'], ['3.3', 'Runs at 3.3 V'], ['5', 'Runs at 5 V'], ['12', 'Runs at 12 V']], 'Any voltage'),
      menu('interface', 'Interface', INTERFACES.map((name) => [name, name]), 'Any interface'),
      menu('status', 'Status', Object.entries(STATUS), 'Any status'),
      menu('sort', '', [['name', 'By name'], ['newest', 'Newest first']]),
    ]);
  }

  // Stays open after each part, so a whole box can be typed in: name, Enter, name, Enter.
  addForm() {
    const name = h('input.field', { placeholder: 'Name with part number, such as 3x BME280', 'aria-label': 'Name of the new part', required: true, maxLength: 200 });
    const qty = h('input.field.number', { type: 'number', min: 0, max: 1000000, value: 1, 'aria-label': 'How many' });
    const submit = (event) => {
      event.preventDefault();
      attempt(async () => {
        const part = counted(name.value, qty.value);
        const { parts: [saved] } = await this.explorer.run('inventory_upsert', { parts: [{ name: part.name, add: part.count }] });
        notify(saved.is === 'merged' ? `You have ${saved.qty} of these now` : `Added ${saved.name}`);
        name.value = '';
        qty.value = 1;
        name.focus();
        this.clear({ sort: 'newest' });
      });
    };
    return h('form.adder', { hidden: true, onsubmit: submit }, name, qty, button('Add', null, { kind: 'primary', type: 'submit' }));
  }

  toggle(id) {
    this.opened = this.opened === id ? null : id;
    for (const row of this.rows.values()) row.fold();
  }

  // Shows one part, from a parts list.
  async reveal(id, name) {
    this.search.value = name;
    this.opened = id;
    Object.assign(this.filter, { query: name, category: '', voltage: '', interface: '', status: '' });
    this.explorer.open('parts');
  }
}

class PartRow {
  extra = 0; // steps that the server has not answered yet

  constructor(parts, part) {
    this.parts = parts;
    this.thumb = h('span.thumb');
    this.name = h('b');
    this.facts = h('span.part-facts');
    this.qty = h('output');
    this.less = iconButton('minus', 'One less', () => this.step(-1));
    this.main = h('button.part-main', { type: 'button', onclick: () => parts.toggle(this.part.id) }, this.thumb, h('span.part-text', this.name, this.facts));
    this.element = h('li.part', h('div.part-head', this.main, h('span.stepper', this.less, this.qty, iconButton('plus', 'One more', () => this.step(1)))));
    this.update(part);
  }

  update(part) {
    const key = JSON.stringify([part, state.settings.look_up]);
    if (key !== this.key) {
      this.key = key;
      this.part = part;
      const { mcu_family: chip, voltage_v: volts, interfaces, status } = part;
      this.name.textContent = part.name;
      this.facts.replaceChildren(
        ...[
          status !== 'in_stock' && h('span.pill', { dataset: { state: { broken: 'bad', ordered: 'warn' }[status] } }, STATUS[status]),
          chip && h('span.chip', chip),
          volts && h('span.chip', `${volts.replace('-', '–')} V`),
          ...interfaces.slice(0, 5).map((name) => h('span.chip', name)),
          interfaces.length > 5 && h('span.chip', `+${interfaces.length - 5}`),
        ].filter(Boolean),
      );
      thumb(this.thumb, part, CATEGORIES[part.category][1]);
      this.count();
      this.form?.update(part);
    }
    this.fold();
  }

  count() {
    const n = this.part.qty + this.extra;
    this.qty.textContent = n.toLocaleString();
    this.less.disabled = n < 1;
    this.element.dataset.empty = n < 1;
  }

  // Several clicks are sent together, as a difference, so that what an agent takes at the same time isn't lost.
  step(by) {
    this.extra += by;
    this.count();
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      const add = this.extra;
      try {
        const { parts: [{ qty }] } = await this.parts.explorer.run('inventory_upsert', { parts: [{ id: this.part.id, add }] });
        this.part = { ...this.part, qty };
      } catch (error) {
        notify(error.message, 'error');
      }
      this.extra -= add;
      this.count();
    }, 400);
  }

  fold() {
    const isOpen = this.parts.opened === this.part.id;
    this.main.ariaExpanded = String(isOpen);
    if (isOpen === !!this.form) return;
    this.form?.element.remove();
    this.form = isOpen ? new PartForm(this.parts.explorer, this.part) : null;
    if (isOpen) this.element.append(this.form.element);
  }
}

// ---- The details of a part: every field can be changed in place ------------------------------

// What was typed, as the server wants it. Throws an Error that says how to write it, if it can't be read.
const READ = {
  name(text) {
    if (!text) throw new Error('A part needs a name.');
    return text;
  },
  mcu_family: (text) => text.toLowerCase() || null,
  // "3,3 V", "3V3" and "1.8 to 3.6 V"
  voltage_v(text) {
    const volts = text.toLowerCase().replace(/(\d)v(\d)/g, '$1.$2').replaceAll(',', '.').replace(/\s*(?:to|[–—~-])\s*/g, '-').replace(/[\sv]/g, '');
    if (volts && !/^\d{1,3}(\.\d{1,3})?(-\d{1,3}(\.\d{1,3})?)?$/.test(volts)) throw new Error('Write one voltage, such as 5, or a range, such as 1.8-3.6.');
    return volts || null;
  },
  url(text) {
    const url = text && !/^https?:\/\//i.test(text) ? `https://${text}` : text;
    if (url && !URL.canParse(url)) throw new Error('This is not a web address.');
    return url || null;
  },
  specs(text) {
    const lines = text.split('\n').filter((line) => line.trim());
    const odd = lines.find((line) => line.indexOf(':') < 1);
    if (odd) throw new Error(`Each line needs a name, a colon and a value. This one has none: ${odd}`);
    return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]));
  },
};
READ.datasheet_url = READ.url;
READ.pinout = READ.specs;

const written = (value) => (value && typeof value === 'object' ? Object.entries(value).map((pair) => pair.join(': ')).join('\n') : (value ?? ''));

class PartForm {
  fields = []; // [name, control, problem, link]

  constructor(explorer, part) {
    this.explorer = explorer;
    const text = (name, label, props) => this.field(name, label, h('input.field', { maxLength: 200, spellcheck: false, ...props }));
    const long = (name, label, placeholder) => this.field(name, label, h('textarea.field', { rows: 2, placeholder, spellcheck: false }));
    const link = (name, label) => this.field(name, label, h('input.field', { type: 'url', placeholder: 'https://', maxLength: 2000 }), true);
    const choose = () => attempt(() => this.choosePicture());
    this.picture = h('button.thumb', { type: 'button', onclick: () => (this.part.image ? zoom(this.picture.firstChild.src, this.part.name) : choose()) });
    this.buses = h('div.buses', INTERFACES.map((bus) => h('button.choice', { type: 'button', value: bus, onclick: () => this.toggleBus(bus) }, bus)));
    this.found = h('p.found');
    const use = button('Use in my project', () => explorer.host.ask(`Use my ${this.part.name} (part ${this.part.id} in my inventory) in this project.`), { name: 'message' });
    const lists = button('Add to a list', () => attempt(() => this.addToList(lists)), { kind: 'ghost', name: 'list' });
    const more = iconButton('more', 'More', () => this.menu(more));
    this.element = h(
      'div.part-form',
      h('div.part-look', this.picture, button('Choose a picture', choose, { kind: 'ghost', name: 'image' })),
      h('div.fields', text('name', 'Name', { required: true }), this.field('category', 'Category', select(Object.fromEntries(Object.entries(CATEGORIES).map(([id, [name]]) => [id, name])))), this.field('status', 'Status', select(STATUS)), text('voltage_v', 'Supply voltage', { placeholder: '5 or 1.8-3.6' }), text('mcu_family', 'Microcontroller', { placeholder: 'esp32-s3', maxLength: 40 })),
      h('div.fields', h('div.label.wide', { role: 'group', 'aria-label': 'Interfaces' }, 'Interfaces', this.buses), long('source_notes', 'Notes', 'Where it came from, where it lies'), long('specs', 'Specs', 'I2C address: 0x76 or 0x77'), long('pinout', 'Pins', 'VIN: 3 to 5 V'), h('div.links', link('url', 'Product page'), link('datasheet_url', 'Datasheet'))),
      this.found,
      h('footer', use, lists, h('span.space'), more),
    );
    this.update(part);
  }

  // Saves when the field is left. A field that is being typed in is not overwritten by what an agent does meanwhile.
  field(name, label, control, isLink = false) {
    const problem = h('small.bad', { role: 'alert' });
    const link = isLink && h('a.icon-button', { target: '_blank', rel: 'noopener noreferrer', title: `Open the ${label.toLowerCase()}` }, icon('open', 14));
    const box = h('label.label', h('span', label), link ? h('span.with-link', control, link) : control, problem);
    control.addEventListener('change', async () => {
      problem.textContent = '';
      try {
        const said = control.value.trim();
        await this.save({ [name]: READ[name] ? READ[name](said) : said || null });
        box.dataset.saved = '';
        setTimeout(() => delete box.dataset.saved, 1200);
      } catch (error) {
        problem.textContent = error.message;
      }
    });
    this.fields.push([name, control, problem, link]);
    return box;
  }

  save(change) {
    return this.explorer.run('inventory_upsert', { parts: [{ id: this.part.id, ...change }] });
  }

  update(part) {
    this.part = part;
    for (const [name, control, problem, link] of this.fields) {
      if (document.activeElement !== control && !problem.textContent) control.value = written(part[name]);
      if (link) {
        link.hidden = !part[name];
        link.href = part[name] ?? '';
      }
    }
    for (const bus of this.buses.children) bus.ariaPressed = String(part.interfaces.includes(bus.value));
    thumb(this.picture, part, 'image');
    this.picture.title = part.image ? 'Show it large' : 'Choose a picture';
    const { found_as: title, image_url: source, enrichment_status: status } = part;
    const isOn = state.settings.look_up;
    const said = isOn
      ? { wanted: 'Looking for a picture and a datasheet …', not_found: 'The look-up found nothing for this name. Paste its product page above, or choose a picture.', failed: 'No connection for the look-up. Hardwire tries again at its next start.' }[status]
      : !title && 'Looking up parts on the web is turned off in Settings.';
    this.found.replaceChildren(
      ...(said ? [said] : title ? ['Picture and links are from ', source ? h('a', { href: source, target: '_blank', rel: 'noopener noreferrer' }, title) : title, isOn ? '. Is yours another one? Paste its product page above.' : '.'] : []),
    );
  }

  toggleBus(bus) {
    const has = this.part.interfaces;
    attempt(() => this.save({ interfaces: has.includes(bus) ? has.filter((other) => other !== bus) : INTERFACES.filter((other) => other === bus || has.includes(other)) }));
  }

  async choosePicture() {
    const [file] = await pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/gif' });
    const { uri } = await this.explorer.host.attach(file);
    await this.save({ image: uri.split('/').at(-1) });
  }

  async addToList(anchor) {
    const { lists } = await this.explorer.run('list_show');
    const add = (list) => async () => {
      await this.explorer.run('list_save', { ...list, items: [{ part: this.part.id }] });
      notify('Added to the list');
    };
    openMenu(anchor, [
      ...lists.map((list) => ({ label: list.name, detail: KINDS[list.kind][0], icon: icon(KINDS[list.kind][1], 14), pick: () => attempt(add({ list: list.id })) })),
      { label: 'New list', icon: icon('plus', 14), pick: () => openForm('New list', [['name', 'Name', '', { required: true, maxLength: 120 }]], 'Make it', ({ name }) => add({ name })()) },
    ]);
  }

  menu(anchor) {
    const { part, explorer } = this;
    openMenu(
      anchor,
      [
        ...(part.image ? [{ label: 'Remove the picture', icon: icon('imageOff', 14), pick: () => attempt(() => this.save({ image: null })) }] : []),
        { label: 'Look it up again', detail: state.settings.look_up ? '' : 'Turned off in Settings', disabled: !state.settings.look_up, icon: icon('refresh', 14), pick: () => attempt(() => explorer.run('inventory_upsert', { parts: [{ id: part.id }], look_up: true })) },
        { label: 'Delete', icon: icon('trash', 14), danger: true, pick: () => confirmDelete(part.name, 'This can’t be undone. If you have used it up, set the number to 0 instead: then you can still find it when you want to buy it again.', () => explorer.run('inventory_remove', { parts: [part.id] })) },
      ],
      { align: 'end' },
    );
  }
}

// ---- Lists ---------------------------------------------------------------------------------

class Lists {
  page = null; // the list that is open

  constructor(explorer) {
    this.explorer = explorer;
    this.element = h('div.explorer-view');
  }

  exported = () => ({ title: this.page.list.name, list: this.page.list.id });

  async refresh() {
    const { run, printer, sharer } = this.explorer;
    if (this.page) {
      try {
        this.page.update((await run('list_show', { list: this.page.list.id })).list);
      } catch (error) {
        if (error.detail?.code !== 'not_found') throw error;
        this.page = this.key = null; // somebody deleted it
      }
    }
    if (!this.page) {
      const { lists } = await run('list_show');
      if (!this.page) this.draw(lists); // one may have been opened meanwhile
    }
    printer.disabled = sharer.disabled = !this.page;
  }

  open(list) {
    this.page = list && new ListPage(this, list);
    this.key = null;
    if (list) this.element.replaceChildren(this.page.element);
    attempt(this.explorer.refresh);
  }

  draw(lists) {
    const key = JSON.stringify([lists, this.explorer.session?.id]);
    if (key === this.key) return;
    this.key = key;
    const make = () =>
      openForm(
        'New list',
        [['name', 'Name', '', { required: true, maxLength: 120 }], ['kind', 'What is it?', 'project_bom', { options: Object.fromEntries(Object.entries(KINDS).map(([id, [name]]) => [id, name])) }], ['description', 'What is it for?', '', { isLong: true, rows: 3, maxLength: 4000 }]],
        'Make it',
        async (list) => {
          this.open((await this.explorer.run('list_save', list)).list);
          requestAnimationFrame(() => this.element.querySelector('.adder input').focus()); // once the sheet has closed
        },
      );
    const { session } = this.explorer;
    const row = (list) =>
      h(
        'li',
        h(
          'button.list-row',
          { type: 'button', onclick: () => this.open({ ...list, items: [] }) },
          h('span.thumb', icon(KINDS[list.kind][1], 18)),
          h('span.part-text', h('b', list.name), h('span.list-about', [KINDS[list.kind][0], many(list.lines, 'line'), ago(list.updated_at)].join(' · '))),
          list.created_by === 'agent' && h('span.pill', icon('message', 11), list.session_id === session?.id ? 'From this chat' : 'From an agent'),
          list.lines > 0 && h('span.pill', { dataset: { state: list.ready === list.lines ? 'ok' : 'warn' } }, `${list.ready} of ${list.lines} ready`),
        ),
      );
    const empty = h('div.empty', icon('list', 28), h('strong', 'No lists yet'), h('p', 'Ask an agent which parts your project needs, and its list appears here: what you have, and what is still missing. Or make one yourself.'), button('New list', make, { kind: 'primary', name: 'plus' }));
    this.element.replaceChildren(lists.length ? h('div.explorer-scroll', h('div.explorer-note', h('p', many(lists.length, 'list')), button('New list', make, { name: 'plus' })), h('ul.parts', lists.map(row))) : empty);
  }
}

class ListPage {
  rows = new Map(); // line id -> its row

  constructor(lists, list) {
    this.lists = lists;
    this.explorer = lists.explorer;
    const change = (name) => (event) => attempt(() => this.save({ [name]: event.target.value.trim() || (name === 'name' ? this.list.name : '') }));
    this.name = h('input.field.title', { 'aria-label': 'Name of the list', maxLength: 120, onchange: change('name') });
    this.about = h('textarea.field', { 'aria-label': 'What it is for', placeholder: 'What is it for?', rows: 1, maxLength: 4000, onchange: change('description') });
    this.bar = h('i');
    this.state = h('p');
    this.lines = h('ul.parts');
    const more = iconButton('more', 'More', () => this.menu(more));
    const use = button('Use in my project', () => this.explorer.host.ask(`Use my parts list “${this.list.name}” (list ${this.list.id}) for this project. Check first what I have and what is missing.`), { name: 'message' });
    this.element = h(
      'div.explorer-scroll',
      h('header.list-head', iconButton('chevron', 'All lists', () => lists.open(null), { className: 'icon-button back' }), this.name, use, more),
      this.about,
      h('div.list-state', h('div.meter', this.bar), this.state),
      this.lines,
      this.addForm(),
    );
    this.update(list);
  }

  save(change) {
    return this.explorer.run('list_save', { list: this.list.id, ...change });
  }

  update(list) {
    this.list = list;
    for (const [control, text] of [[this.name, list.name], [this.about, list.description]]) if (document.activeElement !== control) control.value = text;
    const missing = list.items.reduce((sum, line) => sum + line.missing, 0);
    this.bar.style.width = `${list.lines ? (100 * list.ready) / list.lines : 0}%`;
    this.state.textContent = list.lines ? `${list.ready} of ${list.lines} ready${missing ? ` · ${many(missing, 'piece')} to get` : ''}` : 'Nothing on it yet';
    const rows = list.items.map((line) => {
      const row = this.rows.get(line.id) ?? new LineRow(this, line);
      this.rows.set(line.id, row);
      row.update(line);
      return row;
    });
    arrange(this.lines, rows.map((row) => row.element));
    for (const [id, row] of this.rows) if (!rows.includes(row)) this.rows.delete(id);
  }

  addForm() {
    const name = h('input.field', { placeholder: 'Add a line, such as 2x 10k resistor', 'aria-label': 'Add a line', required: true, maxLength: 200 });
    const submit = (event) => {
      event.preventDefault();
      attempt(async () => {
        const part = counted(name.value, 1);
        await this.save({ items: [{ name: part.name, qty_needed: Math.max(1, part.count) }] });
        name.value = '';
      });
    };
    return h('form.adder', { onsubmit: submit }, name, button('Add', null, { type: 'submit' }));
  }

  menu(anchor) {
    const { list, explorer } = this;
    const missing = list.items.filter((line) => line.missing > 0);
    const shop = async () => {
      const items = missing.map(({ name, missing: qty, notes, url, need }) => ({ name, qty_needed: qty, ...(notes && { notes }), ...(url && { url }), ...(need && { need }) }));
      this.lists.open((await explorer.run('list_save', { name: `To buy for ${list.name}`.slice(0, 120), kind: 'shopping_list', items })).list);
    };
    openMenu(
      anchor,
      [
        { heading: 'This list is' },
        ...Object.entries(KINDS).map(([id, [name]]) => ({ label: name, selected: id === list.kind, pick: () => attempt(() => this.save({ kind: id })) })),
        { heading: 'Do' },
        { label: 'Shopping list of what is missing', icon: icon('cart', 14), disabled: !missing.length, pick: () => attempt(shop) },
        { label: 'Delete', icon: icon('trash', 14), danger: true, pick: () => confirmDelete(`“${list.name}”`, 'The list is gone for good. Your parts stay.', () => explorer.run('inventory_remove', { lists: [list.id] })) },
      ],
      { align: 'end' },
    );
  }
}

class LineRow {
  constructor(page, line) {
    const change = (values) => attempt(() => page.save({ items: [{ id: this.line.id, ...values }] }));
    this.page = page;
    this.done = h('input.check', { type: 'checkbox', 'aria-label': 'Bought or put ready', onchange: () => change({ checked: this.done.checked }) });
    this.thumb = h('span.thumb');
    this.name = h('b');
    this.about = h('span.list-about');
    this.need = h('input.field.number', { type: 'number', min: 1, max: 1000000, 'aria-label': 'How many it needs', onchange: () => change({ qty_needed: Math.max(1, Math.round(+this.need.value) || 1) }) });
    this.badge = h('span.pill');
    const more = iconButton('more', 'More', () => this.menu(more, change));
    this.element = h('li.part.line', h('div.part-head', this.done, this.thumb, h('span.part-text', this.name, this.about), this.badge, this.need, more));
    this.update(line);
  }

  update(line) {
    const key = JSON.stringify([line, this.page.list.kind]);
    if (key === this.key) return;
    this.key = key;
    this.line = line;
    this.done.checked = line.checked;
    this.element.dataset.done = line.checked;
    this.name.textContent = line.name;
    thumb(this.thumb, line, 'parts');
    this.about.replaceChildren(
      ...[line.wrong ? `Yours ${line.wrong}: ${line.part_name ?? line.name}` : line.part_name && `Yours: ${line.part_name}`, line.notes, line.missing > 0 && line.url && h('a', { href: line.url, target: '_blank', rel: 'noopener noreferrer' }, site(line.url))].filter(Boolean).flatMap((fact, i) => (i ? [' · ', fact] : [fact])),
    );
    if (document.activeElement !== this.need) this.need.value = line.qty_needed;
    const [state, words] = this.verdict();
    this.badge.dataset.state = state;
    this.badge.textContent = words;
  }

  verdict() {
    const { have, ordered, missing, qty_needed: need, checked, pack, in_use: used } = this.line;
    if (this.page.list.kind === 'shopping_list') return checked ? ['ok', 'Bought'] : ['warn', 'To buy'];
    if (missing) return ['warn', have || ordered ? `${missing} missing` : used ? 'In use' : 'To get'];
    if (checked || pack || have >= need) return ['ok', pack ? 'Have some' : have ? `Have ${have.toLocaleString()}` : 'Ready'];
    return ['', `${ordered} ordered`];
  }

  menu(anchor, change) {
    const { line, page } = this;
    const { explorer } = page;
    const edit = () =>
      openForm('Line', [['name', 'Name', line.name, { required: true, maxLength: 200 }], ['notes', 'Notes', line.notes, { isLong: true, rows: 2, maxLength: 2000 }], ['url', 'Where to buy it', line.url, { type: 'url', placeholder: 'https://', maxLength: 2000 }]], 'Save', ({ name, notes, url }) =>
        page.save({ items: [{ id: line.id, name, notes, ...(url !== (line.url ?? '') && { url: READ.url(url) }) }] }),
      );
    const choose = async () => {
      const { parts } = await explorer.run('inventory_search', { limit: 500 });
      openMenu(anchor, parts.map((part) => ({ label: part.name, detail: `You have ${part.qty}`, selected: part.id === line.part, pick: () => change({ part: part.id }) })), { filter: 'Find a part', align: 'end' });
    };
    openMenu(
      anchor,
      [
        ...(line.part ? [{ label: 'Show my part', icon: icon('parts', 14), pick: () => explorer.parts.reveal(line.part, line.part_name ?? line.name) }] : []),
        { label: 'Use one of my parts', icon: icon('search', 14), pick: () => attempt(choose) },
        { label: 'Edit', icon: icon('edit', 14), pick: edit },
        { label: 'Remove from the list', icon: icon('trash', 14), danger: true, pick: () => attempt(() => explorer.run('inventory_remove', { items: [line.id] })) },
      ],
      { align: 'end' },
    );
  }
}

// ---- Files ---------------------------------------------------------------------------------

// Shows what Hardwire found in dropped files. Nothing is added before the user says so. What it can't read, an agent can.
class Import {
  constructor(explorer, files) {
    this.explorer = explorer;
    this.sources = files.map((file) => ({ file, section: h('section.source'), rows: [], state: 'reading' }));
    this.status = h('span.clip', { role: 'status' });
    this.asker = button('', () => this.ask(), { name: 'message' });
    this.adder = button('', () => attempt(() => this.add()), { kind: 'primary' });
    openDialog('import', 'Add parts', (sheet, close) => {
      this.close = close;
      sheet.append(h('div.sheet-body', { tabIndex: -1, autofocus: true }, this.sources.map((source) => source.section)), h('footer.sheet-foot', this.status, this.asker, this.adder));
    });
    for (const source of this.sources) {
      this.draw(source);
      this.read(source);
    }
  }

  async read(source) {
    try {
      source.attachment = await this.explorer.host.attach(source.file);
      source.found = await this.explorer.run('inventory_import', { file: source.attachment.uri, name: source.file.name, limit: EDITABLE });
      source.state = source.found.total ? 'parts' : 'agent';
      source.isLong = source.found.total > EDITABLE;
      source.isOn = !source.found.added_before;
      if (!source.isLong) source.rows = source.found.parts.map((part) => this.row(source, part));
    } catch (error) {
      source.state = source.attachment ? 'agent' : 'failed';
      source.error = error.message;
    }
    this.draw(source);
  }

  row(source, part) {
    const on = h('input.check', { type: 'checkbox', checked: source.isOn, 'aria-label': `Add ${part.name}`, onchange: () => this.sum() });
    const qty = h('input.field.number', { type: 'number', min: 0, max: 1000000, value: part.add, 'aria-label': 'How many', oninput: () => this.sum() });
    const name = h('input.field', { value: part.name, maxLength: 200, 'aria-label': 'Name' });
    const element = h('li', on, qty, name, h('span.chip', CATEGORIES[part.category][0]));
    return { element, on, change: () => ({ ...part, name: name.value.trim() || part.name, add: Math.max(0, Math.round(+qty.value) || 0) }) };
  }

  draw(source) {
    const { file, found, state, rows, section } = source;
    const swap = (to, label) => button(label, () => ((source.state = to), this.draw(source)), { kind: 'ghost' });
    const when = found?.added_before && new Date(found.added_before.at).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
    const words = {
      reading: 'Reading …',
      failed: source.error,
      parts: found && many(found.total, 'part'),
      agent: found?.total ? 'An agent reads it' : 'Only an agent can read this one',
    }[state];
    section.dataset.state = state;
    section.replaceChildren(
      ...[
        h('header', icon(/^image\//.test(file.type) ? 'image' : 'file', 15), h('b.clip', file.name), h('span', words), state === 'parts' && swap('agent', 'Let an agent read it'), state === 'agent' && found?.total > 0 && swap('parts', 'Use what Hardwire found')),
        state === 'agent' && (source.error || found?.note) && h('p', source.error ?? found.note),
        state === 'parts' && when && h('p.warn', `You added the ${many(found.added_before.parts, 'part')} of this file on ${when}. Tick what you want to count once more.`),
        state === 'parts' && source.isLong && h('p', 'It is too long to change here, so all of it is added as Hardwire read it. It begins like this:'),
        state === 'parts' && source.isLong && h('label.all', h('input.check', { type: 'checkbox', checked: source.isOn, onchange: (event) => ((source.isOn = event.target.checked), this.sum()) }), `Add all ${many(found.total, 'part')}`),
        state === 'parts' && h('ul', source.isLong ? found.parts.slice(0, 8).map((part) => h('li.plain', h('span', `${part.add} ×`), part.name)) : rows.map((row) => row.element)),
      ].filter(Boolean),
    );
    this.sum();
  }

  chosen = (source) => (source.state !== 'parts' ? 0 : source.isLong ? (source.isOn ? source.found.total : 0) : source.rows.filter((row) => row.on.checked).length);

  sum() {
    const isReading = this.sources.some((source) => source.state === 'reading');
    const forAgent = this.sources.filter((source) => source.state === 'agent').length;
    const parts = this.sources.reduce((sum, source) => sum + this.chosen(source), 0);
    this.status.textContent = isReading ? 'Reading …' : '';
    this.asker.hidden = !forAgent;
    this.asker.lastChild.textContent = forAgent === 1 ? 'Let an agent read it' : `Let an agent read ${forAgent} files`;
    this.asker.disabled = isReading;
    this.adder.hidden = !this.sources.some((source) => source.state === 'parts' || source.state === 'reading');
    this.adder.textContent = parts ? `Add ${many(parts, 'part')}` : 'Add';
    this.adder.disabled = isReading || !parts;
  }

  async add() {
    this.adder.disabled = true;
    let added = 0;
    try {
      for (const source of this.sources.filter(this.chosen)) {
        const { uri: file } = source.attachment;
        const again = source.found.added_before ? { again: true } : {};
        if (source.isLong) await this.explorer.run('inventory_import', { file, name: source.file.name, add: true, ...again });
        else await this.explorer.run('inventory_upsert', { file, parts: source.rows.filter((row) => row.on.checked).map((row) => row.change()), ...again });
        added += this.chosen(source);
        source.state = 'done';
        source.section.remove();
      }
    } finally {
      if (added) {
        notify(`Added ${many(added, 'part')}`);
        this.explorer.parts.clear({ sort: 'newest' });
        this.explorer.open('parts');
      }
      this.sum();
    }
    if (this.sources.every((source) => source.state === 'done')) this.close();
  }

  ask() {
    const files = this.sources.filter((source) => source.state === 'agent').map((source) => source.attachment);
    this.close();
    this.explorer.host.ask(
      `Read the attached ${files.length === 1 ? 'file' : 'files'} and add the parts to my inventory. On an invoice, count what was delivered and leave out shipping and fees. If you are not sure what something is, ask me before you add it.`,
      files,
    );
  }
}
