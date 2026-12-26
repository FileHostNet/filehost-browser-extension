// Shared helpers: settings, API calls, recent uploads store.

export const DEFAULT_BASE = 'https://filehost.net';
export const MAX_RECENT = 100;

export const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;

export class ApiError extends Error {
  constructor(message, status, retryAfter) {
    super(message);
    this.status = status || 0;
    this.retryAfter = retryAfter || 0; // seconds, of a 429
  }
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Translate static markup: data-i18n (text), data-i18n-title, data-i18n-ph (placeholder), data-i18n-aria (name for screen readers).
export function applyI18n(root = document) {
  const dir = chrome.i18n.getMessage('@@bidi_dir');
  if (dir) document.documentElement.dir = dir;
  if (chrome.i18n.getUILanguage) document.documentElement.lang = chrome.i18n.getUILanguage();
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
    if (el.matches('button') && !el.textContent.trim()) el.setAttribute('aria-label', el.title);
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  for (const el of root.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
}

// An icon of src/icons.svg.
export function icon(name, cls = 'ico') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', 'icons.svg#' + name);
  svg.append(use);
  return svg;
}

/** A button that did its copy shows a green check for a moment, as on the site. */
export function flashDone(btn) {
  const use = btn.querySelector('use');
  if (!use || btn.classList.contains('done')) return;
  const before = use.getAttribute('href');
  use.setAttribute('href', 'icons.svg#check');
  btn.classList.add('done');
  setTimeout(() => {
    use.setAttribute('href', before);
    btn.classList.remove('done');
  }, 1500);
}

// Only the FileHost domain and local test hosts are allowed as base.
export function normalizeBase(input) {
  let u;
  try {
    u = new URL(String(input || '').trim() || DEFAULT_BASE);
  } catch (e) {
    throw new Error(t('errBase'));
  }
  const host = u.hostname;
  const local = host === '127.0.0.1' || host === 'localhost';
  const brand = host === 'filehost.net' || host.endsWith('.filehost.net');
  if (local && u.protocol === 'http:') return u.origin;
  if (brand && u.protocol === 'https:') return u.origin;
  throw new Error(t('errBase'));
}

// Host match patterns to request at runtime for a base URL.
export function hostPatterns(base) {
  const u = new URL(base);
  if (u.hostname === 'filehost.net' || u.hostname.endsWith('.filehost.net')) {
    return ['https://filehost.net/*', 'https://*.filehost.net/*'];
  }
  return [`http://${u.hostname}/*`];
}

export async function hasAccess(base) {
  try {
    return await chrome.permissions.contains({ origins: hostPatterns(base) });
  } catch (e) {
    return false;
  }
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return Object.assign({ apiKey: '', baseUrl: DEFAULT_BASE, folderId: '0', folderName: '' }, settings || {});
}

export async function saveSettings(patch) {
  const s = Object.assign(await getSettings(), patch);
  await chrome.storage.local.set({ settings: s });
  return s;
}

// GET an API endpoint. The key goes in the Authorization header, never in the URL.
export async function apiGet(settings, path, params = {}) {
  if (!settings.apiKey) throw new ApiError(t('errNoKey'), 401);
  const u = new URL(path, settings.baseUrl);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await fetch(u.toString(), {
      headers: { Authorization: 'Bearer ' + settings.apiKey, Accept: 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (e) {
    throw new ApiError(t('errNetwork'), 0);
  }
  const json = await res.json().catch(() => null);
  const code = json && json.status !== undefined ? Number(json.status) : res.status;
  if (!res.ok || !json || code >= 400) {
    throw new ApiError((json && (json.msg || json.message)) || 'HTTP ' + res.status, res.ok ? code : res.status, Number(res.headers.get('Retry-After')) || 0);
  }
  return json;
}

/** The settings and the site access, read beforehand: a click may only ask for access before its first await. */
export function accountState(onChange = () => {}) {
  const state = { settings: null, access: false };
  const load = async () => {
    const settings = await getSettings();
    state.access = await hasAccess(settings.baseUrl);
    state.settings = settings;
    onChange(state);
  };
  state.ready = load();
  chrome.storage.onChanged.addListener((changes, area) => area === 'local' && changes.settings && load());
  chrome.permissions.onAdded.addListener(load);
  chrome.permissions.onRemoved.addListener(load);
  /** For a click that uses the account: resolves '' or the key of the message saying why it cannot. */
  state.allow = () => {
    const { settings } = state;
    if (!settings) return state.ready.then(() => state.allow());
    if (!settings.apiKey) return Promise.resolve('errNoKey');
    if (state.access) return Promise.resolve('');
    return chrome.permissions.request({ origins: hostPatterns(settings.baseUrl) }).then(
      (ok) => (ok ? '' : 'errPermission'),
      () => 'errPermission'
    );
  };
  return state;
}

/**
 * The default folder may have been deleted, or belong to the account of an earlier key. Uploads from
 * links and copies would land in the top level without a word; an upload token is refused for such a folder.
 */
export async function checkFolder(settings) {
  if (settings.folderId === '0') return { settings, gone: false };
  try {
    await apiGet(settings, '/api/upload/token', { fld_id: settings.folderId });
  } catch (e) {
    if (e.status === 404 && /folder not found/i.test(e.message)) {
      return { settings: await saveSettings({ folderId: '0', folderName: '' }), gone: true };
    }
  }
  return { settings, gone: false };
}

// Folder tree (flattened with depth), up to 4 levels.
export async function loadFolders(settings, maxDepth = 3, limit = 300) {
  const out = [];
  async function walk(parent, depth) {
    if (depth > maxDepth || out.length >= limit) return;
    const json = await apiGet(settings, '/api/folder/list', { fld_id: parent, only_folders: 1 });
    const folders = (json.result && json.result.folders) || [];
    for (const f of folders) {
      if (out.length >= limit) return;
      out.push({ id: String(f.fld_id), name: f.name, depth });
      await walk(f.fld_id, depth + 1);
    }
  }
  await walk('0', 0);
  return out;
}

// ---- Recent uploads ----

const withLock = (fn) => (navigator.locks ? navigator.locks.request('fh-recent', fn) : fn());

export async function getItems() {
  const { recent } = await chrome.storage.local.get('recent');
  return Array.isArray(recent) ? recent : [];
}

export function mutateItems(fn) {
  return withLock(async () => {
    const cur = await getItems();
    const next = (await fn(cur)) || cur;
    await chrome.storage.local.set({ recent: next.slice(0, MAX_RECENT) });
    return next;
  });
}

export const addItem = (item) => mutateItems((l) => [item, ...l]);
export const updateItem = (id, patch) => mutateItems((l) => l.map((i) => (i.id === id ? Object.assign({}, i, patch) : i)));
export const removeItem = (id) => mutateItems((l) => l.filter((i) => i.id !== id));
export const isFinal = (st) => st === 'ready' || st === 'failed';
// Held by the page that uploads a file, for as long as it does.
export const uploadLock = (id) => 'fh-up-' + id;

// Only watch pages, file pages and embeds, never file or download addresses.
export function watchUrl(base, code) {
  return `${base}/v/${code}`;
}
export function embedUrl(base, code) {
  return `${base}/e/${code}`;
}
export function embedCode(base, code) {
  return `<iframe src="${embedUrl(base, code)}" width=640 height=360 frameborder=0 allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>`;
}

/** The page of a finished upload: the watch page of a video, the page of anything else. */
export const itemUrl = (base, item) => (item.code ? watchUrl(base, item.code) : item.page || '');

export function validHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}
