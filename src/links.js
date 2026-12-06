// Link formats. Only /v/ watch pages and /e/ embeds are ever produced.

import { watchUrl, embedCode } from './common.js';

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

// Pull file codes out of pasted text (codes or /v/ and /e/ links).
export function parseCodes(text) {
  const seen = new Set();
  const out = [];
  for (const tok of String(text || '').split(/[\s,;]+/)) {
    if (!tok) continue;
    const m = tok.match(/\/(?:v|e)\/([A-Za-z0-9_-]{4,40})/);
    const code = m ? m[1] : /^[A-Za-z0-9_-]{4,40}$/.test(tok) ? tok : '';
    if (code && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function buildLinks(entries, format, base) {
  return entries
    .map((e) => {
      const v = watchUrl(base, e.code);
      const title = e.title || e.code;
      switch (format) {
        case 'bbcode':
          return `[url=${v}][img]${e.thumb || `${base}/thumbs/${e.code}/grid4.webp`}[/img][/url]`;
        case 'bbcodeText':
          return `[url=${v}]${escBb(title)}[/url]`;
        case 'html':
          return `<a href="${v}">${escHtml(title)}</a>`;
        case 'markdown':
          return `[${escMd(title)}](${v})`;
        case 'embed':
          return embedCode(base, e.code);
        default:
          return v;
      }
    })
    .join('\n');
}
