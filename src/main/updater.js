// Updates from GitHub Releases (publish config in electron-builder.yml).
//
// Windows (per-user NSIS) and Linux (AppImage): electron-updater downloads in the
// background, the toolbar shows "Restart to update".
// macOS: electron-updater (Squirrel.Mac) needs a Developer ID signature, which this
// app doesn't have yet. So it is only used to find out that a new version exists;
// the update itself downloads NewsGrid-mac-<arch>.zip, and after the app quits a small
// shell script swaps the bundle in place and relaunches it. Same steps as
// scripts/install-mac.sh.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, shell, net } = require('electron');

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const IS_MAC = process.platform === 'darwin';

let autoUpdater = null;
let available = null;      // { version }
let send = () => {};
let busy = false;

function repoPath() {
    try {
        const yml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
        const owner = (yml.match(/^owner:\s*(\S+)/m) || [])[1];
        const repo = (yml.match(/^repo:\s*(\S+)/m) || [])[1];
        if (owner && repo) return `${owner}/${repo}`;
    } catch { /* not packaged */ }
    return 'vanbaalon/NewsGridAppPrototype';
}

function init(sendFn) {
    send = sendFn;
    // Only packaged builds have app-update.yml; portable Windows builds can't self-update.
    if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
    if (!fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
    ({ autoUpdater } = require('electron-updater'));
    autoUpdater.autoDownload = !IS_MAC;
    autoUpdater.autoInstallOnAppQuit = !IS_MAC;
    autoUpdater.logger = null;

    autoUpdater.on('update-available', info => {
        available = { version: info.version };
        send('update:status', { state: IS_MAC ? 'available' : 'downloading', version: info.version });
    });
    autoUpdater.on('update-downloaded', info => {
        send('update:status', { state: 'ready', version: info.version });
    });
    autoUpdater.on('error', err => console.warn('[updater]', err.message));

    const check = () => autoUpdater.checkForUpdates().catch(err => console.warn('[updater]', err.message));
    setTimeout(check, 10 * 1000);
    setInterval(check, CHECK_EVERY_MS);
}

// The .app bundle we are running from, e.g. /Applications/NewsGrid.app
function bundlePath() {
    return path.resolve(app.getPath('exe'), '..', '..', '..');
}

function canSelfUpdateMac() {
    const b = bundlePath();
    if (!b.endsWith('.app') || b.includes('/AppTranslocation/') || b.startsWith('/Volumes/')) return false;
    try { fs.accessSync(path.dirname(b), fs.constants.W_OK); fs.accessSync(b, fs.constants.W_OK); return true; } catch { return false; }
}

async function download(url, file) {
    const res = await net.fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

async function macUpdate() {
    const releasePage = `https://github.com/${repoPath()}/releases/latest`;
    if (!canSelfUpdateMac()) { shell.openExternal(releasePage); return; }
    busy = true;
    send('update:status', { state: 'downloading', version: available && available.version });
    try {
        const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsgrid-update-'));
        const zip = path.join(dir, 'NewsGrid.zip');
        await download(`https://github.com/${repoPath()}/releases/latest/download/NewsGrid-mac-${arch}.zip`, zip);
        // Swap the bundle once this process has exited, then relaunch.
        const script = `
            while kill -0 "$1" 2>/dev/null; do sleep 0.3; done
            set -e
            mkdir -p "$3/new"
            ditto -x -k "$2" "$3/new"
            rm -rf "$4.old"
            mv "$4" "$4.old"
            mv "$3/new/NewsGrid.app" "$4" || { mv "$4.old" "$4"; open "$4"; exit 1; }
            rm -rf "$4.old" "$3"
            xattr -dr com.apple.quarantine "$4" 2>/dev/null || true
            open "$4"`;
        spawn('/bin/bash', ['-c', script, 'newsgrid-update', String(process.pid), zip, dir, bundlePath()], {
            detached: true, stdio: 'ignore'
        }).unref();
        app.quit();
    } catch (err) {
        busy = false;
        console.warn('[updater]', err.message);
        send('update:status', { state: 'available', version: available && available.version });
        shell.openExternal(releasePage);
    }
}

// Called from the toolbar's update button.
function act() {
    if (!autoUpdater || busy) return;
    if (IS_MAC) macUpdate();
    else autoUpdater.quitAndInstall();
}

module.exports = { init, act };
