// A job for a board, such as a build or a flash: how far it is, or why it failed.
import { api } from './api.js';
import { attempt, button, fill, h, howToGet } from './dom.js';
import { icon } from './icons.js';

export const DOING = { flash: 'Flashing', erase: 'Erasing', reset: 'Restarting', probe: 'Asking the chip', build: 'Building', monitor: 'Reading', fuses: 'Reading fuses', debug: 'Debugging', dump: 'Copying its flash' };

export class JobView {
  element = h('div.job', { hidden: true });

  // ask(text) puts a text into the message box of the chat.
  constructor(ask) {
    this.ask = ask;
  }

  // While a job runs only its progress moves: a button that was replaced several times a second could not be clicked. null: no job
  show(job) {
    if (job?.error?.code === 'which_project') job = null; // a question and no failure, and buildAndRun() asks it
    const key = job ? `${job.id} ${job.state}` : null;
    if (key !== this.key) {
      this.key = key;
      this.progress = null;
      const isFailed = job?.state === 'failed';
      const content = job && (job.state === 'running' ? this.running(job) : isFailed ? this.failed(job) : done(job));
      this.element.hidden = !content;
      this.element.className = isFailed ? 'job failed' : 'job';
      this.element.role = isFailed ? 'alert' : 'status';
      fill(this.element, content);
    }
    this.progress?.(job);
  }

  running(job) {
    const [share, line, bar] = [h('span'), h('span.clip.mono'), h('i')];
    const meter = h('div.meter', bar);
    this.progress = ({ progress, line: text }) => {
      const known = progress !== null;
      share.textContent = known ? `${Math.round(progress)}%` : '';
      line.textContent = text;
      bar.style.width = known ? `${progress}%` : '30%';
      meter.dataset.busy = !known;
    };
    return [h('div.job-line', h('b', DOING[job.verb] ?? job.verb), share, line, h('span.space'), job.stoppable && button('Stop', () => attempt(() => api.cancelJob(job.id)), { kind: 'ghost' })), meter];
  }

  failed({ verb, error: { code, message, diagnostics = [], last_lines = [], get } }) {
    const lines = diagnostics.length ? [...diagnostics, '…', ...last_lines] : last_lines;
    const request = code === 'build_failed' ? 'Fix the build and compile again for the same target. Stop before flashing.' : 'Find the cause and fix it.';
    const report = () => this.ask(`The ${verb} failed: ${message}\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n\n${request}`);
    return [
      h('div.job-line', icon('warn', 15), h('b', message), h('span.space'), !get && button('Send to the agent', report)),
      get && h('p', howToGet(get)),
      lines.length > 0 && h('pre', lines.join('\n')),
    ];
  }
}

function done({ state, verb, result }) {
  if (state !== 'done' || !['flash', 'erase'].includes(verb)) return null;
  const words = verb === 'erase' ? 'Erased.' : `Flashed ${result?.artifact?.name ?? ''}${result?.with ? ` with ${result.with}` : ''}.`;
  return h('p.aside', icon('check', 14), h('span', words));
}
