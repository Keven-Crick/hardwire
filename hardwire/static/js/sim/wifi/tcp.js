// TCP, as far as somebody needs it who opens connections to a program: nothing gets lost on the way here, unless the program has no room for it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
export const [FIN, SYN, RST, PUSH, ACK] = [1, 2, 4, 8, 16];
const MOST = 1436; // bytes in a piece, unless the program wants less
const WINDOW = 0xffff; // as much may come without an answer
const AGAIN = 400e6; // ns after which it sends once more what nobody has confirmed
const TRIES = 20;

const word = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];
const long = (bytes, at) => ((word(bytes, at) << 16) | word(bytes, at + 2)) >>> 0;

// port: the one it goes to.
export function readSegment(bytes) {
  const head = (bytes[12] >> 4) * 4;
  if (head < 20 || head > bytes.length || !word(bytes, 0) || !word(bytes, 2)) return null;
  if (bytes[13] & SYN && bytes[13] & (FIN | RST)) return null;
  let most = MOST;
  for (let at = 20; at < head && bytes[at];) {
    if (bytes[at] === 1) { at++; continue; }
    const length = bytes[at + 1];
    if (!(length >= 2 && at + length <= head)) return null;
    if (bytes[at] === 2) {
      if (length !== 4 || !word(bytes, at + 2)) return null;
      most = Math.min(most, word(bytes, at + 2));
    }
    at += length;
  }
  return { from: word(bytes, 0), port: word(bytes, 2), seq: long(bytes, 4), ack: long(bytes, 8), flags: bytes[13], window: word(bytes, 14), most, data: bytes.slice(head) };
}

export class Connection {
  isOpen = false;
  rest = new Uint8Array(0); // what the program hasn't confirmed yet, or not even got
  sent = 0; // how much of that is on its way
  room = 0; // how much of it the program wants to have on its way at most
  most = MOST;
  next = 0; // the number of the byte that comes next from there
  isLast = false; // after `rest` nothing more comes from here
  isDone = false; // and the program knows that
  isEmpty = false; // nothing more comes from there
  tries = 0;

  // on: { send(segment), data(bytes), ended(why), over() }
  constructor(cpu, port, on) {
    Object.assign(this, { cpu, port, on });
    this.at = Math.floor(Math.random() * 2 ** 32); // the number of the first byte in `rest`
    this.begin();
    this.watch();
  }

  begin() {
    this.on.send({ seq: this.at - 1, flags: SYN, window: WINDOW, options: [2, 4, MOST >> 8, MOST & 255] });
  }

  write(bytes) {
    const all = new Uint8Array(this.rest.length + bytes.length);
    all.set(this.rest);
    all.set(bytes, this.rest.length);
    this.rest = all;
    this.push();
  }

  // Nothing more comes from here.
  finish() {
    this.isLast = true;
    this.push();
  }

  tell(flags, data = [], seq = this.at + this.sent) {
    this.on.send({ seq, ack: this.next, flags: flags | ACK, window: WINDOW, data });
  }

  push() {
    if (!this.isOpen || this.isOver) return;
    while (this.sent < this.rest.length && this.sent < this.room) {
      const data = this.rest.subarray(this.sent, Math.min(this.sent + this.most, this.room));
      this.tell(PUSH, data);
      this.sent += data.length;
    }
    if (this.isLast && !this.isDone && this.sent === this.rest.length) {
      this.tell(FIN);
      this.sent++;
    }
  }

  take({ seq, ack, flags, window, most, data }) {
    if (flags & RST) return this.over(this.isOpen ? 'The program broke the connection off.' : 'Nobody in the program listens on this port.');
    if (!this.isOpen) {
      if (!(flags & SYN) || !(flags & ACK) || ack !== this.at) return;
      Object.assign(this, { isOpen: true, next: (seq + 1) >>> 0, room: window, most, tries: 0 });
      this.tell(0);
      return this.push();
    }
    if (!(flags & ACK) || flags & SYN) return;
    const got = (ack - this.at) | 0;
    if (got > 0 && got <= this.sent) {
      this.isDone = got > this.rest.length; // the end counts as one byte
      this.rest = this.rest.subarray(got);
      this.at = ack;
      this.sent -= got;
      this.tries = 0;
    }
    this.room = window;
    if (data.length || flags & FIN) {
      const isNew = seq === this.next && !this.isEmpty;
      if (isNew) this.next = (seq + data.length + (flags & FIN ? 1 : 0)) >>> 0;
      this.tell(0);
      if (isNew && data.length) this.on.data(data);
      if (isNew && flags & FIN) this.isEmpty = true;
    }
    if (this.isEmpty && !this.isLast) return this.finish();
    if (this.isEmpty && this.isDone) return this.over(null);
    this.push();
  }

  // Looks from time to time whether everything has arrived.
  watch() {
    const [at, wasOpen] = [this.at, this.isOpen];
    this.cpu.later(AGAIN, () => {
      if (this.isOver) return;
      if (at === this.at && wasOpen === this.isOpen && (this.sent || !this.isOpen)) {
        if (++this.tries === TRIES) return this.end('The program doesn\'t answer.');
        this.sent = 0;
        if (this.isOpen) this.push();
        else this.begin();
      }
      this.watch();
    });
  }

  // Breaks it off.
  end(why) {
    if (this.isOpen && !this.isOver) this.tell(RST);
    this.over(why);
  }

  // why: null if both sides are done.
  over(why) {
    if (this.isOver) return;
    this.isOver = true;
    this.on.over();
    this.on.ended(why);
  }
}
