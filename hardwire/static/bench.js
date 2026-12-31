// What the user has on the desk, as entered under My Bench in the settings: { printer, bed_mm, nozzle_mm, filament, tools, region }, each of them optional. Here is what it
// means for a printed case. bench.py tells the agents the same.
import CHOICES from './bench.json.js';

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

// The thickness of a wall that should have this many mm. Where base and lid meet, the rim of one stands beside the edge of the other. A slicer goes all around each of them, which makes two lines side by
// side, and where there is less room it presses more plastic into it than fits. If the user has said which nozzle it is, the wall has whole lines of it.
export function wallFor(mm, bench = {}) {
  const { nozzle, lid } = exactness(bench);
  const thick = Math.max(mm, 4 * nozzle + lid);
  return bench.nozzle_mm ? inLines(thick, nozzle) : thick;
}
