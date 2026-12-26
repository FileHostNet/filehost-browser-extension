// Service worker: context menu, remote upload, status polling, badge, notifications.

import {
  ApiError, t, uid, getSettings, apiGet, hasAccess, hostPatterns, addItem, removeItem, mutateItems, getItems, isFinal, validHttpUrl,
  checkFolder, DEFAULT_BASE,
} from './common.js';
import { scanTab } from './finder.js';
import { storeFound } from './page-links.js';

const MENU_ID = 'fh-remote';
const FIND_ID = 'fh-find';
const BADGE_COLOR = '#4a7dff';
const ALARM = 'fh-poll';
const FIRST_MS = 5000; // between rounds, growing by half each time
const MAX_MS = 60000;
const RARE_MS = 10 * 60000;
const RARE_AFTER_MS = 2 * 60 * 60000;
const GIVE_UP_MS = 3 * 24 * 60 * 60000;
const BATCH = 50; // codes per request

// Read beforehand: the menu click may only ask for access before its first await.
let knownBase = DEFAULT_BASE;
const readBase = async () => (knownBase = (await getSettings()).baseUrl);
readBase();
chrome.storage.onChanged.addListener((changes, area) => area === 'local' && changes.settings && readBase());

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
  // Asked at once, while the click still counts. Access already given: no question.
  const asked = chrome.permissions.request({ origins: hostPatterns(knownBase) }).catch(() => false);
  const url = pickUrl(info);
  try {
    await asked;
    await startRemote(url ? [url] : [], true);
  } catch (e) {
    notify(t('notifyFailed'), e.message);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'remote') {
    startRemote(msg.urls || [], false).then(
      (r) => sendResponse({ ok: true, ...r }),
      (e) => sendResponse({ ok: false, error: e.message })
    );
    return true;
  }
  if (msg.type === 'retry') {
    retry(msg.id).then(
      (r) => sendResponse({ ok: true, ...r }),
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
    kick();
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

async function startRemote(urls, fromMenu) {
  let settings = await getSettings();
  if (!settings.apiKey) {
    chrome.runtime.openOptionsPage();
    throw new Error(t('errNoKey'));
  }
  if (!(await hasAccess(settings.baseUrl))) {
    if (fromMenu) chrome.runtime.openOptionsPage();
    throw new Error(t('errPermission'));
  }
  const list = [...new Set(urls.map((u) => String(u).trim()).filter(Boolean))];
  if (!list.length) throw new Error(t('errEmpty'));
  const folder = await checkFolder(settings);
  settings = folder.settings;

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
    } catch (e) {
      lastError = e.message;
      await addItem(Object.assign(item, { status: 'failed', error: e.message }));
    }
  }
  if (added) await kick();
  updateBadge();
  if (added) notify(t('notifyAdded'), added === 1 ? list[0] : String(added));
  else if (lastError) throw new Error(lastError);
  if (added && folder.gone && fromMenu) notify(t('folderTop'), t('folderGone'));
  return { added, folderGone: folder.gone };
}

/** A failed remote upload once more. Its transfer is deleted first, or the site answers with the failed one again. */
async function retry(id) {
  const settings = await getSettings();
  const item = (await getItems()).find((i) => i.id === id);
  if (!item || item.kind !== 'remote') return {};
  if (!settings.apiKey) throw new Error(t('errNoKey'));
  if (!(await hasAccess(settings.baseUrl))) throw new Error(t('errPermission'));
  if (item.transfer) {
    await apiGet(settings, '/api/urlupload/actions', { delete_code: item.transfer }).catch(() => {});
  }
  await removeItem(id);
  return startRemote([item.source], false);
}

/** Which of these codes are videos or files of the account. */
async function ownCodes(settings, codes) {
  const rows = new Map();
  for (let i = 0; i < codes.length; i += BATCH) {
    try {
      const json = await apiGet(settings, '/api/file/check', { file_code: codes.slice(i, i + BATCH).join(',') });
      for (const row of json.result || []) rows.set(String(row.filecode), String(row.status || ''));
    } catch (e) {
      if (e.status !== 404) throw e; // 404: none of them is
    }
  }
  return rows;
}

// Copies videos into the account, skipping those already in it: own ones and ones copied before. A copy counts as an upload.
async function saveVideos(videos) {
  const folder = await checkFolder(await getSettings());
  const { settings } = folder;
  const { copied = {} } = await chrome.storage.local.get('copied'); // source code -> code of the copy
  const have = await ownCodes(settings, [...new Set(videos.flatMap((v) => [v.code, copied[v.code]]).filter(Boolean))]);
  const own = videos.filter((v) => have.has(v.code)).map((v) => v.code);
  const before = videos.filter((v) => !have.has(v.code) && have.has(copied[v.code])).map((v) => v.code);
  const rest = videos.filter((v) => !own.includes(v.code) && !before.includes(v.code));
  const saved = [];
  let failed = 0;
  let error = '';
  let tracked = false;
  for (const v of rest) {
    try {
      const json = await apiGet(settings, '/api/file/clone', { file_code: v.code, fld_id: settings.folderId });
      const code = String(json.result.filecode);
      await addItem({
        id: uid(), kind: 'copy', source: v.url, title: v.title || '', code,
        status: v.ready ? 'ready' : 'processing', progress: 1, added: Date.now(), folder: settings.folderId,
      });
      copied[v.code] = code;
      await chrome.storage.local.set({ copied: Object.fromEntries(Object.entries(copied).slice(-2000)) });
      saved.push(v.code);
      tracked = tracked || !v.ready;
    } catch (e) {
      failed++;
      error = e.message;
      // The key or its limit is refused: the others would be too.
      if (e.status === 401 || e.status === 429) {
        failed = rest.length - saved.length;
        break;
      }
    }
  }
  if (tracked) await kick();
  return { saved, own, before, failed, error, folderGone: folder.gone };
}

// ---- Following transfers and encodes ----
// One poller for every upload: one status of up to 50 transfers and one check of up to 50 codes per round, so an
// hour costs about 120 of the account's 250 API calls, however many uploads are running.

const tracked = (i) => !isFinal(i.status) && Boolean(i.transfer || i.code);

/** The rows of these transfers by their code; the unknown ones are left out. */
async function transferRows(settings, codes) {
  const rows = new Map();
  for (let i = 0; i < codes.length; i += BATCH) {
    try {
      const json = await apiGet(settings, '/api/urlupload/status', { file_code: codes.slice(i, i + BATCH).join(',') });
      for (const row of json.result || []) rows.set(String(row.file_code), row);
    } catch (e) {
      if (e.status !== 404) throw e; // 404: none of them exists
    }
  }
  return rows;
}

/** One round: what changed of these items. */
async function poll(items, settings) {
  const changes = new Map(); // item id -> patch
  const change = (i, patch) => changes.set(i.id, Object.assign(changes.get(i.id) || {}, patch));
  const fail = (i, error) => change(i, { status: 'failed', error });
  const open = items.filter((i) => {
    if (Date.now() - i.added < GIVE_UP_MS) return true;
    fail(i, t('errTimeout'));
    return false;
  });

  const transfers = open.filter((i) => i.transfer && !i.code);
  const codes = new Map(open.filter((i) => i.code).map((i) => [i.id, i.code]));
  if (transfers.length) {
    const rows = await transferRows(settings, [...new Set(transfers.map((i) => i.transfer))]);
    for (const i of transfers) {
      const row = rows.get(i.transfer);
      const st = row ? String(row.status || '') : '';
      if (!row) fail(i, t('stMissing'));
      else if (st === 'error') fail(i, row.error || t('errUploadFailed'));
      else if (row.final_file_code) {
        codes.set(i.id, String(row.final_file_code));
        change(i, { code: String(row.final_file_code), status: 'processing', progress: 1 });
      } else if (st === 'finished') {
        // Not a video (a file, or a folder of files): done, with its page.
        const page = String(row.final_page_url || '');
        change(i, { status: 'ready', progress: 1, page: validHttpUrl(page) ? page : '' });
      } else {
        const bytes = Number(row.bytes_total) || 0;
        change(i, {
          status: st === 'pending' ? 'queued' : 'transferring',
          progress: bytes ? Math.min(1, (Number(row.bytes_downloaded) || 0) / bytes) : 0,
        });
      }
    }
  }

  if (codes.size) {
    const states = await ownCodes(settings, [...new Set(codes.values())]);
    for (const i of open) {
      const code = codes.get(i.id);
      if (!code) continue;
      const st = states.get(code);
      if (st === undefined) fail(i, t('stMissing'));
      else if (/^active$/i.test(st)) change(i, { status: 'ready', progress: 1 });
      else if (/^error$/i.test(st)) fail(i, t('errProcessing'));
      else change(i, { status: 'processing' });
    }
    const untitled = open.filter((i) => !i.title && changes.get(i.id)?.status === 'ready' && codes.has(i.id));
    if (untitled.length) {
      try {
        const info = await apiGet(settings, '/api/file/info', { file_code: untitled.slice(0, BATCH).map((i) => codes.get(i.id)).join(',') });
        for (const r of info.result || []) {
          for (const i of untitled) if (codes.get(i.id) === r.filecode && r.title) change(i, { title: r.title });
        }
      } catch (e) {
        /* titles are optional */
      }
    }
  }
  return changes;
}

async function apply(changes) {
  const done = [];
  await mutateItems((l) =>
    l.map((i) => {
      const patch = changes.get(i.id);
      if (!patch || isFinal(i.status)) return i;
      const next = Object.assign({}, i, patch);
      if (isFinal(next.status)) done.push(next);
      return next;
    })
  );
  for (const i of done) {
    notify(t(i.status === 'ready' ? 'notifyReady' : 'notifyFailed'), i.title || i.source || i.code);
  }
}

let timer = 0;
let busy = false;
let kicked = false;

// Kept in storage: the browser stops the worker between rounds, and the alarm starts it again.
const readPoll = async () => (await chrome.storage.local.get('poll')).poll || { delay: FIRST_MS, next: 0, hold: 0 };
const writePoll = (state) => chrome.storage.local.set({ poll: state });

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
  chrome.alarms.create(ALARM, { delayInMinutes: Math.max(0.5, ms / 60000) });
}

/** Something new to follow: look soon again, but not before a 429 allows it. */
async function kick() {
  kicked = true;
  const state = await readPoll();
  const next = Math.max(Date.now() + 2000, state.hold || 0);
  await writePoll({ delay: FIRST_MS, next, hold: state.hold || 0 });
  if (!busy) schedule(next - Date.now());
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const state = await readPoll();
    const early = state.next - Date.now();
    if (early > 300) return schedule(early);
    const items = (await getItems()).filter(tracked);
    if (!items.length) return void chrome.alarms.clear(ALARM);
    kicked = false;
    let hold = 0;
    try {
      await apply(await poll(items, await getSettings()));
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        await apply(new Map(items.map((i) => [i.id, { status: 'failed', error: e.message }])));
      } else if (e.status === 429) {
        hold = (e.retryAfter || 300) * 1000;
      }
      /* otherwise transient: the next round asks again */
    }
    const rest = (await getItems()).filter(tracked);
    if (!rest.length) return void chrome.alarms.clear(ALARM);
    // Only videos that have waited long for their encode are left: rarely.
    const rare = rest.every((i) => i.status === 'processing' && Date.now() - i.added > RARE_AFTER_MS);
    const delay = kicked ? FIRST_MS : rare ? RARE_MS : Math.min(MAX_MS, Math.round(state.delay * 1.5));
    const ms = Math.max(delay, hold);
    await writePoll({ delay, next: Date.now() + ms, hold: hold ? Date.now() + hold : 0 });
    schedule(ms);
  } finally {
    busy = false;
    updateBadge();
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) tick();
});

async function updateBadge() {
  try {
    const active = (await getItems()).filter((i) => !isFinal(i.status) && (i.transfer || i.code || i.kind === 'file'));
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
  if ((await getItems()).some(tracked)) {
    const state = await readPoll();
    schedule(Math.max(0, state.next - Date.now()));
  }
  updateBadge();
}

resume();
