// A <select> in the look of the site: a button and a list with full-width entries. The select stays in the
// page as the source of truth; picking an entry sets its value and fires "change", and new options or a value
// set by code show after refresh().

import { icon } from './common.js';

let count = 0;

export function dropdown(select, { onOpen } = {}) {
  const box = document.createElement('div');
  const button = document.createElement('button');
  const text = document.createElement('span');
  const list = document.createElement('div');
  const id = 'dd' + ++count;
  let at = -1; // the entry under the keyboard or the pointer
  let typed = '';
  let typedAt = 0;

  box.className = 'dd ' + select.className;
  button.type = 'button';
  button.className = 'dd-button';
  button.setAttribute('role', 'combobox');
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-controls', id);
  text.className = 'line';
  text.dir = 'auto';
  button.append(text, icon('chevron'));
  list.className = 'dd-list';
  list.id = id;
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  select.before(box);
  box.append(select, button, list);
  select.className = '';
  select.hidden = true;
  if (select.id) {
    button.id = select.id + 'Button';
    const label = document.querySelector(`label[for="${select.id}"]`);
    if (label) {
      label.htmlFor = button.id;
      label.id = label.id || select.id + 'Label';
      button.setAttribute('aria-labelledby', `${label.id} ${button.id}`);
    }
  }
  if (select.getAttribute('aria-label')) button.setAttribute('aria-label', select.getAttribute('aria-label'));

  const entries = () => [...list.children];

  function mark(index, scroll = true) {
    at = index;
    entries().forEach((e, i) => e.classList.toggle('at', i === index));
    const entry = entries()[index];
    if (entry) button.setAttribute('aria-activedescendant', entry.id);
    else button.removeAttribute('aria-activedescendant');
    if (entry && scroll) entry.scrollIntoView({ block: 'nearest' });
  }

  function refresh() {
    const chosen = select.selectedOptions[0];
    text.textContent = chosen ? chosen.textContent.trim() : '';
    button.disabled = select.disabled;
    list.replaceChildren(...[...select.options].map((option, i) => {
      const entry = document.createElement('div');
      entry.id = `${id}-${i}`;
      entry.className = 'dd-entry';
      entry.setAttribute('role', 'option');
      entry.setAttribute('aria-selected', String(option.selected));
      entry.style.setProperty('--depth', option.dataset.depth || 0);
      const name = document.createElement('span');
      name.className = 'line';
      name.dir = 'auto';
      name.textContent = option.textContent.trim();
      name.title = name.textContent;
      entry.append(name, icon('check'));
      entry.addEventListener('pointermove', () => at !== i && mark(i, false));
      entry.addEventListener('click', () => pick(i));
      return entry;
    }));
    if (list.hidden) return;
    place();
    mark(Math.min(Math.max(at, 0), select.options.length - 1));
  }

  // Towards the side with more room: a popup cannot show anything beyond its edge.
  function place() {
    const spot = button.getBoundingClientRect();
    const below = innerHeight - spot.bottom - 12;
    const up = below < Math.min(list.scrollHeight, 220) && spot.top - 12 > below;
    list.classList.toggle('up', up);
    list.style.maxHeight = Math.max(110, Math.min(288, up ? spot.top - 12 : below)) + 'px';
  }

  function open() {
    if (!list.hidden || button.disabled) return;
    if (onOpen && onOpen() === false) return;
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    place();
    mark(select.selectedIndex);
  }

  function close() {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    mark(-1);
  }

  function pick(index) {
    const changed = index !== select.selectedIndex;
    select.selectedIndex = index;
    refresh();
    close();
    button.focus();
    if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  button.addEventListener('click', () => (list.hidden ? open() : close()));
  button.addEventListener('blur', close);
  list.addEventListener('mousedown', (e) => e.preventDefault()); // the button keeps the focus
  button.addEventListener('keydown', (e) => {
    const last = select.options.length - 1;
    const steps = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last, PageDown: at + 7, PageUp: at - 7 };
    if (list.hidden) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      return open();
    }
    if (e.key === 'Escape') {
      e.preventDefault(); // closes the list, not the popup
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(at);
    } else if (e.key in steps) {
      e.preventDefault();
      mark(Math.min(last, Math.max(0, steps[e.key])));
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typed = (Date.now() - typedAt < 800 ? typed : '') + e.key.toLowerCase();
      typedAt = Date.now();
      const hit = [...select.options].findIndex((o) => o.textContent.trim().toLowerCase().startsWith(typed));
      if (hit >= 0) mark(hit);
    }
  });
  button.setAttribute('aria-expanded', 'false');
  refresh();
  return { refresh, busy: (on) => box.classList.toggle('busy', on) };
}
