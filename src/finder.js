// Finds FileHost.net links on the current page and asks FileHost.net for their name, size and state.
// Reading the page needs activeTab only: it works on the tab the extension was opened on, nowhere else.

import { ApiError, t } from './common.js';

export const MAX_LINKS = 500;
const CHECK_BATCH = 50; // links per request to /api/links/check
const TYPES = { v: 'video', f: 'file', fd: 'folder', 'videos/shared': 'video_folder' };

/**
 * Runs inside the page (chrome.scripting copies the function there, so it uses nothing from outside):
 * texts that may hold links, as [text, label] pairs. Only texts with one of the hosts in them are returned.
 */
export function collectFromPage(hosts) {
  const out = [];
  const holds = (s) => hosts.some((h) => s.includes(h));
  for (const a of document.querySelectorAll('a[href], area[href]')) {
    let href = String(a.href || '');
    // Forums send links through a redirect page: https://forum.example/out?url=https%3A%2F%2Ffilehost.net%2Fv%2F...
    // The name of the host can be read in there, the path cannot, so these are always decoded.
    if (/%2f/i.test(href)) {
      try {
        href = decodeURIComponent(href);
      } catch (e) {
        /* not a full address inside: looked at as it is */
      }
    }
    if (!holds(href)) continue;
    out.push([href, (a.textContent || a.title || '').trim().replace(/\s+/g, ' ').slice(0, 200)]);
  }
  // Addresses written as plain text or in code boxes.
  const text = document.body ? document.body.innerText || '' : '';
  if (holds(text)) out.push([text, '']);
  for (const box of document.querySelectorAll('textarea')) {
    if (holds(box.value)) out.push([box.value, '']);
  }
  return out;
}

/** Hosts whose links are looked for: filehost.net, or the local test server set in the options. */
export function linkHosts(base) {
  const host = new URL(base).host;
  return /(^|\.)filehost\.net$/.test(host) ? ['filehost.net'] : ['filehost.net', host];
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** [text, label] pairs -> links without duplicates: { path, url, type, code, label }. */
export function extractLinks(pairs, base) {
  const hosts = linkHosts(base).map((h) => (h === 'filehost.net' ? '(?:www\\.)?filehost\\.net' : escRe(h)));
  const re = new RegExp(
    '(?:https?://|(?<![\\w./@-]))(' + hosts.join('|') + ')(?:/(?!fd/)[a-z]{2})?/(videos/shared|fd|v|f)/([A-Za-z0-9_-]+)(?:/([A-Za-z0-9_-]{1,12})(?![\\w-]))?',
    'g'
  );
  const found = new Map();
  for (const [text, label] of pairs) {
    for (const m of String(text).matchAll(re)) {
      const [, host, kind, code, sub] = m;
      const type = TYPES[kind];
      if (!validCode(type, code)) continue;
      // Forums shorten what they show of a long address: "https://filehost.net/v/abc...xyz".
      if (/^\s?(?:\.{2,}|…)/.test(m.input.slice(m.index + m[0].length, m.index + m[0].length + 4))) continue;
      const path = `/${kind}/${code}` + (sub && type.endsWith('folder') ? '/' + sub : '');
      const known = found.get(path);
      const name = label && !/^(?:https?:\/\/|www\.|filehost\.net)/i.test(label) ? label : '';
      if (known) {
        if (!known.label) known.label = name;
        continue;
      }
      if (found.size >= MAX_LINKS) return [...found.values()];
      const origin = /filehost\.net$/.test(host) ? 'https://filehost.net' : new URL(base).origin;
      found.set(path, { path, url: origin + path, type, code, label: name });
    }
  }
  return [...found.values()];
}

function validCode(type, code) {
  if (type === 'video') return /^[A-Za-z0-9_-]{4,64}$/.test(code);
  if (type === 'file') return /^[A-Za-z0-9]{6,32}$/.test(code);
  if (type === 'folder') return /^[A-Za-z0-9]{12}$/.test(code);
  return /^[A-Za-z0-9]{4,32}$/.test(code);
}

/** The links on a tab the user opened the extension on. Throws where extensions may not read (browser pages, stores). */
export async function scanTab(tabId, base) {
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: collectFromPage,
    args: [linkHosts(base)],
  });
  return extractLinks(frames.flatMap((f) => f.result || []), base);
}

/** Name, size and state of links: Map path -> { state, name, size, files }. Needs no API key and sends only the links. */
export async function checkLinks(paths, base) {
  const map = new Map();
  for (let i = 0; i < paths.length; i += CHECK_BATCH) {
    let json = null;
    try {
      const res = await fetch(base + '/api/links/check', {
        method: 'POST',
        body: new URLSearchParams({ links: paths.slice(i, i + CHECK_BATCH).join('\n') }),
        credentials: 'omit',
        cache: 'no-store',
      });
      json = res.ok ? await res.json() : null;
    } catch (e) {
      /* no connection */
    }
    if (!json || !Array.isArray(json.result)) throw new ApiError(t('errCheck'), 0);
    for (const row of json.result) map.set(row.link, row);
  }
  return map;
}

/**
 * The page that starts the download, never the file itself. Video and file pages start on their own for
 * Premium accounts and show the wait to everyone else; a folder is one ZIP for Premium accounts and its
 * page for everyone else.
 */
export function downloadPage(link) {
  if (!link.type.endsWith('folder')) return link.url + '#download';
  return link.url + (link.path.split('/').length > (link.type === 'folder' ? 3 : 4) ? '' : '/0') + '/download';
}

export function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = Number(bytes) || 0;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n.toLocaleString(undefined, { maximumFractionDigits: u ? 2 : 0 })} ${units[u]}`;
}
