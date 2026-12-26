import {
  t, applyI18n, getSettings, saveSettings, normalizeBase, hostPatterns, apiGet, loadFolders, DEFAULT_BASE,
} from './common.js';

applyI18n();

const $ = (id) => document.getElementById(id);
const keyEl = $('key');
const baseEl = $('base');
const folderEl = $('folder');
const msgEl = $('msg');

/** Red outline and the reason under the field; an empty text clears it. */
function fieldError(input, text) {
  input.classList.toggle('invalid', Boolean(text));
  $(input.id + 'Error').textContent = text || '';
}

function say(text, ok) {
  msgEl.textContent = text || '';
  msgEl.className = 'msg ' + (text ? (ok ? 'ok' : 'bad') : '');
}

let foldersKey = ''; // the API key the folder in the list belongs to

/** Returns false when the chosen folder is not there any more; a kept name stands for a folder not loaded. */
function setFolderOptions(list, selected, selectedName) {
  folderEl.replaceChildren();
  const add = (value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    folderEl.appendChild(o);
  };
  add('0', t('folderTop'));
  let found = selected === '0';
  for (const f of list) {
    add(f.id, '  '.repeat(f.depth) + f.name);
    if (f.id === selected) found = true;
  }
  if (!found && selected && selectedName !== null) add(selected, selectedName || selected);
  folderEl.value = found || selectedName !== null ? selected || '0' : '0';
  return found || selectedName !== null;
}

function currentFolderName() {
  const o = folderEl.selectedOptions[0];
  return o && o.value !== '0' ? o.textContent.trim() : '';
}

// Ask for access to the configured base only. Must run inside the click handler.
async function requestAccess(base) {
  try {
    return await chrome.permissions.request({ origins: hostPatterns(base) });
  } catch (e) {
    return false;
  }
}

// Not async: the permission request after it must still count as part of the click.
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

async function init() {
  const s = await getSettings();
  keyEl.value = s.apiKey;
  baseEl.value = s.baseUrl || DEFAULT_BASE;
  setFolderOptions([], s.folderId, s.folderName);
  foldersKey = s.apiKey;
  $('getKey').href = (s.baseUrl || DEFAULT_BASE) + '/dashboard/settings/api';
}

$('eye').addEventListener('click', () => {
  const show = keyEl.type === 'password';
  keyEl.type = show ? 'text' : 'password';
  $('eye').setAttribute('aria-pressed', String(show));
});

/** Asks FileHost.net whether the key works; the reason goes under the key field. */
async function checkKey(d) {
  try {
    const json = await apiGet(d, '/api/account/info');
    return (json.result && json.result.email) || 'OK';
  } catch (e) {
    fieldError(keyEl, e.message);
    return '';
  }
}

$('save').addEventListener('click', async () => {
  say('');
  const d = draft();
  if (!d) return;
  const granted = await requestAccess(d.baseUrl);
  // A folder of the account of an earlier key is not one of this account.
  const reset = foldersKey && d.apiKey !== foldersKey && folderEl.value !== '0';
  if (reset) setFolderOptions([], '0', '');
  foldersKey = d.apiKey;
  await saveSettings({ ...d, folderId: folderEl.value || '0', folderName: currentFolderName() });
  if (!granted) return say(t('errPermission'));
  if (!d.apiKey || (await checkKey(d))) say(t('okSaved') + (reset ? '. ' + t('folderReset') : ''), true);
});

$('validate').addEventListener('click', async () => {
  say('');
  const d = draft();
  if (!d) return;
  if (!d.apiKey) return fieldError(keyEl, t('errKeyEmpty'));
  if (!(await requestAccess(d.baseUrl))) return say(t('errPermission'));
  const account = await checkKey(d);
  if (account) say(t('okKey', [account]), true);
});

$('load').addEventListener('click', async () => {
  say('');
  const d = draft();
  if (!d) return;
  if (!d.apiKey) return fieldError(keyEl, t('errKeyEmpty'));
  const asked = requestAccess(d.baseUrl);
  try {
    if (!(await asked)) throw new Error(t('errPermission'));
    const list = await loadFolders(d);
    // The list is complete up to 300 folders; then the chosen one may just not be in it.
    const there = setFolderOptions(list, folderEl.value, list.length < 300 ? null : currentFolderName());
    foldersKey = d.apiKey;
    say(there ? t('okFolders', [String(list.length)]) : t('folderGone'), there);
  } catch (e) {
    say(e.message);
  }
});

init();
