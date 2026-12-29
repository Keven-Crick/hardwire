// What all displays have in common: their glass.

export const numbers = (size) => size.split('x').map(Number); // '128x64' -> [128, 64]

// The first pixel that the glass has in each row. corner is the radius of its corners. A round glass is all corner.
export function edges(w, h, corner) {
  return Int16Array.from({ length: h }, (_, y) => {
    const up = corner - 0.5 - Math.min(y, h - 1 - y);
    return up > 0 ? Math.round(corner - Math.sqrt(corner ** 2 - up ** 2)) : 0;
  });
}

// The brightness that an eye sees for an amount of light. 1 is full.
export const seen = (light) => light ** 0.45;

// How bright the light behind the glass is. A pin that dims it switches it on and off all the time, so this is the average of some milliseconds.
export class Backlight {
  level = 0;
  since = -Infinity;

  constructor(board, plus) {
    this.meter = board.current(plus, 'GND');
    this.end = board.end(plus);
  }

  // True if it looks different now.
  changed(at) {
    if (at - this.since < 20e6) return false;
    this.since = at;
    const now = seen(this.meter.take(at) * (this.end.share ?? 1));
    if (now === this.level || (Math.abs(now - this.level) < 0.02 && now > 0 && now < 1)) return false;
    this.level = now;
    return true;
  }
}
