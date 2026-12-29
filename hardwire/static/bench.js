// What the user has on the desk, as entered under My Bench in the settings: { printer, bed_mm, nozzle_mm, filament, tools, region }, each of them optional. Here is what it
// means for a printed case. bench.py tells the agents the same.
import CHOICES from './bench.json' with { type: 'json' };

export const { printers: PRINTERS, filaments: FILAMENTS, tools: TOOLS, regions: REGIONS } = CHOICES;
export const NOZZLES = CHOICES.nozzles.map(([mm]) => mm);

const USUAL = { nozzle: 0.4, filament: 'PLA' };

// A thickness as whole lines of the nozzle. Anything in between leaves a slicer a gap that it has to fill with thin extra lines.
export const inLines = (mm, nozzle) => Math.ceil(mm / nozzle - 1e-6) * nozzle;

// How exact a case has to be, in mm. lid: air between the rim of the base and the lid, room: air around a part, thin: the thinnest that still has two lines
export function exactness({ nozzle_mm: nozzle = USUAL.nozzle, filament = USUAL.filament } = {}) {
  const [, more] = CHOICES.nozzles.find(([mm]) => mm === nozzle);
  const { lid, room } = FILAMENTS[filament];
  return { nozzle, lid: lid + more, room: room + more, thin: 2 * nozzle };
}

// The thickness of a wall that should have this many mm. Where base and lid meet, its halves stand beside each other, and each needs a line of its own. If nobody has said which nozzle it is, it stays
// as it is.
export function wallFor(mm, bench = {}) {
  const { nozzle, lid } = exactness(bench);
  return bench.nozzle_mm ? inLines(Math.max(mm, 2 * nozzle + 2 * lid), nozzle) : mm;
}
