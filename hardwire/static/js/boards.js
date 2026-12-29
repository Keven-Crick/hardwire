// Choosing a board, and getting firmware onto it. Used by the header, the Virtual Screen and the launch menu.
import { api } from './api.js';
import { attempt, button, h, howToGet, openDialog, openMenu } from './dom.js';
import { icon } from './icons.js';
import { boardFor, chooseTarget, runsHere } from './live.js';
import { boardById, chipName, currentSession, deviceById, deviceName, isVirtual, state, targetName } from './store.js';
import { fact } from './thread.js';

// Boards on USB that can be used. A debug probe is a tool, not a board.
export const usbBoards = () => state.devices.filter((device) => device.mode !== 'probe');
export const virtualBoards = () => state.boards.filter((board) => board.sim);

export const deviceFacts = (device) => [chipName(device.chip), device.port?.split('/').pop() ?? device.mount].filter(Boolean).join(' · ');
export const boardFacts = (board) => [chipName(board.chip), board.cpu].filter(Boolean).join(' · ');

// Some virtual boards need a program that is not part of Hardwire. For each one that is missing: its name, how to get it, and
// the chips that would run in it.
export const RUNNERS = { qemu: 'QEMU', renode: 'Renode' };
export function missingRunners() {
  const waiting = virtualBoards().filter((board) => !board.sim.available);
  return [...Map.groupBy(waiting, (board) => board.sim.runner)].map(([runner, boards]) => ({ name: RUNNERS[runner], get: boards[0].sim.get, chips: [...new Set(boards.map((board) => chipName(board.chip)))].sort().join(', ') }));
}

export function openBoardMenu(anchor, options) {
  const item = (target, label, detail, name, more) => ({ label, detail, icon: icon(name, 15), selected: state.target === target, pick: () => chooseTarget(target), ...more });
  const usb = usbBoards().map((device) => item(device.id, deviceName(device), deviceFacts(device), 'usb'));
  openMenu(
    anchor,
    [
      { heading: 'On USB' },
      ...(usb.length ? usb : [item(null, 'Plug in a board', 'It appears by itself', 'usb')]),
      { heading: 'Virtual' },
      ...virtualBoards().filter((board) => board.sim.available).map((board) => item(`sim:${board.id}`, board.name, boardFacts(board), 'screen')),
      ...missingRunners().map(({ name, get, chips }) => ({ label: `More with ${name}…`, detail: chips, icon: icon('open', 15), pick: () => openDialog('small', `${name} is not installed`, (sheet) => sheet.append(h('div.sheet-body', needs({ name, get, chips })))) })),
    ],
    { filter: state.boards.length > 12 ? 'Find a board' : null, ...options },
  );
}

// What to say about an emulator that is missing.
export const needs = ({ name, get, chips }) => h('p.aside', h('span', `Virtual boards with ${chips} run in ${name}, which is not on this computer yet. `, howToGet(get)));

const boardIdOf = (target) => (isVirtual(target) ? target.slice(4) : deviceById(target)?.board);

// ---- Firmware ------------------------------------------------------------------------------

export function pickImage(target) {
  const files = runsHere(target) ? boardFor(state.session, target).bench.files : ['.bin', '.hex', '.uf2', '.elf'];
  const input = h('input', { type: 'file', accept: files.join(','), onchange: () => input.files[0] && attempt(() => useImage(target, input.files[0])) });
  input.click();
}

// The server reads the file, says what it is, and keeps it, so a virtual board can load it again after a refresh.
export async function useImage(target, file) {
  await put(target, await api.importImage(file, boardIdOf(target)));
}

// Compiles the project of the open chat. If there are several, the user picks one.
export async function buildAndRun(target, path = '.') {
  const board = boardIdOf(target);
  try {
    const { artifact } = await api.run('build', { path, ...(board && { board }) });
    await put(target, artifact);
  } catch (error) {
    if (error.detail?.last_lines) return; // the compiler's words are on show where the build was running
    if (error.detail?.code !== 'which_project') throw error;
    const names = error.detail.problems[0].accepted;
    openDialog('small', 'Which project?', (sheet, close) => sheet.append(h('div.sheet-body.stacked', names.map((name) => button(name, () => (close(), attempt(() => buildAndRun(target, name))))))));
  }
}

export const canBuild = () => !!currentSession();

// A virtual board just takes it. For a real one, you first see exactly what will be written, and where.
async function put(target, artifact) {
  if (runsHere(target)) await boardFor(state.session, target).load({ name: artifact.name, url: artifact.url });
  else if (isVirtual(target)) await api.run('flash', { device: target, artifact: artifact.id });
  else confirmFlash(target, artifact);
}

function confirmFlash(target, artifact) {
  const device = deviceById(target);
  openDialog('small', `Flash ${targetName(target)}?`, (sheet, close) => {
    const flash = () => {
      close();
      attempt(() => api.run('flash', { device: target, artifact: artifact.id }));
    };
    sheet.append(
      h(
        'div.sheet-body',
        h('dl.facts', fact('file', artifact.name), fact('chip', chipName(artifact.chip)), fact('port', device?.port ?? device?.mount ?? 'USB'), artifact.offset && fact('offset', artifact.offset), fact('size', artifact.size), fact('sha256', artifact.sha256)),
        device?.board && boardById(device.board)?.chip !== artifact.chip && h('p.aside.error', icon('warn', 14), h('span', `This image is for the ${chipName(artifact.chip)}. The board has the ${chipName(boardById(device.board).chip)}.`)),
      ),
      h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost' }), button('Flash', flash, { kind: 'primary', name: 'zap', autofocus: true })),
    );
  });
}
