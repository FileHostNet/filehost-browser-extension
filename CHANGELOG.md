# Changelog

## 1.0.2 (2026-12-13)

- Faster file uploads: every chunk of an upload goes to one address (index in `X-Chunk-Index`), the first alone until it is under way, then 3 in flight, up to 8 on a fast connection.

## 1.0.1 (2026-12-12)

- The embed code in the link generator carries `referrerpolicy="no-referrer-when-downgrade"`, so the player knows the page it is embedded on (traffic stats, player feedback).

## 1.0.0 (2026-12-06)

- First release: right-click remote upload, popup with URL and file uploads, recent uploads, link generator (links, BBCode, HTML, Markdown, embed code), options with key check and default folder. Chrome, Edge and Firefox 115+.
