// A handle between two areas. Drag it, or focus it and use the arrow keys; a double click goes back to the start.
import { h } from './dom.js';
import { remember, remembered } from './store.js';

// measure(event) turns the pointer into a size; without it, the size is the share of the parent in percent.
export function gutter({ side, across = false, name, label, start = 50, min = 15, max = 85, step = 2, measure, apply }) {
  let value = remembered(name, start);
  const share = (event) => {
    const box = element.parentElement.getBoundingClientRect();
    return across ? ((event.clientY - box.top) / box.height) * 100 : ((event.clientX - box.left) / box.width) * 100;
  };
  const set = (next) => {
    value = Math.max(min, Math.min(max, next));
    element.ariaValueNow = String(Math.round(value));
    apply(value);
  };
  const element = h(`div.gutter${across ? '.across' : ''}`, {
    role: 'separator',
    tabIndex: 0,
    'aria-label': label,
    'aria-orientation': across ? 'horizontal' : 'vertical',
    'aria-valuemin': min,
    'aria-valuemax': max,
    dataset: side ? { side } : {},
    onpointerdown: (event) => {
      event.preventDefault();
      element.setPointerCapture(event.pointerId);
      element.classList.add('active');
      element.parentElement.classList.add('resizing');
    },
    onpointermove: (event) => element.hasPointerCapture(event.pointerId) && set((measure ?? share)(event)),
    onlostpointercapture: () => {
      element.classList.remove('active');
      element.parentElement.classList.remove('resizing');
      remember(name, value);
    },
    ondblclick: () => {
      set(start);
      remember(name, value);
    },
    onkeydown: (event) => {
      const way = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!way) return;
      event.preventDefault();
      set(value + way * step);
      remember(name, value);
    },
  });
  set(value);
  return element;
}
