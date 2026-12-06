import {
  t, applyI18n, getSettings, saveSettings, normalizeBase, hostPatterns, apiGet, loadFolders, DEFAULT_BASE,
} from './common.js';

applyI18n();

const $ = (id) => document.getElementById(id);
const keyEl = $('key');
const baseEl = $('base');
const folderEl = $('folder');
const msgEl = $('msg');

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
  const baseUrl = normalizeBase(baseEl.value);
  baseEl.value = baseUrl;
  return { apiKey: keyEl.value.trim(), baseUrl };
}

async function init() {
  const s = await getSettings();
  keyEl.value = s.apiKey;
  baseEl.value = s.baseUrl || DEFAULT_BASE;
  setFolderOptions([], s.folderId, s.folderName);
}

$('save').addEventListener('click', async () => {
  say('');
  let d;
  try {
    d = await draft();
  } catch (e) {
    say(e.message);
    return;
  }
  const granted = await requestAccess(d.baseUrl);
  await saveSettings({ ...d, folderId: folderEl.value || '0', folderName: currentFolderName() });
  if (!granted) say(t('errPermission'));
  else say(t('okSaved'), true);
});

$('validate').addEventListener('click', async () => {
  say('');
  try {
    const d = await draft();
    if (!(await requestAccess(d.baseUrl))) throw new Error(t('errPermission'));
    const json = await apiGet(d, '/api/account/info');
    say(t('okKey', [(json.result && json.result.email) || 'OK']), true);
  } catch (e) {
    say(e.message);
  }
});

$('load').addEventListener('click', async () => {
  say('');
  try {
    const d = await draft();
    if (!(await requestAccess(d.baseUrl))) throw new Error(t('errPermission'));
    const list = await loadFolders(d);
    setFolderOptions(list, folderEl.value, '');
    say(t('okFolders', [String(list.length)]), true);
  } catch (e) {
    say(e.message);
  }
});

init();
