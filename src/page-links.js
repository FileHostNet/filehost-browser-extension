// The "This page" tab: FileHost.net links found on the page the extension was opened on.

import { t, icon, getSettings, uid } from './common.js';
import { scanTab, checkLinks, downloadPage, formatSize, MAX_LINKS } from './finder.js';

const MAX_TABS = 20; // tabs opened by one click, and copies saved without asking
const TYPE_KEY = { video: 'typeVideo', file: 'typeFile', folder: 'typeFolder', video_folder: 'typeVideoFolder' };
const TYPE_ICON = { video: 'video', file: 'file', folder: 'folder', video_folder: 'video-folder' };
const STATE = {
  checking: ['active', 'stChecking'],
  active: ['ready', 'stAvailable'],
  processing: ['active', 'stProcessing'],
  missing: ['failed', 'stMissing'],
  saved: ['ready', 'stSaved'],
};

let links = []; // { path, url, type, code, label, checked, state, name, size, files }
let truncated = false; // the page has more than MAX_LINKS

/** Keeps a list for a full tab (the browser forgets it when it closes) and returns that tab's address. */
export async function storeFound(found, error) {
  const id = uid();
  await chrome.storage.session.set({ ['found:' + id]: { links: found, error: error || '', truncated: Boolean(found.truncated) } });
  return chrome.runtime.getURL(`src/popup.html?tab=1&found=${id}`);
}

export const foundLinks = () => Object.assign(links.slice(), { truncated });

export function initPageLinks({ el, flash, copy, switchTo, account }) {
  const $ = (id) => document.getElementById(id);
  const msg = $('pagemsg');
  const usable = () => links.filter((l) => l.state !== 'missing');
  const chosen = () => usable().filter((l) => l.checked);
  const toSave = () => chosen().filter((l) => l.type === 'video' && l.state !== 'saved');
  let batch = null; // { kind, urls, at }: more picked than one click opens
  let confirmSave = 0; // the number asked about
  let scanError = '';
  let baseUrl = '';

  function render() {
    const box = $('found');
    box.replaceChildren();
    $('foundCount').textContent = links.length ? String(links.length) : '';
    $('foundbar').hidden = $('foundactions').hidden = !links.length;
    $('foundMore').textContent = truncated ? t('noteTruncated', [String(MAX_LINKS)]) : '';
    $('foundMore').hidden = !truncated;
    if (!links.length && !scanError) box.append(el('div', { class: 'empty' }, icon('download'), t('emptyPage')));
    for (const l of links) {
      const cb = el('input', { type: 'checkbox' });
      cb.checked = l.checked && l.state !== 'missing';
      cb.disabled = l.state === 'missing';
      cb.addEventListener('change', () => {
        l.checked = cb.checked;
        update();
      });
      const facts = [t(TYPE_KEY[l.type])];
      if (l.files !== undefined) facts.push(t('filesCount', [String(l.files)]));
      if (l.size) facts.push(formatSize(l.size));
      const [cls, key] = STATE[l.state] || [];
      box.append(
        el('label', { class: 'item pick' + (cb.disabled ? ' off' : ''), title: l.url },
          cb,
          icon(TYPE_ICON[l.type], 'kind'),
          el('span', { class: 'grow' },
            el('span', { class: 'name line', dir: 'auto' }, l.name || l.label || l.url.replace('https://', '')),
            el('span', { class: 'muted line sub' }, facts.join(' · '))
          ),
          key ? el('span', { class: 'badge ' + cls }, t(key)) : null
        )
      );
    }
    update();
  }

  function update() {
    const picked = chosen();
    $('foundPicked').textContent = t('pickedCount', [String(picked.length), String(links.length)]);
    $('foundAll').checked = picked.length > 0 && picked.length === usable().length;
    for (const id of ['pgDownload', 'pgOpen', 'pgCopy']) $(id).disabled = !picked.length;
    const save = toSave().length;
    $('pgSave').disabled = !save;
    batch = null;
    confirmSave = 0;
    label('pgDownload', t('btnDownload'));
    label('pgOpen', t('btnOpen'));
    label('pgSave', save ? t('btnSaveCount', [String(save)]) : t('btnSaveAccount'));
  }

  const label = (id, text) => ($(id).querySelector('span').textContent = text);

  $('foundAll').addEventListener('change', () => {
    for (const l of links) l.checked = $('foundAll').checked;
    render();
  });

  /** Opens up to MAX_TABS pages; with more picked, each further click opens the next ones. */
  async function openTabs(kind, urls) {
    flash(msg, '');
    if (!batch || batch.kind !== kind) {
      update();
      batch = { kind, urls, at: 0 };
    }
    const run = batch;
    const part = run.urls.slice(run.at, run.at + MAX_TABS);
    run.at += part.length;
    if (run.urls.length > MAX_TABS) {
      flash(msg, t('okOpened', [String(run.at), String(run.urls.length)]), true);
      const left = Math.min(MAX_TABS, run.urls.length - run.at);
      const id = kind === 'download' ? 'pgDownload' : 'pgOpen';
      if (left) label(id, t(kind === 'download' ? 'btnDownloadNext' : 'btnOpenNext', [String(left)]));
      else {
        label(id, t(kind === 'download' ? 'btnDownload' : 'btnOpen'));
        batch = null;
      }
    } else {
      batch = null;
    }
    // One page comes to the front; several open behind this one.
    for (const url of part) await chrome.tabs.create({ url, active: run.urls.length === 1 });
  }

  $('pgOpen').addEventListener('click', () => openTabs('open', chosen().map((l) => l.url)));
  $('pgDownload').addEventListener('click', () => openTabs('download', chosen().map(downloadPage)));
  $('pgCopy').addEventListener('click', () => copy(chosen().map((l) => l.url).join('\n'), $('pgCopy'), msg));

  $('pgSave').addEventListener('click', async () => {
    flash(msg, '');
    const videos = toSave();
    if (!videos.length) return flash(msg, t('errEmpty'));
    const refused = await account.allow();
    if (refused) return flash(msg, t(refused));
    if (videos.length > MAX_TABS && confirmSave !== videos.length) {
      confirmSave = videos.length;
      label('pgSave', t('btnSaveConfirm', [String(videos.length)]));
      return flash(msg, t('askSave', [String(videos.length)]), true);
    }
    $('pgSave').disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'save',
        videos: videos.map((l) => ({ code: l.code, url: l.url, title: l.name || l.label, ready: l.state === 'active' })),
      });
      if (!res || !res.ok) return flash(msg, (res && res.error) || t('errSave'));
      for (const l of videos) if ([res.saved, res.own, res.before].some((codes) => codes.includes(l.code))) l.state = 'saved';
      const text = [];
      if (res.saved.length) text.push(t('okSavedCount', [String(res.saved.length)]));
      if (res.own.length) text.push(t('okOwnCount', [String(res.own.length)]));
      if (res.before.length) text.push(t('okBeforeCount', [String(res.before.length)]));
      if (res.failed) text.push(t('errSaveCount', [String(res.failed)]) + (res.error ? ' ' + res.error : ''));
      if (res.folderGone) text.push(t('folderGone'));
      flash(msg, text.join(' '), !res.failed);
    } finally {
      render();
    }
  });

  /** Asks for names and states of these links; what gets no answer can be asked again. */
  async function check(asked) {
    $('pageRetry').hidden = true;
    flash(msg, '');
    for (const l of asked) l.state = 'checking';
    render();
    const { rows, failed } = await checkLinks(asked.map((l) => l.path), baseUrl);
    for (const l of asked) {
      const row = rows.get(l.path);
      l.state = row ? row.state : undefined;
      if (row) Object.assign(l, { name: row.name || '', size: row.size, files: row.files });
    }
    render();
    if (failed.length) {
      flash(msg, t('errCheck'));
      $('pageRetry').hidden = false;
      $('pageRetry').onclick = () => check(links.filter((l) => failed.includes(l.path)));
    }
  }

  async function show(found, error, more) {
    links = found.map((l) => ({ ...l, checked: true }));
    truncated = Boolean(more);
    scanError = error || '';
    render();
    if (scanError) flash(msg, scanError);
    if (!links.length) return;
    switchTo('page');
    await check(links);
  }

  /** In the popup: the page behind it. In a full tab: the list it was opened with, if any. */
  return async function start() {
    const query = new URLSearchParams(location.search);
    ({ baseUrl } = await getSettings());
    if (query.has('tab')) {
      const key = 'found:' + query.get('found');
      const kept = query.has('found') ? (await chrome.storage.session.get(key))[key] : null;
      if (!kept) {
        document.querySelector('.tab[data-tab="page"]').hidden = true;
        return;
      }
      await show(kept.links, kept.error, kept.truncated);
      if (!kept.links.length) switchTo('page');
      return;
    }
    let found = [];
    let error = '';
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      found = await scanTab(tab.id, baseUrl);
    } catch (e) {
      error = t('errPage');
    }
    await show(found, error, found.truncated);
  };
}
