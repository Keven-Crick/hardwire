// Virtual radio for this workbench only. No shared storage, no networking APIs.
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { h } from './dom.js';
import { preview } from './sim/wifi/http.js';

export function wifiPanel(board) {
  const role = h('select', { 'aria-label': 'Role' }, h('option', 'Station'), h('option', 'SoftAP'));
  const ssid = h('input', { placeholder: 'SSID', maxLength: 32, 'aria-label': 'SSID' });
  const password = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Test passphrase', maxLength: 63, 'aria-label': 'Test passphrase' });
  const section = h('section');
  const output = h('output');
  const path = h('input', { value: '/', maxLength: 1024, 'aria-label': 'Local path' });
  const open = h('button', { type: 'button', onclick: ask }, 'GET :80');
  const status = h('small', 'Static preview • scripts, links and resources disabled');
  const page = h('iframe', { hidden: true, sandbox: '', referrerPolicy: 'no-referrer', title: 'Sketch HTTP response' });
  const own = () => role.selectedIndex === 1;

  function apply() {
    const name = ssid.value;
    if (!name || new TextEncoder().encode(name).length > 32 || !/^[ -~]{8,63}$/.test(password.value)) {
      status.textContent = 'Use 1 to 32 SSID bytes and 8 to 63 printable ASCII characters.';
      return;
    }
    board.tell({ op: 'radio', profile: [name, password.value, own()] });
    password.value = '';
    board.reset();
    status.textContent = 'Starting…';
  }

  function ask() {
    open.disabled = true;
    status.textContent = 'Waiting for sketch…';
    board.tell({ op: 'page', own: own(), path: path.value });
  }

  const host = h('aside', { hidden: true }); // screen.js shows it while this board is on the Virtual Screen
  host.attachShadow({ mode: 'closed' }).append(
    h('link', { rel: 'stylesheet', href: '/static/css/wifi-panel.css' }), // not a <style>: the policy of the page, style-src 'self', blocks it in here too
    h(
      'details',
      h('summary', 'Virtual Wi-Fi / Web Page'),
      h('p', h('small', 'Offline • Use test values only. Applying restarts the board.')),
      h('div', role, ssid),
      h('div', password, h('button.primary', { type: 'button', onclick: apply }, 'Apply')),
      section,
      output,
      h('div', path, open),
      status,
      page,
    ),
  );
  document.body.append(host);
  return {
    element: host,
    clear() {
      page.hidden = true;
      page.removeAttribute('srcdoc');
      open.disabled = false;
      output.textContent = section.textContent = '';
    },
    show({ status: line, error, body }) {
      open.disabled = false;
      status.textContent = error ?? line;
      page.hidden = !!error;
      if (!error) page.srcdoc = preview(body);
    },
    update({ networks, count, last, problem }) {
      section.textContent = networks.map(n => `${n.isOwn ? 'SoftAP' : 'STA'} · ${n.name} · ${n.ip ?? 'waiting'} · DHCP ${n.lease ?? 'none'}`).join(' / ') || problem || 'Not connected';
      output.textContent = `ESP-NOW · ${count} packets` + (last ? `\n${last.from} · ${last.size} bytes\n${last.hex}` : '');
    },
    remove: () => host.remove(),
  };
}
