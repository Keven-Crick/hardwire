// Local preview: the only transport is the chip's in-memory TCP peer.
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { text } from './keys.js';

export function getPage(network, path, done) {
  if (!network?.ip) throw Error('No IP address yet.');
  if (!/^\/(?!\/)[a-zA-Z0-9_./%?=&+~-]{0,1023}$/.test(path)) throw Error('Use a local path such as /lamp?on=1');
  const { net, ip } = network;
  const reply = new Uint8Array(256 * 1024);
  let total = 0;
  const link = net.connect(80, {
    data(chunk) {
      if (total + chunk.length > reply.length) return link.end('Page exceeds 256 KiB.');
      reply.set(chunk, total);
      total += chunk.length;
    },
    ended(error) {
      if (error) return done({ error });
      const raw = new TextDecoder().decode(reply.subarray(0, total));
      const at = raw.indexOf('\r\n\r\n');
      if (at < 0 || !/^HTTP\/1\.[01] \d{3} /.test(raw)) return done({ error: 'Not an HTTP response.' });
      done({ status: raw.split('\r\n', 1)[0], body: raw.slice(at + 4) });
    },
  });
  link.write(text(`GET ${path} HTTP/1.0\r\nHost: ${ip}\r\nConnection: close\r\n\r\n`));
  net.cpu.later(10e9, () => link.end('Page timed out.'));
}

// Never parse untrusted markup in the document, even in a detached DOM. Rebuild only
// these literal formatting tokens; no URLs, attributes, CSS, script or active content.
export function preview(body) {
  const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const safe = escaped.replace(/&lt;(\/?(?:h[1-6]|br|p|div|b|strong|em|i|pre|code|ul|li|ol|hr|button))&gt;/gi, '<$1>');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><body>${safe}`;
}
