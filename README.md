# FileHost.net browser extension

![Every FileHost.net link on the page, in one list: the extension shows three videos, a file and a folder with size and state](.github/screenshots/preview.webp)

Find every [FileHost.net](https://filehost.net) link on a page, download or save them together, upload from any page and turn your uploads into forum posts. For Chrome, Edge and Firefox 140+.

| Upload from any page | Follow your uploads | Get codes for your posts |
|---|---|---|
| ![Links to import, one per line, and a button for files of this device](.github/screenshots/upload.webp) | ![Recent uploads with progress, copy and open buttons](.github/screenshots/recent.webp) | ![Links made from finished uploads](.github/screenshots/link-codes.webp) |

## Features

- **Links on this page**: click the extension and it lists the page's FileHost.net videos, files and folders with name, size and state (available, processing, not found). It also finds embedded players, links in plain text and code boxes, and links behind a forum's redirect page. The first 500 links of a page are shown. Pick the ones you want and
  - **Download** them: each one's FileHost.net page opens and, with Premium, the download starts right away; a folder comes as one ZIP. Without Premium you get the page with its usual wait.
  - **Open** or **Copy** them all. More than 20 picked pages open in batches of 20.
  - **Save to account**: copies the videos to your account (needs an API key; the owner must allow copies). Videos copied before are skipped.

  Also in the menu of the toolbar button and of selected text: *Find FileHost links on this page*. No API key or site access is needed for the list.
- **Right-click remote upload**: on a link, a video or the page, choose *Remote upload to FileHost*. A badge and notifications show progress until the video or file is ready.
- **Popup**: paste many URLs (one per line) and see recent uploads with copy, open and retry buttons. *Upload files* opens a tab, so the upload goes on while you do other things; keep that tab open. Picking an interrupted file again continues it.
- **Link codes**: plain links, BBCode with thumbnail, BBCode text, HTML, Markdown or embed code for many uploads at once, ready while you pick.
- **Settings** in the same window: API key, default folder, and the FileHost.net address.
- **Languages**: English, German, Spanish, French, Italian, Portuguese (Brazil), Polish, Russian, Turkish, Indonesian, Vietnamese, Japanese, Korean, Chinese (Simplified), Arabic, Persian and Hindi.

Links always point to FileHost.net pages or the player (`/e/CODE`), never to files, and downloads always start on those pages.

It follows your browser's light or dark theme and opens in a full tab for long lists. Manifest V3, plain ES modules, no remote code.

## Install

From the stores (once published) or from [Releases](../../releases):

- **Chrome / Edge**: download `filehost-extension-chrome-<version>.zip`, unzip it, open `chrome://extensions` (`edge://extensions`), turn on Developer mode, *Load unpacked* and pick the folder.
- **Firefox**: open [the extension's page](https://filehost.net/integrations/browser-extension) in Firefox and click *Add to Firefox*: it installs the version signed by Mozilla. To try a build of your own, load its zip in `about:debugging#/runtime/this-firefox` with *Load Temporary Add-on*; it stays until Firefox is closed.

## Setup

The list of links works at once. To upload and to save videos to your account:

1. Create an API key on FileHost.net in [Settings > API Access](https://filehost.net/dashboard/settings/api).
2. Click the gear in the extension, paste the key and save. The browser asks once for access to filehost.net.
3. Optional: pick a default folder.

## Try it

Click the extension on this page. It lists this video with its name, size and state: https://filehost.net/v/xMbo4n4cxKdH

## Permissions

| Permission | Why |
|---|---|
| `contextMenus` | The *Remote upload to FileHost* and *Find FileHost links on this page* menu items |
| `storage` | Your API key, settings and recent uploads, kept in this browser only |
| `notifications` | Upload finished or failed |
| `alarms` | Look for the state of running uploads again after the browser stopped the extension in the background |
| `activeTab` | Access to the page in front of you, only when you click the extension or its menu |
| `scripting` | Look for FileHost.net links on that page |
| `filehost.net` (asked when you save) | Talk to the FileHost.net API |

Uploaded files go to FileHost.net and its own upload servers, which may be on another domain.

See [PRIVACY.md](PRIVACY.md).

## Development

```bash
node build.mjs      # dist/filehost-extension-chrome.zip and dist/filehost-extension-firefox.zip
node gen-icons.mjs  # regenerate the icons
```


Load the folder itself as an unpacked extension in Chrome while developing. Firefox needs the build (its manifest uses background scripts and a gecko id). For a local FileHost.net server, set the address in the settings to `http://127.0.0.1:<port>`.

Releases are built by GitHub Actions from a `v*` tag; the tag must match `version` in `manifest.json`.

## License

MIT. See [LICENSE](LICENSE).
