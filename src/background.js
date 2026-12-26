// Service worker: context menu, remote upload, status polling, badge, notifications.

import {
  ApiError, t, uid, sleep, getSettings, apiGet, hasAccess, hostPatterns, addItem, updateItem, getItems, isFinal, validHttpUrl,
} from './common.js';
import { scanTab } from './finder.js';
import { storeFound } from './page-links.js';

const MENU_ID = 'fh-remote';
const FIND_ID = 'fh-find';
const BADGE_COLOR = '#4a7dff';
const MAX_TRACK_MS = 2 * 60 * 60 * 1000;
const running = new Set();

function createMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: t('menuRemote'),
      contexts: ['link', 'video', 'page'],
    });
    // On the toolbar button and on selected text: two entries in one menu would put the upload into a submenu.
    chrome.contextMenus.create({
      id: FIND_ID,
      title: t('menuFind'),
      contexts: ['action', 'selection'],
    });
  });
}

chrome.runtime.onInstalled.addListener(createMenu);
chrome.runtime.onStartup.addListener(() => {
  createMenu();
  resume();
});

function pickUrl(info) {
  const cands = [info.linkUrl, info.srcUrl, info.pageUrl];
  return cands.find((u) => u && validHttpUrl(u)) || '';
}

/** The links of a page in a tab of their own. The click on the menu gives access to that page (activeTab). */
async function findLinks(tab) {
  let found = [];
  let error = '';
  try {
    found = await scanTab(tab.id, (await getSettings()).baseUrl);
  } catch (e) {
    error = t('errPage');
  }
  await chrome.tabs.create({ url: await storeFound(found, error) });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === FIND_ID) return findLinks(tab);
  if (info.menuItemId !== MENU_ID) return;
  const url = pickUrl(info);
  try {
    await startRemote(url ? [url] : [], true);
  } catch (e) {
    notify(t('notifyFailed'), e.message);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'remote') {
    startRemote(msg.urls || [], false).then(
      (r) => sendResponse({ ok: true, added: r }),
      (e) => sendResponse({ ok: false, error: e.message })
    );
    return true;
  }
  if (msg.type === 'save') {
    saveVideos(msg.videos || []).then(
      (r) => sendResponse({ ok: true, ...r }),
      (e) => sendResponse({ ok: false, error: e.message })
    );
    return true;
  }
  if (msg.type === 'track') {
    trackItem(msg.id);
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message: String(message || '').slice(0, 200),
    });
  } catch (e) {
    /* notifications unavailable */
  }
}

async function ensureAccess(base, canPrompt) {
  if (await hasAccess(base)) return true;
  if (!canPrompt) return false;
  try {
    return await chrome.permissions.request({ origins: hostPatterns(base) });
  } catch (e) {
    return false;
  }
}

async function startRemote(urls, fromMenu) {
  const settings = await getSettings();
  if (!settings.apiKey) {
    chrome.runtime.openOptionsPage();
    throw new Error(t('errNoKey'));
  }
  if (!(await ensureAccess(settings.baseUrl, fromMenu))) {
    if (fromMenu) chrome.runtime.openOptionsPage();
    throw new Error(t('errPermission'));
  }
  const list = [...new Set(urls.map((u) => String(u).trim()).filter(Boolean))];
  if (!list.length) throw new Error(t('errEmpty'));

  let added = 0;
  let lastError = '';
  for (const url of list) {
    const item = { id: uid(), kind: 'remote', source: url, status: 'queued', added: Date.now(), folder: settings.folderId };
    if (!validHttpUrl(url)) {
      await addItem(Object.assign(item, { status: 'failed', error: t('errInvalidUrl') }));
      lastError = t('errInvalidUrl');
      continue;
    }
    try {
      const json = await apiGet(settings, '/api/upload/url', { url, fld_id: settings.folderId });
      const code = json.result && (json.result.filecode || json.result.file_code);
      if (!code) throw new ApiError(json.msg || t('errUploadFailed'), 0);
      item.transfer = String(code);
      await addItem(item);
      added++;
      trackItem(item.id);
    } catch (e) {
      lastError = e.message;
      await addItem(Object.assign(item, { status: 'failed', error: e.message }));
    }
  }
  updateBadge();
  if (added) notify(t('notifyAdded'), added === 1 ? list[0] : String(added));
  else if (lastError) throw new Error(lastError);
  return added;
}

// Copies videos into the account, skipping those already in it. A copy counts as an upload.
async function saveVideos(videos) {
  const settings = await getSettings();
  const own = [];
  try {
    const json = await apiGet(settings, '/api/file/check', { file_code: videos.map((v) => v.code).join(',') });
    for (const row of json.result || []) own.push(String(row.filecode));
  } catch (e) {
    if (e.status !== 404) throw e; // 404: none of them is
  }
  const saved = [];
  let failed = 0;
  let error = '';
  for (const v of videos) {
    if (own.includes(v.code)) continue;
    try {
      const json = await apiGet(settings, '/api/file/clone', { file_code: v.code, fld_id: settings.folderId });
      const id = uid();
      await addItem({
        id, kind: 'copy', source: v.url, title: v.title || '', code: String(json.result.filecode),
        status: v.ready ? 'ready' : 'processing', progress: 1, added: Date.now(), folder: settings.folderId,
      });
      saved.push(v.code);
      if (!v.ready) trackItem(id);
    } catch (e) {
      failed++;
      error = e.message;
      // The key or its limit is refused: the others would be too.
      if (e.status === 401 || e.status === 429) {
        failed = videos.filter((x) => !own.includes(x.code)).length - saved.length;
        break;
      }
    }
  }
  return { saved, own, failed, error };
}

const SOURCE_FAIL = /fail|error|cancel|abort|invalid|reject/i;

async function step(item, settings) {
  if (item.transfer && !item.code) {
    const json = await apiGet(settings, '/api/urlupload/status', { file_code: item.transfer });
    const row = Array.isArray(json.result) ? json.result[0] : json.result;
    if (!row) return;
    const st = String(row.status || '');
    if (row.final_file_code) {
      await updateItem(item.id, { code: String(row.final_file_code), status: 'processing', progress: 1 });
    } else if (SOURCE_FAIL.test(st)) {
      await updateItem(item.id, { status: 'failed', error: row.error || row.message || st });
    } else {
      const totalBytes = Number(row.bytes_total) || 0;
      const got = Number(row.bytes_downloaded) || 0;
      await updateItem(item.id, {
        status: 'transferring',
        progress: totalBytes ? Math.min(1, got / totalBytes) : 0,
      });
    }
    return;
  }
  if (item.code) {
    const json = await apiGet(settings, '/api/file/check', { file_code: item.code });
    const row = Array.isArray(json.result) ? json.result[0] : json.result;
    const st = row ? String(row.status || '') : '';
    if (/^active$/i.test(st)) {
      let title = item.title || '';
      try {
        const info = await apiGet(settings, '/api/file/info', { file_code: item.code });
        const r = Array.isArray(info.result) ? info.result[0] : null;
        if (r && r.title) title = r.title;
      } catch (e) {
        /* title is optional */
      }
      await updateItem(item.id, { status: 'ready', title, progress: 1 });
      notify(t('notifyReady'), title || item.source || item.code);
    } else if (/^error$/i.test(st)) {
      await updateItem(item.id, { status: 'failed', error: st });
      notify(t('notifyFailed'), item.source || item.code);
    } else {
      await updateItem(item.id, { status: 'processing' });
    }
  }
}

async function trackItem(id) {
  if (running.has(id)) return;
  running.add(id);
  updateBadge();
  const started = Date.now();
  let delay = 3000;
  try {
    while (Date.now() - started < MAX_TRACK_MS) {
      const item = (await getItems()).find((i) => i.id === id);
      if (!item || isFinal(item.status)) return;
      const settings = await getSettings();
      try {
        await step(item, settings);
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          await updateItem(id, { status: 'failed', error: e.message });
          return;
        }
        /* transient, try again */
      }
      await updateBadge();
      await sleep(delay);
      delay = Math.min(15000, Math.round(delay * 1.25));
    }
    await updateItem(id, { status: 'failed', error: t('errTimeout') });
  } finally {
    running.delete(id);
    updateBadge();
  }
}

async function updateBadge() {
  try {
    const active = (await getItems()).filter((i) => !isFinal(i.status) && (i.transfer || i.code || i.status === 'uploading'));
    let text = '';
    if (active.length === 1 && active[0].status === 'transferring' && active[0].progress > 0) {
      text = Math.round(active[0].progress * 100) + '%';
    } else if (active.length) {
      text = String(active.length);
    }
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
    await chrome.action.setBadgeText({ text });
  } catch (e) {
    /* badge unavailable */
  }
}

// Continue anything that was in flight when the worker stopped.
async function resume() {
  const items = await getItems();
  for (const i of items) {
    if (!isFinal(i.status) && (i.transfer || i.code)) trackItem(i.id);
  }
  updateBadge();
}

resume();
