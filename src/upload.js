// Local file upload with browser upload tokens, chunked protocol.
// Runs in an extension page (popup or tab), needs XMLHttpRequest for progress.

import { t } from './common.js';

const PARALLEL = 3;
const PARALLEL_MAX = 8;
const RETRIES = 8;
const ROUTE_FAILURES = 2; // unreachable in a row before the chunks take the other address
const ASK_MS = 3000; // between two questions for the result
const FINISH_MS = 15 * 60000;

/** A wait that Cancel ends. */
const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(done, ms);
    function done() {
      if (signal) signal.removeEventListener('abort', done);
      clearTimeout(timer);
      if (signal && signal.aborted) reject(new Error('aborted'));
      else resolve();
    }
    if (signal) signal.addEventListener('abort', done);
  });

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
      const retryAfter = status > 0 ? Number(xhr.getResponseHeader('Retry-After')) || 0 : 0;
      resolve({ status, json: data || {}, retryAfter: retryAfter || Number(data && data.retry_after) || 0 });
    };
    xhr.onload = () => done(xhr.status);
    xhr.onerror = () => done(0);
    xhr.onabort = () => done(-1);
    xhr.send(json ? JSON.stringify(body) : body);
  });
}

const retryable = (s) => s === 0 || s === 408 || s === 429 || (s >= 500 && s !== 507);

async function withRetry(fn, signal, final = () => false) {
  let res;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (signal && signal.aborted) throw new Error('aborted');
    res = await fn();
    if (res.status === -1) throw new Error('aborted');
    if (!retryable(res.status) || final(res)) return res;
    await pause(res.retryAfter ? Math.min(60, res.retryAfter) * 1000 : Math.min(30000, 1000 * 2 ** attempt), signal);
  }
  return res;
}

const msgOf = (res) => (res && res.json && (res.json.msg || res.json.message)) || t('errUploadFailed');

/**
 * Upload one file. opts: base, key, folderId, title, onProgress(loaded,total), signal,
 * onState('waiting' | 'uploading') and onFolderGone().
 * Resolves { code, kind: 'video' | 'file', url (the page of a file) }. Throws Error with a readable message.
 */
export async function uploadFile(file, opts) {
  const { base, key, onProgress, signal } = opts;
  const total = file.size;
  let folderId = opts.folderId;

  // 1. Browser upload token.
  let uploadUrl = '';
  let auth = {};
  const takeToken = async () => {
    const tokBody = { key, files: '1' }; // every kind of file, not only videos
    if (folderId && folderId !== '0') tokBody.fld_id = folderId;
    const res = await withRetry(
      () => post(new URL('/api/upload/token', base).toString(), { Authorization: 'Bearer ' + key }, tokBody, { json: true, signal }),
      signal
    );
    // The default folder is gone: the top level, and the user is told.
    if (res.status === 404 && tokBody.fld_id && /folder not found/i.test(msgOf(res))) {
      folderId = '0';
      if (opts.onFolderGone) opts.onFolderGone();
      return takeToken();
    }
    const tok = res.json && res.json.result;
    if (res.status !== 200 || !tok || !tok.token || !tok.upload_url) {
      throw new Error(res.status === 200 ? t('errToken') : msgOf(res));
    }
    if (tok.max_bytes && total > Number(tok.max_bytes)) throw new Error(t('errTooBig'));
    uploadUrl = new URL(tok.upload_url, base).toString().replace(/\/+$/, '');
    auth = { 'X-FileHost-Upload-Token': tok.token };
  };
  await takeToken();

  // 2. Start (or resume) the session.
  const body = { name: file.name || 'video.mp4', size: total, modified: file.lastModified || 0, title: opts.title || '' };
  const waits = (res) => res.status === 429 && res.json.status === 'wait';
  let startRes;
  let renewed = false;
  for (;;) {
    startRes = await withRetry(() => post(uploadUrl, auth, body, { json: true, signal }), signal, waits);
    if (startRes.status === 401 && !renewed) {
      // The token ran out before the upload was open, for one while it waited.
      renewed = true;
      await takeToken();
      continue;
    }
    if (!waits(startRes)) break;
    // The account's encoding queue is full: wait and start again.
    if (opts.onState) opts.onState('waiting');
    await pause(Math.max(1, startRes.retryAfter || 60) * 1000, signal);
    renewed = false;
  }
  const up = startRes.json;
  if ((startRes.status !== 200 && startRes.status !== 201) || up.status !== 'ok' || !up.upload_id) throw new Error(msgOf(startRes));
  if (opts.onState) opts.onState('uploading');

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
  const chunkUrls = direct
    ? [up.chunk_url, up.chunk_url_fallback].filter(Boolean).map((u) => u + 'chunk')
    : [`${uploadUrl}/${up.upload_id}/chunk`];
  let route = 0;
  let misses = 0;
  const started = Date.now();
  const firstDone = done;
  let underway = false;
  let wake = () => {};

  const sendChunk = async (index) => {
    const from = index * chunkBytes;
    const blob = file.slice(from, Math.min(total, from + chunkBytes));
    const headers = { ...(direct ? { 'X-Upload-Token': up.chunk_token } : auth), 'Content-Type': 'application/octet-stream', 'X-Chunk-Index': String(index) };
    const res = await withRetry(async () => {
      inflight.set(index, 0);
      const used = route;
      const answer = await post(chunkUrls[used], headers, blob, {
        signal,
        onProgress: (loaded) => {
          inflight.set(index, loaded);
          underway = true;
          report();
          wake();
        },
      }).finally(() => inflight.delete(index));
      // The upload server cannot be reached: the other address after a few in a row, and back likewise.
      if (used === route) {
        misses = answer.status === 0 || (answer.status >= 502 && answer.status <= 504) ? misses + 1 : 0;
        if (misses >= ROUTE_FAILURES && chunkUrls.length > 1) {
          route = 1 - route;
          misses = 0;
        }
      }
      return answer;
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

  // 3. Chunks, then complete. Asking again is always safe: a finished upload answers its result again.
  const finish = async () => {
    const until = Date.now() + FINISH_MS;
    let rounds = 0;
    for (;;) {
      await runPool();
      const res = await post(`${uploadUrl}/${up.upload_id}/complete`, auth, '{}', { signal });
      if (res.status === -1) throw new Error('aborted');
      const j = res.json;
      if ((res.status === 200 || res.status === 201) && j.status === 'ok') {
        if (onProgress) onProgress(total, total);
        const code = j.code || (j.file && j.file.id) || '';
        if (j.kind !== 'file') return { code, kind: 'video', url: '' };
        return { code, kind: 'file', url: new URL((j.file && j.file.url) || '/f/' + encodeURIComponent(code), base).toString() };
      }
      if (res.status === 409 && j.missing && j.missing.length && rounds++ < 4) {
        pending = j.missing.slice();
        done = total - pending.reduce((sum, i) => sum + sizeOf(i), 0);
        continue;
      }
      // Another call is finishing it, the storage is away for a moment, or the answer got lost on the way.
      const again = j.state === 'finishing' || (res.status === 503 && res.retryAfter) || [0, 429, 502, 504, 520, 521, 522, 523, 524].includes(res.status);
      if (!again || Date.now() > until) throw new Error(msgOf(res));
      await pause(res.retryAfter ? res.retryAfter * 1000 : ASK_MS, signal);
    }
  };
  try {
    return await finish();
  } catch (e) {
    // Canceled: the open upload is ended and frees its place.
    if (signal && signal.aborted) await post(`${uploadUrl}/${up.upload_id}/cancel`, auth, '{}');
    throw e;
  }
}
