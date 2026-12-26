// Link formats. Only pages (/v/, /f/, folders) and /e/ embeds are ever produced.

import { watchUrl, embedCode } from './common.js';
import { extractLinks } from './finder.js';

export const FORMATS = [
  { id: 'plain', label: 'fmtPlain' },
  { id: 'bbcode', label: 'fmtBbcodeImg' },
  { id: 'bbcodeText', label: 'fmtBbcodeText' },
  { id: 'html', label: 'fmtHtml' },
  { id: 'markdown', label: 'fmtMarkdown' },
  { id: 'embed', label: 'fmtEmbed' },
];

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escBb = (s) => String(s).replace(/[\[\]]/g, '');
const escMd = (s) => String(s).replace(/([\\\[\]])/g, '\\$1');

// A bare code is 10 to 16 letters and digits that do not read like a word.
const looksLikeCode = (s) => /^[A-Za-z0-9]{10,16}$/.test(s) && !/^(?:[A-Za-z]?[a-z]+|[A-Z]+|\d+)$/.test(s);

/**
 * Pasted text (codes and links) -> { entries: [{ type, code, url }], ignored: words that are neither }.
 * known: codes of the account's own uploads, taken as they are.
 */
export function parseCodes(text, base, known = new Set()) {
  const entries = new Map();
  const ignored = [];
  for (const tok of String(text || '').split(/[\s,;]+/)) {
    if (!tok) continue;
    const link = extractLinks([[tok, '']], base)[0];
    const m = link ? null : tok.match(/\/(?:v|e|d)\/([A-Za-z0-9_-]{4,64})/);
    let entry = null;
    if (link) entry = { type: link.type, code: link.code, url: link.type === 'video' ? '' : link.url };
    else if (m) entry = { type: 'video', code: m[1], url: '' };
    else if (known.has(tok) || looksLikeCode(tok)) entry = { type: 'video', code: tok, url: '' };
    if (!entry) ignored.push(tok);
    else if (!entries.has(entry.url || entry.code)) entries.set(entry.url || entry.code, entry);
  }
  return { entries: [...entries.values()], ignored };
}

export function buildLinks(entries, format, base) {
  return entries
    .map((e) => {
      // Files and folders have their page only: no player, no thumbnail.
      const video = !e.type || e.type === 'video';
      const v = video ? watchUrl(base, e.code) : e.url;
      const title = e.title || e.code;
      switch (format) {
        case 'bbcode':
          if (!video) return `[url=${v}]${escBb(title)}[/url]`;
          return `[url=${v}][img]${e.thumb || `${base}/thumbs/${e.code}/grid4.webp`}[/img][/url]`;
        case 'bbcodeText':
          return `[url=${v}]${escBb(title)}[/url]`;
        case 'html':
          return `<a href="${escHtml(v)}">${escHtml(title)}</a>`;
        case 'markdown':
          return `[${escMd(title)}](${v})`;
        case 'embed':
          return video ? embedCode(base, e.code) : v;
        default:
          return v;
      }
    })
    .join('\n');
}
