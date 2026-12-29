// How Hardwire itself gets a newer version, starts again or ends. The buttons are in Settings, under About, and a newer version also shows below the agents.
import { api } from './api.js';
import { attempt, button, h, notify, openDialog } from './dom.js';
import { isAtWork, set, state, watch } from './store.js';

let wanted = null; // the version that takes the place of this one right now

const DO = { update: 'Update', restart: 'Restart', stop: 'Stop' };

// Ends Hardwire, and with it the agents. If some are at work, the user has to say yes. An update always asks, because one stray click would restart everything.
export async function leave(how, isSure = false) {
  const busy = state.sessions.filter(isAtWork).length;
  const isUpdate = how === 'update';
  if ((busy || isUpdate) && !isSure) {
    openDialog('small', isUpdate ? `Update Hardwire to ${state.update.latest}?` : `${DO[how]} Hardwire?`, (sheet, close) =>
      sheet.append(
        h(
          'div.sheet-body',
          isUpdate && h('p', 'Hardwire will restart to install the update.'),
          busy > 0 && h('p', `${busy === 1 ? 'An agent is' : `${busy} agents are`} at work and will stop. What is done so far stays.`),
        ),
        h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost', autofocus: true }), button(DO[how], () => (close(), leave(how, true)), { kind: busy ? 'danger' : 'primary' })),
      ),
    );
    return;
  }
  set({ leaving: how, trouble: null });
  wanted = isUpdate ? state.update.latest : null;
  try {
    const { port } = await api.leave(how);
    if (how !== 'stop') set({ leaving: 'again' });
    if (port && port !== Number(location.port)) moved(port);
  } catch (error) {
    if (!error.detail) return; // it was gone before its answer could get here
    wanted = null;
    set({ leaving: null, trouble: isUpdate ? error.detail : null });
    if (!isUpdate) notify(error.message, 'error');
  }
}

// It is there again. If that is another version, this page has loaded itself again before it gets here, see hello in live.js.
watch('online', () => {
  if (!state.online || !state.leaving) return;
  set({ leaving: null, trouble: wanted ? { message: `This is still version ${state.version}. The terminal says why.` } : null });
  wanted = null;
});

// The page can't see whether somebody answers at another port, so it leaves the step to the user.
function moved(port) {
  openDialog('small', `Hardwire is now at port ${port}`, (sheet) =>
    sheet.append(h('div.sheet-body', h('p', 'Its page has a new address.')), h('footer.sheet-foot', h('a.button.primary', { href: `http://${location.hostname}:${port}/` }, 'Open it'))),
  );
}

export const lookForUpdate = () =>
  attempt(async () => {
    const update = await api.lookForUpdate();
    set({ update });
    if (!update.newer) notify('This is the latest version.');
  });
