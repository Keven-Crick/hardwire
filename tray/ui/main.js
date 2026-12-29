// The small window at the icon. It shows the status that the supervisor sends, and passes on what you press.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const STATES = {
  stopped: ['off', 'Stopped'],
  starting: ['working', 'Starting'],
  running: ['ready', 'Running'],
  updating: ['working', 'Updating'],
  error: ['failed', 'Problem'],
};
const NOTES = { installed: 'The newest one', failed: "Couldn't find out", fetching: 'Trying it out first' };

let now; // the last status
let chosen = ''; // its port, as the field shows it

function draw(status) {
  now = status;
  const { state, alive, message, port, version, update, busy } = status;
  const [dot, word] = STATES[state];
  $('pill').dataset.state = dot;
  $('state').textContent = word;
  say(message ?? about(state, port, update), message !== null || state === 'error');

  const isReady = update.is === 'ready';
  const isFetching = update.is === 'fetching';
  $('open').disabled = busy || (isAbsent() && isFetching);
  $('open').textContent = isAbsent() ? `${isFetching ? 'Getting' : 'Install'} Hardwire ${update.detail}` : 'Open Hardwire';
  $('power').disabled = busy || isAbsent();
  $('power').textContent = alive ? 'Stop' : 'Start';
  $('power').title = alive ? 'Ends what its agents are doing' : '';
  $('restart').disabled = busy || !alive;

  // What somebody is typing stays, whatever happens around it.
  const untouched = $('port').value === chosen;
  chosen = String(status.chosen_port || '');
  if (untouched) $('port').value = chosen;
  drawPort();

  $('login').checked = status.at_login;

  $('version').textContent = version ? `Version ${version}` : isAbsent() ? 'Not installed' : 'Version';
  $('note').textContent = (state !== 'updating' && NOTES[update.is]) || '';
  $('note').title = update.is === 'failed' ? update.detail : '';
  $('update').hidden = isAbsent();
  $('update').disabled = busy || isFetching || update.is === 'checking';
  $('update').firstElementChild.hidden = !isReady;
  $('update').lastElementChild.textContent = isReady ? `Update to ${update.detail}` : isFetching ? `Getting ${update.detail}` : update.is === 'checking' ? 'Checking' : 'Check for updates';
  $('update').title = isReady && alive ? 'If the new version works, it ends what the agents are doing, and starts Hardwire again' : '';
  $('quit').disabled = busy;
}

// Hardwire isn't on this computer, but it can be installed from here.
const isAbsent = () => now.version === null && ['ready', 'fetching'].includes(now.update.is);

const about = (state, port, update) =>
  ({
    stopped: 'Open Hardwire starts it.',
    starting: 'Ready in a few seconds.',
    running: `On port ${port}. Only this computer can open it.`,
    updating: `Installing ${update.detail ?? 'the new version'}. Your chats and settings stay.`,
    error: "Hardwire runs, but it doesn't answer. Give it a moment.",
  })[state];

function say(text, isWrong) {
  $('about').textContent = text;
  $('about').dataset.wrong = isWrong;
}

function drawPort() {
  $('move').hidden = $('port').value === chosen;
  $('move').disabled = now.busy;
  $('move').textContent = now.alive ? 'Restart to use it' : now.state === 'error' ? 'Start with it' : 'Save';
}

const act = (what) => invoke('act', { what }).catch((why) => say(String(why), true));

$('open').onclick = () => act(isAbsent() ? 'update' : 'open');
$('power').onclick = () => act(now.alive ? 'stop' : 'start');
$('restart').onclick = () => act('restart');
$('login').onchange = () => act('login');
$('update').onclick = () => act(now.update.is === 'ready' ? 'update' : 'check');
$('quit').onclick = () => act('quit');

$('port').oninput = () => {
  $('port').value = $('port').value.replace(/\D/g, '');
  $('wrong').hidden = true;
  drawPort();
};
$('ports').onsubmit = async (event) => {
  event.preventDefault();
  if ($('move').hidden) return;
  const port = Number($('port').value);
  $('port').value = port || '';
  drawPort();
  try {
    await invoke('set_port', { port });
  } catch (why) {
    $('wrong').textContent = why;
    $('wrong').hidden = false;
  }
};

// Escape works when it is let go: if the window goes away in the middle of a key press, WebKit on Linux loses the next one. Without the
// first line macOS would beep.
addEventListener('keydown', (event) => event.key === 'Escape' && event.preventDefault());
addEventListener('keyup', ({ key }) => key === 'Escape' && act('hide'));
listen('port', () => $('port').select());
listen('problem', ({ payload }) => say(payload, true));
// The window is always as high as the card.
new ResizeObserver(() => invoke('fit', { height: $('card').offsetHeight })).observe($('card'));
// Listen first and ask then, so that no change is missed in between.
listen('status', ({ payload }) => draw(payload))
  .then(() => invoke('status'))
  .then(draw);
