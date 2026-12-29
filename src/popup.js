import {
  t, applyI18n, getSettings, saveSettings, apiGet, hasAccess, getItems, addItem, updateItem, removeItem, mutateItems, isFinal,
  uid, itemUrl, embedCode, icon, flashDone, accountState, uploadLock,
} from './common.js';
import { uploadFile } from './upload.js';
import { FORMATS, parseCodes, buildLinks } from './links.js';
import { initPageLinks, foundLinks, storeFound } from './page-links.js';
import { dropdown } from './select.js';
import { initSettings, resumeLater, resumeNow } from './settings.js';

applyI18n();
const $ = (id) => document.getElementById(id);

// Opened as a full tab (wider, and where files are uploaded: a popup closes too easily).
const fullTab = new URLSearchParams(location.search).has('tab');
if (fullTab) {
  document.body.classList.replace('popup', 'full');
  $('openTab').hidden = true;
  $('pick').title = t('tipKeepOpen');
}

const live = new Map(); // item id -> {pct, ctrl, started, release}: the uploads of this page
let items = [];
let baseUrl = '';
const account = accountState();

// ---- Tabs ----
const tabs = [...document.querySelectorAll('.tab')];
// In languages with long words the four names do not fit beside their icons: the icons go.
const bar = document.querySelector('.tabs');
let settingsOpen = false;
const fitTabs = () => {
  bar.classList.remove('tight');
  bar.classList.toggle('tight', bar.scrollWidth > bar.clientWidth);
};
fitTabs();
new MutationObserver(fitTabs).observe(bar, { childList: true, characterData: true, subtree: true });
for (const btn of tabs) {
  btn.addEventListener('click', () => {
    showSettings(false);
    for (const b of tabs) {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
      b.tabIndex = b === btn ? 0 : -1;
    }
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'p-' + btn.dataset.tab;
  });
}
document.querySelector('.tabs').addEventListener('keydown', (e) => {
  const shown = tabs.filter((b) => !b.hidden);
  const at = shown.indexOf(e.target);
  const step = (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) * (document.documentElement.dir === 'rtl' ? -1 : 1);
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1 : step ? (at + step + shown.length) % shown.length : -1;
  if (at < 0 || to < 0) return;
  e.preventDefault();
  shown[to].focus();
  shown[to].click();
});

// ---- Settings: a view of this window. The gear opens it; the gear, the arrow or a tab leaves it ----
let forKey = false; // opened from Upload because the key is missing: back there once it works
const loadSettings = initSettings({
  onKeyWorks: (text) => {
    if (!forKey) return;
    switchTo('upload');
    flash($('upmsg'), text, true);
  },
});
function showSettings(on) {
  if (on === settingsOpen) return;
  settingsOpen = on;
  document.body.classList.toggle('in-settings', on);
  $('options').setAttribute('aria-expanded', String(on));
  $('p-settings').hidden = !on;
  const tab = tabs.find((b) => b.classList.contains('active'));
  tab.setAttribute('aria-selected', String(!on));
  $('p-' + tab.dataset.tab).hidden = on;
  if (on) return loadSettings();
  forKey = false;
}
$('options').addEventListener('click', () => showSettings(!settingsOpen));
$('back').addEventListener('click', () => {
  showSettings(false);
  $('options').focus();
});
$('addKey').addEventListener('click', () => {
  showSettings(true);
  forKey = true;
});
$('getKey').addEventListener('click', resumeLater);
$('openTab').addEventListener('click', async () => {
  const found = foundLinks();
  const url = found.length ? await storeFound(found) : chrome.runtime.getURL('src/popup.html?tab=1');
  await chrome.tabs.create({ url: url + (settingsOpen ? '&settings=1' : '') });
  window.close();
});

function flash(el, text, ok) {
  el.textContent = text || '';
  el.className = 'msg ' + (text ? (ok ? 'ok' : 'bad') : '');
}

async function copy(text, btn, msg) {
  try {
    await navigator.clipboard.writeText(text);
    flashDone(btn);
  } catch (e) {
    flash(msg, e.message);
  }
}

// ---- Remote upload ----
$('remote').addEventListener('click', async () => {
  const urls = $('urls').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const msg = $('upmsg');
  flash(msg, '');
  if (!urls.length) return flash(msg, t('errEmpty'));
  const refused = await account.allow();
  if (refused) return flash(msg, t(refused));
  $('remote').disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'remote', urls });
    if (res && res.ok) {
      $('urls').value = '';
      flash($('recentmsg'), res.folderGone ? t('folderGone') : '');
      switchTo('recent');
    } else {
      flash(msg, (res && res.error) || t('errUploadFailed'));
    }
  } finally {
    $('remote').disabled = false;
  }
});

function switchTo(tab) {
  document.querySelector(`.tab[data-tab="${tab}"]`).click();
}

// ---- Local file upload ----
$('pick').addEventListener('click', async () => {
  // A popup closes when the file dialog opens (Firefox) or on any click elsewhere: the tab takes over.
  if (!fullTab) {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/popup.html?tab=1') });
    return window.close();
  }
  if (!account.settings || !account.settings.apiKey) return flash($('upmsg'), t('errNoKey'));
  if (account.access) return $('file').click();
  const refused = await account.allow();
  if (refused) return flash($('upmsg'), t(refused));
  account.access = true;
  $('file').click(); // a browser that no longer takes the click as the user's opens it on the next one
});
$('file').addEventListener('change', () => {
  const files = [...$('file').files];
  $('file').value = '';
  if (files.length) uploadFiles(files);
});

/** Holds the upload's lock until the returned function is called: it tells other pages that the upload runs. */
const holdLock = (id) =>
  new Promise((granted) => {
    navigator.locks.request(uploadLock(id), () => new Promise((release) => granted(release)));
  });

let queue = Promise.resolve();
async function uploadFiles(files) {
  const msg = $('upmsg');
  flash(msg, '');
  const settings = await getSettings();
  if (!settings.apiKey) return flash(msg, t('errNoKey'));
  if (!(await hasAccess(settings.baseUrl))) return flash(msg, t('errPermission'));
  switchTo('recent');
  // Register all items first so they show as queued, then upload one after another.
  const jobs = [];
  for (const file of files) {
    const id = uid();
    const title = file.name.replace(/\.[^.]+$/, '');
    const release = await holdLock(id);
    live.set(id, { pct: 0, ctrl: new AbortController(), release });
    // The same file again continues an interrupted upload: its old row goes.
    await mutateItems((l) => l.filter((i) => !(i.interrupted && i.source === file.name && i.size === file.size)));
    await addItem({ id, kind: 'file', source: file.name, title, status: 'queued', added: Date.now(), size: file.size, folder: settings.folderId });
    jobs.push({ id, file, title });
  }
  for (const job of jobs) queue = queue.then(() => uploadOne(job));
}

async function uploadOne({ id, file, title }) {
  const state = live.get(id);
  if (!state) return; // canceled while queued
  state.started = true;
  try {
    // Read now: an earlier upload may have found the default folder gone.
    const settings = await getSettings();
    await updateItem(id, { status: 'uploading' });
    const r = await uploadFile(file, {
      base: settings.baseUrl,
      key: settings.apiKey,
      folderId: settings.folderId,
      title,
      signal: state.ctrl.signal,
      onState: (status) => updateItem(id, { status }),
      onFolderGone: () => {
        saveSettings({ folderId: '0', folderName: '' });
        flash($('recentmsg'), t('folderGone'));
      },
      onProgress: (loaded, total) => {
        state.pct = total ? loaded / total : 0;
        const row = rows.get(id);
        if (!row) return;
        row.bar.style.width = percent(state.pct);
        row.pct.textContent = percent(state.pct);
      },
    });
    if (!r.code) throw new Error(t('errUploadFailed'));
    if (r.kind === 'file') {
      await updateItem(id, { status: 'ready', page: r.url, progress: 1 });
    } else {
      await updateItem(id, { code: r.code, status: 'processing' });
      chrome.runtime.sendMessage({ type: 'track', id }).catch(() => {});
    }
  } catch (e) {
    await updateItem(id, { status: 'failed', error: state.ctrl.signal.aborted ? t('errCanceled') : e.message });
  } finally {
    live.delete(id);
    state.release();
    renderRecent();
  }
}

function cancelUpload(id) {
  const job = live.get(id);
  // Running in another page: that page sees the mark and cancels.
  if (!job) return updateItem(id, { cancel: true });
  job.ctrl.abort();
  if (job.started) return;
  live.delete(id);
  job.release();
  return removeItem(id);
}

window.addEventListener('beforeunload', (e) => {
  if (!live.size) return;
  e.preventDefault();
  e.returnValue = '';
});

// ---- Recent list ----
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const kid of kids) if (kid !== null && kid !== undefined) e.append(kid);
  return e;
}

const KIND_ICON = { remote: 'cloud', file: 'upload', copy: 'folder-plus' };
const STATUS_KEY = { queued: 'stQueued', waiting: 'stWaiting', transferring: 'stTransferring', uploading: 'stUploading', processing: 'stProcessing', ready: 'stReady', failed: 'stFailed' };
const UPLOADING = ['queued', 'waiting', 'uploading']; // a local file that still needs its page

const percent = (part) => Math.round(part * 100) + '%';

function shortLabel(s, n = 60) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Rows stay while their upload changes, so that focus and copy marks stay too.
const rows = new Map(); // item id -> row

/** The children of a box in this order; what is where it belongs is not moved. */
function arrange(box, nodes) {
  for (const child of [...box.children]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, at) => {
    if (box.children[at] !== node) box.insertBefore(node, box.children[at] || null);
  });
}

function buildRow(id) {
  const item = () => items.find((i) => i.id === id);
  const tool = (name, title, onclick, extra = '') => {
    const btn = el('button', { class: 'btn icon-btn plain ' + extra, type: 'button', title, 'aria-label': title, 'data-act': name }, icon(name));
    btn.addEventListener('click', () => onclick(btn));
    return btn;
  };
  const err = el('div', { class: 'err' });
  const note = el('div', { class: 'muted sub' });
  const row = {
    err,
    note,
    kind: el('span'),
    name: el('span', { class: 'name line', dir: 'auto' }),
    badge: el('span', { class: 'badge' }),
    status: document.createTextNode(''),
    pct: el('span'),
    bar: el('i'),
    copy: tool('copy', t('tipCopyLink'), (btn) => copy(itemUrl(baseUrl, item()), btn, err)),
    embed: tool('code', t('tipCopyEmbed'), (btn) => copy(embedCode(baseUrl, item().code), btn, err)),
    open: tool('open', t('btnOpen'), () => chrome.tabs.create({ url: itemUrl(baseUrl, item()) })),
    retry: tool('retry', t('btnRetry'), () => retry(id, err)),
    cancel: tool('close', t('btnCancel'), () => cancelUpload(id), 'danger'),
    remove: tool('trash', t('btnRemove'), () => removeItem(id), 'danger'),
  };
  row.badge.append(row.status, row.pct);
  row.barBox = el('div', { class: 'bar' }, row.bar);
  row.node = el('div', { class: 'item' },
    el('div', { class: 'row' },
      row.kind,
      el('div', { class: 'grow' }, row.name, row.badge),
      row.copy, row.embed, row.open, row.retry, row.cancel, row.remove
    ),
    row.barBox, note, err
  );
  return row;
}

async function retry(id, msg) {
  const refused = await account.allow();
  if (refused) return void (msg.textContent = t(refused));
  const res = await chrome.runtime.sendMessage({ type: 'retry', id });
  if (!res || !res.ok) flash($('recentmsg'), (res && res.error) || t('errUploadFailed'));
  else flash($('recentmsg'), res.folderGone ? t('folderGone') : '');
}

function updateRow(row, i) {
  const label = i.title || i.source || i.code || '';
  const job = live.get(i.id);
  const pct = job ? job.pct : i.progress || 0;
  const showBar = i.status === 'uploading' || i.status === 'transferring';
  const local = i.kind === 'file' && !i.code && UPLOADING.includes(i.status);
  if (row.iconName !== i.kind) {
    row.iconName = i.kind;
    row.kind.replaceChildren(icon(KIND_ICON[i.kind] || 'video', 'kind'));
  }
  row.name.textContent = shortLabel(label);
  row.name.title = i.source || label;
  row.badge.className = 'badge ' + (i.status === 'ready' ? 'ready' : i.status === 'failed' ? 'failed' : 'active');
  row.status.data = t(STATUS_KEY[i.status] || 'stQueued') + ' ';
  row.pct.textContent = showBar && pct ? percent(pct) : '';
  row.barBox.hidden = !showBar;
  row.bar.style.width = percent(pct);
  row.note.textContent = i.status === 'waiting' ? t('noteWaiting') : '';
  row.note.hidden = !row.note.textContent;
  const error = i.status === 'failed' && i.error ? i.error : '';
  if (row.error !== error) row.err.textContent = row.error = error;
  row.copy.hidden = !itemUrl(baseUrl, i);
  row.embed.hidden = !i.code;
  row.open.hidden = !(i.status === 'ready' && itemUrl(baseUrl, i));
  row.retry.hidden = !(i.status === 'failed' && i.kind === 'remote' && i.source);
  row.cancel.hidden = !local;
  row.remove.hidden = local;
}

function renderRecent() {
  const box = $('recent');
  $('clear').hidden = !items.some((i) => isFinal(i.status));
  for (const id of rows.keys()) if (!items.some((i) => i.id === id)) rows.delete(id);
  if (!items.length) {
    box.replaceChildren(el('div', { class: 'empty' }, icon('upload'), t('emptyRecent')));
    return;
  }
  arrange(box, items.map((i) => {
    if (!rows.has(i.id)) rows.set(i.id, buildRow(i.id));
    updateRow(rows.get(i.id), i);
    return rows.get(i.id).node;
  }));
}

// File uploads whose page is gone cannot continue on their own: those whose lock is free.
async function settleOrphans() {
  await mutateItems(async (l) => {
    const held = new Set((await navigator.locks.query()).held.map((lock) => lock.name));
    return l.map((i) =>
      i.kind === 'file' && !i.code && UPLOADING.includes(i.status) && !held.has(uploadLock(i.id))
        ? { ...i, status: 'failed', error: t('errInterrupted'), interrupted: true }
        : i
    );
  });
}

$('clear').addEventListener('click', () => mutateItems((l) => l.filter((i) => !isFinal(i.status))));

// ---- Links tab ----
const selected = new Set(); // codes of videos, page addresses of other files
const readyRows = new Map();
const readyKey = (i) => i.code || i.page;
const readyItems = () => items.filter((i) => i.status === 'ready' && readyKey(i));

function renderReady() {
  const box = $('ready');
  const ready = readyItems();
  for (const key of readyRows.keys()) if (!ready.some((i) => readyKey(i) === key)) readyRows.delete(key);
  if (!ready.length) {
    box.replaceChildren(el('div', { class: 'empty' }, t('emptyReady')));
    return;
  }
  arrange(box, ready.map((i) => {
    const key = readyKey(i);
    let row = readyRows.get(key);
    if (!row) {
      const cb = el('input', { type: 'checkbox' });
      cb.addEventListener('change', () => {
        cb.checked ? selected.add(key) : selected.delete(key);
        generate();
      });
      const name = el('span', { class: 'name grow', dir: 'auto' });
      row = { cb, name, node: el('label', { class: 'item pick' }, cb, name) };
      readyRows.set(key, row);
    }
    row.cb.checked = selected.has(key);
    row.name.textContent = shortLabel(i.title || i.source || key);
    row.name.title = i.title || key;
    return row.node;
  }));
}

$('all').addEventListener('change', () => {
  for (const i of readyItems()) $('all').checked ? selected.add(readyKey(i)) : selected.delete(readyKey(i));
  renderReady();
  generate();
});

for (const f of FORMATS) {
  const o = document.createElement('option');
  o.value = f.id;
  o.textContent = t(f.label);
  $('format').append(o);
}
dropdown($('format'));

/** Name, thumbnail and kind of the account's own codes; asked once for each. */
const infoOf = new Map();
async function fetchInfo(settings, wanted) {
  const map = infoOf;
  const codes = wanted.filter((code) => !map.has(code));
  for (const code of codes) map.set(code, {});
  for (let i = 0; i < codes.length; i += 50) {
    try {
      const json = await apiGet(settings, '/api/file/info', { file_code: codes.slice(i, i + 50).join(',') });
      for (const r of json.result || []) {
        const code = r.file_code || r.filecode;
        if (!code) continue;
        map.set(code, { title: r.title, thumb: r.thumbnail || (r.thumbnails && r.thumbnails.single) || '' });
        if (r.type === 'file') Object.assign(map.get(code), { type: 'file', url: r.download_url });
      }
    } catch (e) {
      if (e.status !== 404) for (const code of codes.slice(i)) map.delete(code); // not answered: asked again
      if (e.status === 401 || e.status === 403) throw e;
      /* 404: none of these codes known, fall back to codes */
    }
  }
  return map;
}

/** The codes follow every choice at once: what is picked, what is typed, the format. */
let generation = 0;
async function generate() {
  const run = ++generation;
  const msg = $('linkmsg');
  const settings = await getSettings();
  const known = new Set(items.map((i) => i.code).filter(Boolean));
  const { entries, ignored } = parseCodes([...selected, $('codes').value].join('\n'), settings.baseUrl, known);
  const skipped = ignored.length ? t('ignoredWords', [shortLabel(ignored.join(', '), 80)]) : '';
  if (!entries.length) {
    $('outbox').hidden = true;
    return flash(msg, skipped);
  }
  let info = new Map();
  let problem = ''; // names and thumbnails are missing then, the links are not
  if (settings.apiKey && (await hasAccess(settings.baseUrl))) {
    try {
      info = await fetchInfo(settings, entries.filter((e) => e.type === 'video' || e.type === 'file').map((e) => e.code));
    } catch (e) {
      problem = e.message;
    }
  }
  if (run !== generation) return; // a later choice is already being answered
  const full = entries.map((e) => {
    const item = items.find((i) => (e.url ? i.page === e.url : i.code === e.code)) || {};
    return { ...e, title: item.title, ...(info.get(e.code) || {}) };
  });
  $('outbox').hidden = false;
  $('out').value = buildLinks(full, $('format').value, settings.baseUrl);
  flash(msg, problem || skipped);
}
$('format').addEventListener('change', generate);
let typing = 0;
$('codes').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(generate, 350);
});

$('copyOut').addEventListener('click', () => {
  if ($('out').value) copy($('out').value, $('copyOut'), $('linkmsg'));
});

// ---- Live data ----
async function refresh() {
  items = await getItems();
  const s = await getSettings();
  baseUrl = s.baseUrl;
  for (const i of items) if (i.cancel && live.has(i.id) && !live.get(i.id).ctrl.signal.aborted) cancelUpload(i.id);
  renderRecent();
  renderReady();
  $('home').href = s.baseUrl;
  $('getKey').href = s.baseUrl + '/dashboard/settings/api';
  $('nokey').hidden = Boolean(s.apiKey);
  $('target').textContent = s.folderId === '0' ? t('folderTop') : s.folderName || s.folderId;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.recent || changes.settings)) refresh();
});

(async () => {
  if (new URLSearchParams(location.search).has('settings') || (!fullTab && (await resumeNow()))) {
    showSettings(true);
    forKey = !fullTab;
  }
  // Links found while the settings are open do not take the user away from them.
  initPageLinks({ el, flash, copy, switchTo: (tab) => settingsOpen || switchTo(tab), account })();
})();

(async () => {
  await settleOrphans();
  await refresh();
})();
