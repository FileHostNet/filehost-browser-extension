import {
  t, applyI18n, getSettings, apiGet, hasAccess, hostPatterns, getItems, addItem, updateItem, removeItem, mutateItems, isFinal,
  uid, watchUrl, embedCode, icon, flashDone,
} from './common.js';
import { uploadFile } from './upload.js';
import { FORMATS, parseCodes, buildLinks } from './links.js';
import { initPageLinks, foundLinks, storeFound } from './page-links.js';

applyI18n();
const $ = (id) => document.getElementById(id);

// Opened as a full tab (wider, needed by Firefox for the file picker).
if (new URLSearchParams(location.search).has('tab')) {
  document.body.classList.replace('popup', 'full');
  $('openTab').hidden = true;
}

const live = new Map(); // item id -> {pct, ctrl}
let items = [];

// ---- Tabs ----
for (const btn of document.querySelectorAll('.tab')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.tab')) {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
    }
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'p-' + btn.dataset.tab;
  });
}
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('addKey').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('openTab').addEventListener('click', async () => {
  const found = foundLinks();
  await chrome.tabs.create({ url: found.length ? await storeFound(found) : chrome.runtime.getURL('src/popup.html?tab=1') });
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
  const settings = await getSettings();
  if (!settings.apiKey) return flash(msg, t('errNoKey'));
  if (!(await hasAccess(settings.baseUrl))) {
    const ok = await chrome.permissions.request({ origins: hostPatterns(settings.baseUrl) }).catch(() => false);
    if (!ok) return flash(msg, t('errPermission'));
  }
  $('remote').disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'remote', urls });
    if (res && res.ok) {
      $('urls').value = '';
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
$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => {
  const files = [...$('file').files];
  $('file').value = '';
  if (files.length) uploadFiles(files);
});

let queue = Promise.resolve();
async function uploadFiles(files) {
  const msg = $('upmsg');
  flash(msg, '');
  const settings = await getSettings();
  if (!settings.apiKey) return flash(msg, t('errNoKey'));
  if (!(await hasAccess(settings.baseUrl))) {
    const ok = await chrome.permissions.request({ origins: hostPatterns(settings.baseUrl) }).catch(() => false);
    if (!ok) return flash(msg, t('errPermission'));
  }
  switchTo('recent');
  // Register all items first so they show as queued, then upload one after another.
  const jobs = [];
  for (const file of files) {
    const id = uid();
    const title = file.name.replace(/\.[^.]+$/, '');
    await addItem({ id, kind: 'file', source: file.name, title, status: 'uploading', added: Date.now(), size: file.size, folder: settings.folderId });
    live.set(id, { pct: 0, ctrl: new AbortController() });
    jobs.push({ id, file, title });
  }
  for (const job of jobs) queue = queue.then(() => uploadOne(job, settings));
}

async function uploadOne({ id, file, title }, settings) {
  const state = live.get(id);
  if (!state || state.ctrl.signal.aborted) return;
  try {
    const r = await uploadFile(file, {
      base: settings.baseUrl,
      key: settings.apiKey,
      folderId: settings.folderId,
      title,
      signal: state.ctrl.signal,
      onProgress: (loaded, total) => {
        state.pct = total ? loaded / total : 0;
        const bar = document.querySelector(`[data-bar="${id}"]`);
        if (bar) bar.style.width = percent(state.pct);
        const label = document.querySelector(`[data-pct="${id}"]`);
        if (label) label.textContent = percent(state.pct);
      },
    });
    if (!r.code) throw new Error(t('errUploadFailed'));
    await updateItem(id, { code: r.code, status: 'processing' });
    chrome.runtime.sendMessage({ type: 'track', id }).catch(() => {});
  } catch (e) {
    await updateItem(id, { status: 'failed', error: state.ctrl.signal.aborted ? t('btnCancel') : e.message });
  } finally {
    live.delete(id);
  }
}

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
const STATUS_KEY = { queued: 'stQueued', transferring: 'stTransferring', uploading: 'stUploading', processing: 'stProcessing', ready: 'stReady', failed: 'stFailed' };

const percent = (part) => Math.round(part * 100) + '%';

function shortLabel(s, n = 60) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

async function renderRecent(base) {
  const box = $('recent');
  box.replaceChildren();
  $('clear').hidden = !items.some((i) => isFinal(i.status));
  if (!items.length) {
    box.append(el('div', { class: 'empty' }, icon('upload'), t('emptyRecent')));
    return;
  }
  for (const i of items) {
    const label = i.title || i.source || i.code || '';
    const pct = live.has(i.id) ? live.get(i.id).pct : i.progress || 0;
    const showBar = i.status === 'uploading' || i.status === 'transferring';
    const cls = i.status === 'ready' ? 'ready' : i.status === 'failed' ? 'failed' : 'active';
    const err = el('div', { class: 'err' }, i.status === 'failed' && i.error ? i.error : '');
    const tool = (name, title, onclick, extra = '') => {
      const btn = el('button', { class: 'btn icon-btn plain ' + extra, type: 'button', title, 'aria-label': title }, icon(name));
      btn.addEventListener('click', () => onclick(btn));
      return btn;
    };
    box.append(
      el('div', { class: 'item' },
        el('div', { class: 'row' },
          icon(KIND_ICON[i.kind] || 'video', 'kind'),
          el('div', { class: 'grow' },
            el('span', { class: 'name line', title: i.source || label }, shortLabel(label)),
            el('span', { class: 'badge ' + cls }, t(STATUS_KEY[i.status] || 'stQueued') + ' ', el('span', { 'data-pct': i.id }, showBar && pct ? percent(pct) : ''))
          ),
          i.code ? tool('copy', t('tipCopyLink'), (btn) => copy(watchUrl(base, i.code), btn, err)) : null,
          i.code ? tool('code', t('tipCopyEmbed'), (btn) => copy(embedCode(base, i.code), btn, err)) : null,
          live.has(i.id)
            ? tool('close', t('btnCancel'), () => live.get(i.id) && live.get(i.id).ctrl.abort(), 'danger')
            : tool('close', t('btnRemove'), () => removeItem(i.id), 'danger')
        ),
        showBar ? el('div', { class: 'bar' }, el('i', { 'data-bar': i.id, style: 'width:' + percent(pct) })) : null,
        err
      )
    );
  }
}

// Interrupted file uploads (popup closed) cannot continue.
async function settleOrphans() {
  await mutateItems((l) =>
    l.map((i) => (i.kind === 'file' && i.status === 'uploading' && !live.has(i.id) ? { ...i, status: 'failed', error: t('errInterrupted') } : i))
  );
}

$('clear').addEventListener('click', () => mutateItems((l) => l.filter((i) => !isFinal(i.status))));

// ---- Links tab ----
const selected = new Set();

function renderReady() {
  const box = $('ready');
  box.replaceChildren();
  const ready = items.filter((i) => i.status === 'ready' && i.code);
  if (!ready.length) {
    box.append(el('div', { class: 'empty' }, t('emptyReady')));
    return;
  }
  for (const i of ready) {
    const cb = el('input', { type: 'checkbox' });
    cb.checked = selected.has(i.code);
    cb.addEventListener('change', () => (cb.checked ? selected.add(i.code) : selected.delete(i.code)));
    box.append(el('label', { class: 'item pick' }, cb, el('span', { class: 'name grow', title: i.title || i.code }, shortLabel(i.title || i.code))));
  }
}

$('all').addEventListener('change', () => {
  for (const i of items) {
    if (i.status === 'ready' && i.code) $('all').checked ? selected.add(i.code) : selected.delete(i.code);
  }
  renderReady();
});

for (const f of FORMATS) {
  const o = document.createElement('option');
  o.value = f.id;
  o.textContent = t(f.label);
  $('format').append(o);
}

async function fetchInfo(settings, codes) {
  const map = new Map();
  for (let i = 0; i < codes.length; i += 40) {
    try {
      const json = await apiGet(settings, '/api/file/info', { file_code: codes.slice(i, i + 40).join(',') });
      for (const r of json.result || []) {
        const code = r.file_code || r.filecode;
        if (code) map.set(code, { title: r.title, thumb: r.thumbnail || (r.thumbnails && r.thumbnails.single) || '' });
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      /* 404: none of these codes known, fall back to codes */
    }
  }
  return map;
}

$('gen').addEventListener('click', async () => {
  const msg = $('linkmsg');
  flash(msg, '');
  const codes = [];
  for (const c of [...selected, ...parseCodes($('codes').value)]) if (!codes.includes(c)) codes.push(c);
  if (!codes.length) return flash(msg, t('errEmpty'));
  const settings = await getSettings();
  let info = new Map();
  if (settings.apiKey && (await hasAccess(settings.baseUrl))) {
    try {
      info = await fetchInfo(settings, codes);
    } catch (e) {
      return flash(msg, e.message);
    }
  }
  const title = (code) => (items.find((i) => i.code === code) || {}).title;
  const entries = codes.map((code) => ({ code, title: title(code), ...(info.get(code) || {}) }));
  $('outbox').hidden = false;
  $('out').value = buildLinks(entries, $('format').value, settings.baseUrl);
});

$('copyOut').addEventListener('click', () => {
  if ($('out').value) copy($('out').value, $('copyOut'), $('linkmsg'));
});

// ---- Live data ----
async function refresh() {
  items = await getItems();
  const s = await getSettings();
  renderRecent(s.baseUrl);
  renderReady();
  $('home').href = s.baseUrl;
  $('getKey').href = s.baseUrl + '/dashboard/settings/api';
  $('nokey').hidden = Boolean(s.apiKey);
  $('target').textContent = s.folderId === '0' ? t('folderTop') : s.folderName || s.folderId;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.recent || changes.settings)) refresh();
});

initPageLinks({ el, flash, copy, switchTo })();

(async () => {
  await settleOrphans();
  await refresh();
})();
