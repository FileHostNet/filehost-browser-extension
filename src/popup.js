import {
  t, applyI18n, getSettings, apiGet, hasAccess, hostPatterns, getItems, addItem, updateItem, removeItem, mutateItems, isFinal,
  uid, watchUrl, embedCode,
} from './common.js';
import { uploadFile } from './upload.js';
import { FORMATS, parseCodes, buildLinks } from './links.js';

applyI18n();
const $ = (id) => document.getElementById(id);

// Opened as a full tab (wider, needed by Firefox for the file picker).
if (new URLSearchParams(location.search).has('tab')) {
  document.body.classList.remove('popup');
  document.body.style.maxWidth = '640px';
  document.body.style.margin = '0 auto';
  $('openTab').hidden = true;
}

const live = new Map(); // item id -> {pct, ctrl}
let items = [];

// ---- Tabs ----
for (const btn of document.querySelectorAll('.tab')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b === btn);
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'p-' + btn.dataset.tab;
  });
}
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('openTab').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/popup.html?tab=1') });
  window.close();
});

function flash(el, text, ok) {
  el.textContent = text || '';
  el.className = 'msg ' + (text ? (ok ? 'ok' : 'bad') : '');
}

async function copy(text, el) {
  try {
    await navigator.clipboard.writeText(text);
    flash(el, t('copied'), true);
    setTimeout(() => flash(el, ''), 1500);
  } catch (e) {
    flash(el, e.message);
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
        if (bar) bar.style.width = Math.round(state.pct * 100) + '%';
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

const STATUS_KEY = { queued: 'stQueued', transferring: 'stTransferring', uploading: 'stUploading', processing: 'stProcessing', ready: 'stReady', failed: 'stFailed' };

function shortLabel(s, n = 60) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

async function renderRecent(base) {
  const box = $('recent');
  box.replaceChildren();
  if (!items.length) {
    box.append(el('div', { class: 'empty' }, t('emptyRecent')));
    return;
  }
  for (const i of items) {
    const label = i.title || i.source || i.code || '';
    const pct = live.has(i.id) ? live.get(i.id).pct : i.progress || 0;
    const showBar = i.status === 'uploading' || i.status === 'transferring';
    const cls = i.status === 'ready' ? 'ready' : i.status === 'failed' ? 'failed' : 'active';
    const status = el('span', { class: 'badge ' + cls }, t(STATUS_KEY[i.status] || 'stQueued'));
    const actions = el('div', { class: 'row' });
    if (i.code) {
      const msg = el('span', { class: 'msg ok' });
      actions.append(
        el('button', { class: 'btn small', type: 'button', title: t('tipCopyLink'), onclick: () => copy(watchUrl(base, i.code), msg) }, t('btnCopyLink')),
        el('button', { class: 'btn small', type: 'button', title: t('tipCopyEmbed'), onclick: () => copy(embedCode(base, i.code), msg) }, t('btnCopyEmbed')),
        msg
      );
    }
    if (live.has(i.id)) {
      actions.append(el('button', { class: 'btn small', type: 'button', onclick: () => live.get(i.id) && live.get(i.id).ctrl.abort() }, t('btnCancel')));
    } else {
      actions.append(el('button', { class: 'btn small', type: 'button', style: 'margin-left:auto', onclick: () => removeItem(i.id) }, t('btnRemove')));
    }
    box.append(
      el('div', { class: 'item' },
        el('div', { class: 'row between' }, el('span', { class: 'name grow', title: i.source || label }, shortLabel(label)), status),
        showBar ? el('div', { class: 'bar' }, el('i', { 'data-bar': i.id, style: `width:${Math.round(pct * 100)}%` })) : null,
        i.status === 'failed' && i.error ? el('div', { class: 'err' }, i.error) : null,
        actions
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
    box.append(el('label', { class: 'item row' }, cb, el('span', { class: 'name grow', title: i.title || i.code }, shortLabel(i.title || i.code))));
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
  const entries = codes.map((code) => ({ code, ...(info.get(code) || {}) }));
  $('out').value = buildLinks(entries, $('format').value, settings.baseUrl);
});

$('copyOut').addEventListener('click', () => {
  if ($('out').value) copy($('out').value, $('linkmsg'));
});

// ---- Live data ----
async function refresh() {
  items = await getItems();
  const s = await getSettings();
  renderRecent(s.baseUrl);
  renderReady();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recent) refresh();
});

(async () => {
  await settleOrphans();
  await refresh();
})();
