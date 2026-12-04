<p align="center"><img src="resources/icon.png" width="96" alt=""></p>

# NewsGrid for desktop (prototype)

Many news front pages, side by side, live. Instead of browser tabs, NewsGrid shows
tiles: UK, US and Canadian front pages ready to go, and you can add any site.
It's the desktop version of [newsgrid.info](https://newsgrid.info), and needs no server
or account.

- Every tile is the real site, loaded the same way your browser would load it. Sites
  that can't be shown on the web version (The Times, The Sun, Telegraph, FT, Sky…)
  work here.
- Ads and trackers are blocked, which saves a lot of memory. You can switch blocking off
  for any site that complains, using the shield in its tile.
- Tiles update themselves. Every few minutes NewsGrid makes one small request per site
  to check for new stories, and reloads only the tiles that have them. The time in each
  tile's header (↻ 13:17) shows when it was last loaded.
- Click ⤢ (or double-click a tile's header) to read a site full-window. Esc goes back to
  the grid.
- It also has **Composite image**, a tool for combining your own pictures into one image.
  Everything stays on your computer.

## Install

No administrator rights are needed on either system.

### macOS (Apple silicon or Intel)

Open **Terminal** and paste:

```sh
curl -fsSL https://raw.githubusercontent.com/vanbaalon/NewsGridAppPrototype/main/scripts/install-mac.sh | bash
```

This downloads the right version for your Mac, puts it in Applications and starts it.

<details><summary>Or install by hand from the .dmg</summary>

1. Download [NewsGrid-mac-arm64.dmg](https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-mac-arm64.dmg) (Apple silicon: M1 and later)
   or [NewsGrid-mac-x64.dmg](https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-mac-x64.dmg) (Intel).
2. Open it and drag **NewsGrid** to **Applications**.
3. The prototype isn't notarised by Apple yet, so the first time you open it, macOS says
   it "cannot verify" the app. Click **Done**, open **System Settings → Privacy & Security**,
   scroll down and click **Open Anyway** next to NewsGrid. You only need to do this once.
</details>

### Windows 10 / 11

Open **PowerShell** (Start menu → type *PowerShell*) and paste:

```powershell
irm https://raw.githubusercontent.com/vanbaalon/NewsGridAppPrototype/main/scripts/install-win.ps1 | iex
```

NewsGrid installs for your user only (in `%LOCALAPPDATA%\Programs`), adds Start-menu and
desktop shortcuts, and starts.

<details><summary>Or install by hand</summary>

- **Installer:** [NewsGrid-Setup.exe](https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-Setup.exe).
  It installs in a few seconds, with no questions and no administrator prompt.
- **No install at all:** [NewsGrid-Portable.exe](https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-Portable.exe)
  runs from wherever you save it. It does not update itself.

The prototype isn't code-signed yet, so Windows SmartScreen may say "Windows protected
your PC". Click **More info → Run anyway**.
</details>

### Linux

[NewsGrid-linux-x86_64.AppImage](https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-linux-x86_64.AppImage):
make it executable (`chmod +x`) and run it.

## Updating

NewsGrid checks for new versions when it starts and every 6 hours. When one is ready, a
button appears in the toolbar (**Restart to update**). On Windows and Linux the update
has already downloaded in the background. On macOS, clicking it downloads the update,
replaces the app and reopens it.

To update by hand, run the install command again.

## Uninstall

- **macOS:** delete NewsGrid from Applications. Settings live in
  `~/Library/Application Support/NewsGrid`.
- **Windows:** Settings → Apps → NewsGrid → Uninstall.

## Privacy

NewsGrid has no account and no server, and collects no data. The sites in your tiles
see you as they would in any browser. Their cookies (for example cookie-consent choices
or a subscription login) are kept only on your computer. Site icons in the toolbar come
from Google's favicon service. Updates are checked against this GitHub repository.

## For developers

```sh
npm install
node node_modules/electron/install.js   # if npm skipped Electron's download
npm start                               # npm run dev also opens DevTools
npm run dist                            # installers for this OS, in dist/
```

To release, bump `version` in `package.json`, commit, then
`git tag vX.Y.Z && git push origin main vX.Y.Z`. GitHub Actions
(`.github/workflows/release.yml`) builds Windows, macOS and Linux, and publishes the release.

| Path | What |
|---|---|
| `src/main/main.js` | Window, menu, IPC, self-test (`NG_SELFTEST=<dir> npm start`) |
| `src/main/tiles.js` | One native browser view per tile: layout, zoom, expand, update checks |
| `src/main/probe.js` | The light "any new stories?" check |
| `src/main/adblock.js` | Ad/tracker blocking and the per-site allow list |
| `src/main/updater.js` | Updates from GitHub Releases |
| `src/main/settings.js` | Settings file in the user's app-data folder |
| `src/renderer/` | Toolbar, grid and dialogs; `compose/` is the Composite image tool |
| `src/shared/sources.json` | Preset sites per region |

`src/shared/sources.json` and `src/renderer/compose/compose*.js` are generated from the
NewsGrid web app's sources (`npm run sync`, which only works inside the full NewsGrid
project).
