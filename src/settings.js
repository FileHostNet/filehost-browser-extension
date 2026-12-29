// The settings: a view of the same window, opened with the gear and left by any tab, the arrow or the gear.

import {
  t, getSettings, saveSettings, normalizeBase, hostPatterns, hasAccess, apiGet, loadFolders, DEFAULT_BASE,
} from './common.js';
import { dropdown } from './select.js';

const RESUME = 'settingsOpen'; // left behind when the popup closes for the page that shows the key

/** The popup closes as soon as another page opens: the next one goes on in the settings. */
export const resumeLater = () => chrome.storage.session.set({ [RESUME]: Date.now() });

export async function resumeNow() {
  const kept = (await chrome.storage.session.get(RESUME))[RESUME];
  if (kept) await chrome.storage.session.remove(RESUME);
  return Boolean(kept) && Date.now() - kept < 15 * 60000;
}

export function initSettings({ onKeyWorks }) {
  const $ = (id) => document.getElementById(id);
  const keyEl = $('key');
  const baseEl = $('base');
  const folderEl = $('folder');
  const msgEl = $('setmsg');
  let saved = { apiKey: '', baseUrl: DEFAULT_BASE, folderId: '0', folderName: '' };
  let access = true;
  let foldersOf = ''; // the key whose folders are in the list

  /** Red outline and the reason under the field; an empty text clears it. */
  function fieldError(input, text) {
    input.classList.toggle('invalid', Boolean(text));
    $(input.id + 'Error').textContent = text || '';
    if (text && input === baseEl) $('address').open = true;
  }

  function say(text, ok) {
    msgEl.textContent = text || '';
    msgEl.className = 'msg ' + (text ? (ok ? 'ok' : 'bad') : '');
  }

  const folders = dropdown(folderEl, { onOpen: fillFolders });

  /** Returns false when the chosen folder is not there any more; a kept name stands for a folder not loaded. */
  function setFolderOptions(list, selected, selectedName) {
    const add = (value, label, depth = 0) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      o.dataset.depth = depth;
      folderEl.appendChild(o);
    };
    folderEl.replaceChildren();
    add('0', t('folderTop'));
    let found = selected === '0';
    for (const f of list) {
      add(f.id, f.name, f.depth + 1);
      if (f.id === selected) found = true;
    }
    if (!found && selected && selectedName !== null) add(selected, selectedName || selected);
    folderEl.value = found || selectedName !== null ? selected || '0' : '0';
    folders.refresh();
    return found || selectedName !== null;
  }

  function currentFolderName() {
    const o = folderEl.selectedOptions[0];
    return o && o.value !== '0' ? o.textContent.trim() : '';
  }

  // Must run inside the click, before anything is waited for.
  const requestAccess = (base) =>
    access && base === saved.baseUrl
      ? Promise.resolve(true)
      : Promise.resolve(chrome.permissions.request({ origins: hostPatterns(base) })).catch(() => false);

  function draft() {
    fieldError(keyEl, '');
    fieldError(baseEl, '');
    let baseUrl;
    try {
      baseUrl = normalizeBase(baseEl.value);
    } catch (e) {
      fieldError(baseEl, e.message);
      return null;
    }
    baseEl.value = baseUrl;
    return { apiKey: keyEl.value.trim(), baseUrl };
  }

  /** Nothing to save: the button rests. Without site access saving asks for it again. */
  function update() {
    const same = keyEl.value.trim() === saved.apiKey && folderEl.value === saved.folderId && baseEl.value.trim() === saved.baseUrl;
    $('save').disabled = same && (access || !saved.apiKey);
    folderEl.disabled = !keyEl.value.trim();
    folders.refresh();
    $('addressNow').textContent = baseEl.value.trim().replace(/^https?:\/\//, '');
  }

  /** The folders are fetched when the list is opened for the first time, and again for another key. */
  function fillFolders() {
    const d = draft();
    if (!d) return false;
    if (foldersOf === d.apiKey + d.baseUrl) return true;
    say('');
    const asked = requestAccess(d.baseUrl);
    folders.busy(true);
    (async () => {
      try {
        if (!(await asked)) throw new Error(t('errPermission'));
        const list = await loadFolders(d);
        // The list is complete up to 300 folders; then the chosen one may just not be in it.
        if (!setFolderOptions(list, folderEl.value, list.length < 300 ? null : currentFolderName())) say(t('folderGone'));
        foldersOf = d.apiKey + d.baseUrl;
      } catch (e) {
        if (e.status === 401 || e.status === 403) fieldError(keyEl, e.message);
        else say(e.message);
      } finally {
        folders.busy(false);
        update();
      }
    })();
    return true;
  }

  $('eye').addEventListener('click', () => {
    const show = keyEl.type === 'password';
    keyEl.type = show ? 'text' : 'password';
    $('eye').setAttribute('aria-pressed', String(show));
  });
  for (const input of [keyEl, baseEl]) {
    input.addEventListener('input', () => {
      fieldError(input, '');
      say('');
      update();
    });
  }
  folderEl.addEventListener('change', () => {
    say('');
    update();
  });
  $('getKey2').addEventListener('click', resumeLater);

  $('settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('save').disabled) return;
    say('');
    const d = draft();
    if (!d) return;
    // Asked first (it must be part of the click), saved right away: the question may close the popup.
    const asked = requestAccess(d.baseUrl);
    // A folder of the account of an earlier key is not one of this account.
    const reset = Boolean(saved.apiKey) && d.apiKey !== saved.apiKey && folderEl.value !== '0' && foldersOf !== d.apiKey + d.baseUrl;
    if (reset) setFolderOptions([], '0', '');
    saved = await saveSettings({ ...d, folderId: folderEl.value || '0', folderName: currentFolderName() });
    access = await asked;
    update();
    if (!access) return say(t('errPermission'));
    if (!d.apiKey) return say(t('okSaved'), true);
    $('save').disabled = true;
    try {
      const json = await apiGet(d, '/api/account/info');
      const text = t('okKey', [(json.result && json.result.email) || 'OK']) + (reset ? '. ' + t('folderReset') : '');
      say(text, true);
      onKeyWorks(text);
    } catch (e2) {
      if (e2.status === 401 || e2.status === 403) fieldError(keyEl, e2.message);
      else say(e2.message);
    }
  });

  /** Shows what is saved, each time the settings are opened. */
  return async function show() {
    saved = await getSettings();
    access = await hasAccess(saved.baseUrl);
    keyEl.value = saved.apiKey;
    baseEl.value = saved.baseUrl;
    $('address').open = saved.baseUrl !== DEFAULT_BASE;
    $('getKey2').href = saved.baseUrl + '/dashboard/settings/api';
    fieldError(keyEl, '');
    fieldError(baseEl, '');
    say('');
    foldersOf = '';
    setFolderOptions([], saved.folderId, saved.folderName);
    update();
    if (!saved.apiKey) keyEl.focus();
  };
}
