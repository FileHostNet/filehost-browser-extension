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
  if (!found && selected) add(selected, selectedName || selected);
  folderEl.value = selected || '0';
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

async function draft() {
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
  const d = await draft();
  if (!d) return;
  const granted = await requestAccess(d.baseUrl);
  await saveSettings({ ...d, folderId: folderEl.value || '0', folderName: currentFolderName() });
  if (!granted) return say(t('errPermission'));
  if (!d.apiKey || (await checkKey(d))) say(t('okSaved'), true);
});

$('validate').addEventListener('click', async () => {
  say('');
  const d = await draft();
  if (!d) return;
  if (!d.apiKey) return fieldError(keyEl, t('errKeyEmpty'));
  if (!(await requestAccess(d.baseUrl))) return say(t('errPermission'));
  const account = await checkKey(d);
  if (account) say(t('okKey', [account]), true);
});

$('load').addEventListener('click', async () => {
  say('');
  const d = await draft();
  if (!d) return;
  if (!d.apiKey) return fieldError(keyEl, t('errKeyEmpty'));
  try {
    if (!(await requestAccess(d.baseUrl))) throw new Error(t('errPermission'));
    const list = await loadFolders(d);
    setFolderOptions(list, folderEl.value, '');
    say(t('okFolders', [String(list.length)]), true);
  } catch (e) {
    say(e.message);
  }
});

init();
