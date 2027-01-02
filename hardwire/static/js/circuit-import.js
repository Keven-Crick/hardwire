// A circuit that somebody has drawn becomes the wiring plan. A schematic of KiCad or LTspice does that on this computer, without an AI, and so does a build guide that somebody has shared as a file. A photo or a
// drawing goes to the agent, who can look at it.
import { api } from './api.js';
import { attempt, button, h, openDialog } from './dom.js';
import { currentSession } from './store.js';

const SCHEMATIC = /\.(kicad_sch|asc|asy|cir|ckt|net|sp|spice)$/i;
const PICTURE = /\.(png|jpe?g|webp)$/i;
const GUIDE = /\.html?$/i; // from share.js
export const CIRCUITS = '.kicad_sch,.asc,.asy,.cir,.ckt,.net,.sp,.spice,.png,.jpg,.jpeg,.webp,.html'; // what a file picker shows
export const isCircuit = ({ name }) => [SCHEMATIC, PICTURE, GUIDE].some((kind) => kind.test(name));

// actions: { ask(text, attachments), open(tab, item) }
export function takeCircuit(files, actions) {
  const drawn = files.filter(({ name }) => SCHEMATIC.test(name)); // with its other sheets and symbols
  const pictures = files.filter(({ name }) => PICTURE.test(name));
  const [guide, another] = files.filter(({ name }) => GUIDE.test(name));
  if (another) throw new Error('A chat has one wiring plan, so drop one shared guide at a time.');
  if (guide) return importPlan(guide.name, (session, replace) => api.importGuide(session, guide, replace), actions);
  if (drawn.length) return importPlan(drawn[0].name, (session, replace) => api.importSchematic(session, drawn, replace), actions);
  if (!pictures.length) throw new Error('Hardwire reads schematics of KiCad (.kicad_sch) and LTspice (.asc), netlists (.cir), photos or drawings of a circuit (.png, .jpg, .webp), and build guides that somebody has shared (.hardwire.html).');
  const where = pictures.length > 1 ? 'these pictures' : 'this picture';
  return actions.ask(
    `Build the circuit in ${where} on a breadboard. Follow skill:schematic-to-breadboard: first list every part with its value and its pins, and say what you can\u2019t read for certain. Ask me first if that changes the circuit. Then make the wiring plan, and check it.`,
    pictures,
  );
}

// send(session, replace): gives the file to the server
async function importPlan(name, send, actions, replace = false) {
  const session = currentSession();
  if (!session) throw new Error('Open a chat first. The wiring plan is a file in its folder.');
  try {
    report(await send(session.id, replace), name, actions);
  } catch (error) {
    if (error.detail?.code !== 'exists') throw error;
    openDialog('small', 'Replace the wiring plan?', (sheet, close) =>
      sheet.append(
        h('div.sheet-body', h('p', error.message)),
        h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost', autofocus: true }), button('Replace', () => (close(), attempt(() => importPlan(name, send, actions, true))), { kind: 'danger' })),
      ),
    );
  }
}

// What was made, and what somebody has to look at before they build it
function report({ wiring, summary, review_items: items, problems }, name, actions) {
  const open = items.filter(({ unresolved }) => unresolved);
  const isReady = !wiring.unresolved && problems.every(({ level }) => level === 'warning'); // else there is something to mend or to settle before anybody builds it
  const points = [...problems, ...items.toSorted((a, b) => open.includes(b) - open.includes(a))].map(({ part, message }) => (part ? `${part}: ${message}` : message));
  const list = (title, rows) => rows.length > 0 && [h('h3', title), h('ul', rows.map(({ part, message }) => h('li', part && h('b', `${part} `), message)))];
  const ask = () => actions.ask([`I imported ${name} as the wiring plan. Help me with these points, one after the other:`, ...points].join('\n- '));
  actions.open('wiring');
  openDialog('small', wiring.title ?? 'A shared build', (sheet, close) =>
    sheet.append(
      h('div.sheet-body.import-report', h('p', summary), list('Wrong in the circuit', problems), list('Settle these before you build it', open), list(open.length ? 'And look at these' : 'Look at these before you build it', items.filter((item) => !open.includes(item)))),
      h(
        'footer.sheet-foot',
        points.length > 0 && button('Ask the agent', () => (close(), ask()), { kind: isReady ? 'ghost' : 'primary', autofocus: !isReady }),
        button('Build it step by step', () => (close(), actions.open('wiring', {})), { kind: isReady ? 'primary' : 'ghost', autofocus: isReady }),
      ),
    ),
  );
}
