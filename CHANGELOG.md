# Changelog

## 1.3.0 (2026-12-29)

- The settings are part of the window: the gear opens them beside the tabs, and the arrow, the gear or any tab leads back. After *Get an API key* the popup opens in them again, and once the key works you are back at Upload.
- *Save* checks the key too and rests while nothing changed. The folders load when their list is opened, and the address, which hardly anyone changes, is folded away.
- Lists for the format and the default folder in the look of the site, with keyboard and typing.
- *Link codes* follow every choice at once, without a button, and are there even when the API key is refused.
- Pages extensions may not read (browser pages, stores) get a plain message instead of an error.

## 1.2.0 (2026-12-26)

- The extension in 17 languages: English, German, Spanish, French, Italian, Portuguese (Brazil), Polish, Russian, Turkish, Indonesian, Vietnamese, Japanese, Korean, Chinese (Simplified), Arabic, Persian and Hindi, right to left where the language is.
- *Upload files* in the popup opens a tab, where the upload goes on. Closing that tab warns, a second window no longer marks a running upload as interrupted, and picking an interrupted file again continues it.
- Uploads wait when the encoding queue is full, renew a token that ran out before the start, use the second upload server when the first cannot be reached and ask again for a result that takes long. *Cancel* also works on queued uploads.
- Files that are not videos finish with their file page, for uploads and remote uploads.
- Remote uploads are followed with far fewer API calls, also after the browser stopped the extension (new permission: `alarms`), and a video still in the queue stays *Processing* for up to 3 days. Failed ones say why and can be retried, finished ones can be opened.
- Link finder: player and `/d/` links and embedded players, addresses in capitals, web components; more than 500 links are reported, a failed check can be retried, and more than 20 picked links open in batches.
- *Save to account* says how many videos, asks above 20 and skips those copied before.
- *Link codes*: file and folder links give their page, words that are no codes are reported.
- A default folder that no longer exists is replaced by the top level, and the extension says so.
- Keyboard: arrow keys change tabs, and lists keep the focus while they update.

## 1.1.1 (2026-12-26)

- Links behind a forum's redirect page are found (`/out?url=https%3A%2F%2Ffilehost.net%2F...`).
- Uploads ask for a token that takes every kind of file, as the site now gives out tokens for videos only by default.

## 1.1.0 (2026-12-26)

- Links on this page: click the extension (or choose *Find FileHost links on this page* in the menu of its button or of selected text) to list the page's FileHost.net videos, files and folders with name, size and state, then download, open, copy or save them to your account. Works without an API key and only on the page you click it on.
- One click downloads for Premium: the pages of the picked links open and start their downloads, folders as one ZIP.
- New design: the look of FileHost.net with its logo and icon, light and dark theme, the same layout in the popup, in a full tab and in the settings.
- Settings: errors are shown at their field, *Save* checks the key, the key can be shown, a link leads to the page where you get one.
- Uploads show their percentage, and link codes use the title of a recent upload when no API key is set.
- Firefox 140 or later (the version that shows what an add-on sends before it is installed).

## 1.0.2 (2026-12-13)

- Faster file uploads: every chunk of an upload goes to one address (index in `X-Chunk-Index`), the first alone until it is under way, then 3 in flight, up to 8 on a fast connection.

## 1.0.1 (2026-12-12)

- The embed code in the link generator carries `referrerpolicy="no-referrer-when-downgrade"`, so the player knows the page it is embedded on (traffic stats, player feedback).

## 1.0.0 (2026-12-06)

- First release: right-click remote upload, popup with URL and file uploads, recent uploads, link generator (links, BBCode, HTML, Markdown, embed code), options with key check and default folder. Chrome, Edge and Firefox 115+.
