// The "This page" tab: FileHost.net links found on the page the extension was opened on.

import { t, icon, getSettings, hasAccess, hostPatterns, uid } from './common.js';
import { scanTab, checkLinks, downloadPage, formatSize } from './finder.js';

const MAX_TABS = 20; // tabs opened by one click
const TYPE_KEY = { video: 'typeVideo', file: 'typeFile', folder: 'typeFolder', video_folder: 'typeVideoFolder' };
const TYPE_ICON = { video: 'video', file: 'file', folder: 'folder', video_folder: 'video-folder' };
const STATE = {
  active: ['ready', 'stAvailable'],
  processing: ['active', 'stProcessing'],
  missing: ['failed', 'stMissing'],
  saved: ['ready', 'stSaved'],
};

let links = []; // { path, url, type, code, label, checked, state, name, size, files }

/** Keeps a list for a full tab (the browser forgets it when it closes) and returns that tab's address. */
export async function storeFound(found, error) {
  const id = uid();
  await chrome.storage.session.set({ ['found:' + id]: { links: found, error: error || '' } });
  return chrome.runtime.getURL(`src/popup.html?tab=1&found=${id}`);
}

export const foundLinks = () => links;

export function initPageLinks({ el, flash, copy, switchTo }) {
  const $ = (id) => document.getElementById(id);
  const msg = $('pagemsg');
  const usable = () => links.filter((l) => l.state !== 'missing');
  const chosen = () => usable().filter((l) => l.checked);

  function render() {
    const box = $('found');
    box.replaceChildren();
    $('foundCount').textContent = links.length ? String(links.length) : '';
    $('foundbar').hidden = $('foundactions').hidden = !links.length;
    if (!links.length) box.append(el('div', { class: 'empty' }, icon('download'), t('emptyPage')));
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
            el('span', { class: 'name line' }, l.name || l.label || l.url.replace('https://', '')),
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
    $('pgSave').disabled = !picked.some((l) => l.type === 'video');
  }

  $('foundAll').addEventListener('change', () => {
    for (const l of links) l.checked = $('foundAll').checked;
    render();
  });

  async function openTabs(urls) {
    flash(msg, '');
    if (urls.length > MAX_TABS) return flash(msg, t('errTooMany', [String(MAX_TABS)]));
    // One page comes to the front; several open behind this one.
    for (const url of urls) await chrome.tabs.create({ url, active: urls.length === 1 });
  }

  $('pgOpen').addEventListener('click', () => openTabs(chosen().map((l) => l.url)));
  $('pgDownload').addEventListener('click', () => openTabs(chosen().map(downloadPage)));
  $('pgCopy').addEventListener('click', () => copy(chosen().map((l) => l.url).join('\n'), $('pgCopy'), msg));

  $('pgSave').addEventListener('click', async () => {
    flash(msg, '');
    const settings = await getSettings();
    if (!settings.apiKey) return flash(msg, t('errNoKey'));
    if (!(await hasAccess(settings.baseUrl))) {
      const ok = await chrome.permissions.request({ origins: hostPatterns(settings.baseUrl) }).catch(() => false);
      if (!ok) return flash(msg, t('errPermission'));
    }
    const videos = chosen().filter((l) => l.type === 'video' && l.state !== 'saved');
    if (!videos.length) return flash(msg, t('errEmpty'));
    $('pgSave').disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'save',
        videos: videos.map((l) => ({ code: l.code, url: l.url, title: l.name || l.label, ready: l.state === 'active' })),
      });
      if (!res || !res.ok) return flash(msg, (res && res.error) || t('errSave'));
      for (const l of videos) if (res.saved.includes(l.code) || res.own.includes(l.code)) l.state = 'saved';
      const text = [];
      if (res.saved.length) text.push(t('okSavedCount', [String(res.saved.length)]));
      if (res.own.length) text.push(t('okOwnCount', [String(res.own.length)]));
      if (res.failed) text.push(t('errSaveCount', [String(res.failed)]) + (res.error ? ' ' + res.error : ''));
      flash(msg, text.join(' '), !res.failed);
    } finally {
      render();
    }
  });

  async function show(found, base) {
    links = found.map((l) => ({ ...l, checked: true }));
    render();
    if (!links.length) return;
    switchTo('page');
    try {
      const info = await checkLinks(links.map((l) => l.path), base);
      for (const l of links) {
        const row = info.get(l.path);
        if (row) Object.assign(l, { state: row.state, name: row.name || '', size: row.size, files: row.files });
      }
      render();
    } catch (e) {
      flash(msg, e.message);
    }
  }

  /** In the popup: the page behind it. In a full tab: the list it was opened with, if any. */
  return async function start() {
    const query = new URLSearchParams(location.search);
    const { baseUrl } = await getSettings();
    if (query.has('tab')) {
      const key = 'found:' + query.get('found');
      const kept = query.has('found') ? (await chrome.storage.session.get(key))[key] : null;
      if (!kept) {
        document.querySelector('.tab[data-tab="page"]').hidden = true;
        return;
      }
      await show(kept.links, baseUrl);
      if (!kept.links.length) {
        switchTo('page');
        flash(msg, kept.error);
      }
      return;
    }
    let found = [];
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      found = await scanTab(tab.id, baseUrl);
    } catch (e) {
      flash(msg, t('errPage'));
    }
    await show(found, baseUrl);
  };
}
