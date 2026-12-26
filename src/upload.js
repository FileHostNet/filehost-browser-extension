// Local file upload with browser upload tokens, chunked protocol.
// Runs in an extension page (popup or tab), needs XMLHttpRequest for progress.

import { t, sleep } from './common.js';

const PARALLEL = 3;
const PARALLEL_MAX = 8;
const RETRIES = 8;

function post(url, headers, body, { onProgress, signal, json } = {}) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader('Accept', 'application/json');
    if (json) xhr.setRequestHeader('Content-Type', 'application/json');
    if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded);
    const onAbort = () => xhr.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const done = (status) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (e) {
        /* not json */
      }
      resolve({ status, json: data || {} });
    };
    xhr.onload = () => done(xhr.status);
    xhr.onerror = () => done(0);
    xhr.onabort = () => done(-1);
    xhr.send(json ? JSON.stringify(body) : body);
  });
}

const retryable = (s) => s === 0 || s === 408 || s === 429 || (s >= 500 && s !== 507);

async function withRetry(fn, signal) {
  let res;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (signal && signal.aborted) throw new Error('aborted');
    res = await fn();
    if (res.status === -1) throw new Error('aborted');
    if (!retryable(res.status)) return res;
    await sleep(Math.min(30000, 1000 * 2 ** attempt));
  }
  return res;
}

const msgOf = (res) => (res && res.json && (res.json.msg || res.json.message)) || t('errUploadFailed');

/**
 * Upload one file. opts: base, key, folderId, title, onProgress(loaded,total), signal.
 * Resolves {code}. Throws Error with a readable message.
 */
export async function uploadFile(file, opts) {
  const { base, key, folderId, onProgress, signal } = opts;
  const total = file.size;

  // 1. Browser upload token.
  const tokBody = { key, files: '1' }; // every kind of file, not only videos
  if (folderId && folderId !== '0') tokBody.fld_id = folderId;
  const tokRes = await withRetry(
    () => post(new URL('/api/upload/token', base).toString(), { Authorization: 'Bearer ' + key }, tokBody, { json: true, signal }),
    signal
  );
  const tok = tokRes.json && tokRes.json.result;
  if (tokRes.status !== 200 || !tok || !tok.token || !tok.upload_url) {
    throw new Error(tokRes.status === 200 ? t('errToken') : msgOf(tokRes));
  }
  if (tok.max_bytes && total > Number(tok.max_bytes)) throw new Error(t('errTooBig'));

  const uploadUrl = new URL(tok.upload_url, base).toString().replace(/\/+$/, '');
  const auth = { 'X-FileHost-Upload-Token': tok.token };

  // 2. Start (or resume) the session.
  const startRes = await withRetry(
    () =>
      post(
        uploadUrl,
        auth,
        { name: file.name || 'video.mp4', size: total, modified: file.lastModified || 0, title: opts.title || '' },
        { json: true, signal }
      ),
    signal
  );
  const up = startRes.json;
  if ((startRes.status !== 200 && startRes.status !== 201) || up.status !== 'ok' || !up.upload_id) throw new Error(msgOf(startRes));

  const chunkBytes = Number(up.chunk_bytes) || 8 * 1024 * 1024;
  let pending = (up.missing || []).slice();
  const sizeOf = (i) => Math.min(total, (i + 1) * chunkBytes) - i * chunkBytes;
  const count = Number(up.chunk_count) || Math.ceil(total / chunkBytes);
  let done = 0;
  {
    const missing = new Set(pending);
    for (let i = 0; i < count; i++) if (!missing.has(i)) done += sizeOf(i);
  }
  const inflight = new Map();
  const report = () => {
    if (!onProgress) return;
    let sent = done;
    for (const v of inflight.values()) sent += v;
    onProgress(Math.min(sent, total), total);
  };
  report();

  // One URL for every chunk of the upload (index in X-Chunk-Index): one CORS preflight per upload.
  const direct = Boolean(up.chunk_url && up.chunk_token);
  const chunkUrl = direct ? up.chunk_url + 'chunk' : `${uploadUrl}/${up.upload_id}/chunk`;
  const started = Date.now();
  const firstDone = done;
  let underway = false;
  let wake = () => {};

  const sendChunk = async (index) => {
    const from = index * chunkBytes;
    const blob = file.slice(from, Math.min(total, from + chunkBytes));
    const headers = { ...(direct ? { 'X-Upload-Token': up.chunk_token } : auth), 'Content-Type': 'application/octet-stream', 'X-Chunk-Index': String(index) };
    const res = await withRetry(() => {
      inflight.set(index, 0);
      return post(chunkUrl, headers, blob, {
        signal,
        onProgress: (loaded) => {
          inflight.set(index, loaded);
          underway = true;
          report();
          wake();
        },
      }).finally(() => inflight.delete(index));
    }, signal);
    if (res.status !== 200) throw new Error(msgOf(res));
    done += blob.size;
    underway = true;
    report();
  };

  // Chunks in flight: the first alone until it is under way (its preflight answered), then 3, more
  // on a fast line (about 3 s of sending queued, at most 8) so the pause after each chunk never
  // leaves the line idle.
  const target = () => {
    if (!underway) return 1;
    let sent = done - firstDone;
    for (const v of inflight.values()) sent += v;
    const rate = Math.max(0, sent) / Math.max(0.5, (Date.now() - started) / 1000);
    return Math.max(PARALLEL, Math.min(PARALLEL_MAX, Math.ceil((rate * 3) / chunkBytes) + 2));
  };

  const runPool = () =>
    new Promise((resolve, reject) => {
      let active = 0;
      let failed = false;
      const fill = () => {
        if (failed) return;
        while (active < target() && pending.length) {
          active++;
          sendChunk(pending.shift()).then(
            () => {
              active--;
              fill();
            },
            (e) => {
              failed = true;
              wake = () => {};
              reject(e);
            }
          );
        }
        if (!active && !pending.length) {
          wake = () => {};
          resolve();
        }
      };
      wake = fill;
      fill();
    });

  // 3. Chunks, then complete. The server may still list missing chunks.
  for (let round = 0; round < 4; round++) {
    await runPool();
    const res = await withRetry(() => post(`${uploadUrl}/${up.upload_id}/complete`, auth, '{}', { json: false, signal }), signal);
    if ((res.status === 200 || res.status === 201) && res.json.status === 'ok') {
      if (onProgress) onProgress(total, total);
      return { code: res.json.code || (res.json.file && res.json.file.id) || '' };
    }
    if (res.status === 409 && res.json.missing && res.json.missing.length) {
      pending = res.json.missing.slice();
      done = 0;
      continue;
    }
    throw new Error(msgOf(res));
  }
  throw new Error(t('errUploadFailed'));
}
