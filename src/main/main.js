// NewsGrid desktop: main process.
// One window: the grid UI (src/renderer) plus one native view per tile (tiles.js).
'use strict';
const path = require('node:path');
const { app, BrowserWindow, ipcMain, Menu, shell, screen, dialog } = require('electron');
const settings = require('./settings');
const adblock = require('./adblock');
const updater = require('./updater');
const { TileManager, tileSession } = require('./tiles');

const DEV = process.argv.includes('--dev');
const PRELOAD = path.join(__dirname, '..', 'preload', 'ui.js');
const RENDERER = path.join(__dirname, '..', 'renderer');

let win = null;
let tiles = null;
let composeWin = null;

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    });
    app.whenReady().then(start);
}

function sendUI(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function safeExternal(url) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
}

// The app's own pages: no navigation away, external links go to the default browser.
function lockDown(wc) {
    wc.setWindowOpenHandler(({ url }) => { safeExternal(url); return { action: 'deny' }; });
    wc.on('will-navigate', (e, url) => {
        if (!url.startsWith('file://')) { e.preventDefault(); safeExternal(url); }
    });
}

function windowBounds() {
    const b = settings.get().bounds;
    if (b && screen.getAllDisplays().some(d => {
        const a = d.workArea;
        return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
    })) return b;
    const a = screen.getPrimaryDisplay().workArea;
    return { width: Math.round(a.width * 0.9), height: Math.round(a.height * 0.9) };
}

// macOS: started from the disk image or Downloads? Offer to move into Applications,
// so it keeps working after the disk image is ejected and can update itself.
async function offerMoveToApplications() {
    if (process.platform !== 'darwin' || !app.isPackaged || app.isInApplicationsFolder()) return;
    const exe = app.getPath('exe');
    if (!/^\/Volumes\/|\/Downloads\/|\/AppTranslocation\//.test(exe)) return;
    const { response } = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Move to Applications', 'Not now'],
        defaultId: 0, cancelId: 1,
        message: 'Move NewsGrid to your Applications folder?',
        detail: 'NewsGrid can then be started from Launchpad and keep itself up to date.'
    });
    if (response === 0) {
        try { app.moveToApplicationsFolder(); } catch (err) { console.warn('[move]', err.message); }
    }
}

async function start() {
    await offerMoveToApplications();
    settings.load();
    const s = settings.get();

    adblock.setAllowList(s.allowAds);
    // Block ads before the first tile loads (but don't wait long on a slow first download).
    await Promise.race([
        adblock.setEnabled(tileSession(), s.adblock),
        new Promise(r => setTimeout(r, 5000))
    ]);

    win = new BrowserWindow({
        ...windowBounds(),
        minWidth: 640,
        minHeight: 420,
        title: 'NewsGrid',
        backgroundColor: '#f1f5f9',
        show: false,
        webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    if (s.bounds && s.bounds.maximized) win.maximize();
    lockDown(win.webContents);
    tiles = new TileManager(win, { send: sendUI });
    tiles.setZoom(s.scale);

    const saveBounds = () => {
        if (!win || win.isDestroyed()) return;
        settings.update({ bounds: { ...win.getNormalBounds(), maximized: win.isMaximized() } });
    };
    win.on('resized', saveBounds);
    win.on('moved', saveBounds);
    win.on('maximize', saveBounds);
    win.on('unmaximize', saveBounds);
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
        if (tiles) tiles.destroyAll();
        tiles = null; win = null;
        if (composeWin && !composeWin.isDestroyed()) composeWin.close();
    });

    win.loadFile(path.join(RENDERER, 'index.html'));
    if (DEV) win.webContents.openDevTools({ mode: 'detach' });

    buildMenu();
    updater.init(sendUI);
    if (process.env.NG_SELFTEST) selfTest(process.env.NG_SELFTEST);
}

// Developer check: NG_SELFTEST=<dir> npm start. After the tiles have loaded, writes
// ui.png, one PNG per tile and report.json (tile states, memory), then quits.
function selfTest(dir) {
    const fs = require('node:fs');
    const wait = Number(process.env.NG_SELFTEST_WAIT || 30) * 1000;
    setTimeout(async () => {
        fs.mkdirSync(dir, { recursive: true });
        // capturePage fails while the screen is locked or the window is covered.
        const snap = async (wc, name) => {
            try { fs.writeFileSync(path.join(dir, name), (await wc.capturePage()).toPNG()); }
            catch (err) { console.warn('[selftest]', name, err.message); }
        };
        await snap(win.webContents, 'ui.png');
        const shots = await tiles.capture([...tiles.tiles.keys()], 'png');
        for (const [id, dataUrl] of Object.entries(shots)) {
            const name = id.replace(/^https?:\/\//, '').replace(/[^a-z0-9.]+/gi, '_').slice(0, 60);
            fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
        }
        const mem = app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0);
        const gridRects = Object.fromEntries(tiles.rects);

        // Expand the first tile, then open a dialog (tiles frozen), then open Composite image.
        const js = (code) => win.webContents.executeJavaScript(code);
        const pause = (ms) => new Promise(r => setTimeout(r, ms));
        await js(`document.querySelector('#grid .tile-head [title^="Expand"]').click()`);
        await pause(2500);
        const expandedRects = Object.fromEntries(tiles.rects);
        const expandedId = tiles.expandedId;
        await js(`document.getElementById('collapseButton').click()`);
        await pause(1000);
        await js(`document.getElementById('settingsButton').click()`);
        await pause(1500);
        const frozenVisible = [...tiles.tiles.values()].filter(t => t.view.getVisible()).length;
        await snap(win.webContents, 'ui-dialog.png');
        await js(`document.querySelector('#settingsDialog [data-close]').click()`);
        await pause(800);
        const afterVisible = [...tiles.tiles.values()].filter(t => t.view.getVisible()).length;
        openCompose();
        await pause(4000);
        await snap(composeWin.webContents, 'compose.png');
        const composeSlots = await composeWin.webContents.executeJavaScript(
            `window.__NG_COMPOSE__ ? window.__NG_COMPOSE__.S.slots.length : 'compose.js did not load'`);

        // One scheduled-style update check of every tile (they were seeded after loading).
        await tiles.checkAll(5 * 60 * 1000);

        fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({
            expandedId, expandedRects, frozenVisible, afterVisible, composeSlots,
            rects: gridRects,
            states: tiles.states(),
            totalMemoryMB: Math.round(mem / 1024),
            processes: app.getAppMetrics().length
        }, null, 2));
        app.quit();
    }, wait);
}

// ---------------------------------------------------------------- IPC

ipcMain.handle('state:get', () => ({
    settings: settings.get(),
    sources: settings.SOURCES,
    version: app.getVersion(),
    tiles: tiles ? tiles.states() : []
}));

ipcMain.handle('settings:update', (_e, patch) => {
    const s = settings.update(patch);
    if (tiles && patch && 'scale' in patch) tiles.setZoom(s.scale);
    return s;
});

ipcMain.handle('settings:reset-region', (_e, region) => settings.resetRegion(region));

ipcMain.handle('tiles:sync', (_e, urls) => {
    if (!tiles || !Array.isArray(urls)) return [];
    tiles.sync(urls.filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)));
    return tiles.states();
});

ipcMain.on('tiles:layout', (_e, rects) => { if (tiles && Array.isArray(rects)) tiles.layout(rects); });
ipcMain.on('tiles:zoom', (_e, pct) => { if (tiles) tiles.setZoom(Number(pct) || 60); });
ipcMain.on('tiles:expand', (_e, id) => { if (tiles) tiles.expand(id || null); });
ipcMain.on('tiles:nav', (_e, id, action) => { if (tiles) tiles.nav(id, action); });
ipcMain.on('tiles:reload-all', () => { if (tiles) tiles.reloadAll({ force: true }); });
ipcMain.on('tiles:check', () => {
    if (tiles) tiles.checkAll((settings.get().refreshMinutes || 5) * 60 * 1000).catch(err => console.warn('[check]', err.message));
});
ipcMain.handle('tiles:freeze', () => (tiles ? tiles.freeze() : {}));
ipcMain.on('tiles:unfreeze', () => { if (tiles) tiles.unfreeze(); });

ipcMain.handle('adblock:set', async (_e, on) => {
    const active = await adblock.setEnabled(tileSession(), on);
    settings.update({ adblock: !!on });
    if (tiles) tiles.reloadAll({ force: true });
    return active;
});

// Allow or block ads on one site, then reload its tiles.
ipcMain.handle('adblock:allow', (_e, host, allow) => {
    const list = new Set(settings.get().allowAds || []);
    if (allow) list.add(host); else list.delete(host);
    const s = settings.update({ allowAds: [...list] });
    adblock.setAllowList(s.allowAds);
    if (tiles) tiles.reloadHost(host);
    return s.allowAds;
});

ipcMain.on('compose:open', openCompose);
ipcMain.on('open-external', (_e, url) => safeExternal(url));
ipcMain.on('update:act', () => updater.act());

// ---------------------------------------------------------------- Composite image

function openCompose() {
    if (composeWin && !composeWin.isDestroyed()) { composeWin.focus(); return; }
    const b = win ? win.getBounds() : { width: 1400, height: 900 };
    composeWin = new BrowserWindow({
        width: Math.min(1500, b.width), height: Math.min(1000, b.height),
        title: 'NewsGrid · Composite image',
        backgroundColor: '#f8fafc',
        // A separate tool: no bridge to the app, no access to the tiles.
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    lockDown(composeWin.webContents);
    composeWin.loadFile(path.join(RENDERER, 'compose', 'compose.html'));
    composeWin.on('closed', () => { composeWin = null; });
}

// ---------------------------------------------------------------- Menu

function buildMenu() {
    const cmd = (name) => () => sendUI('command', name);
    const isMac = process.platform === 'darwin';
    const template = [
        ...(isMac ? [{ role: 'appMenu' }] : []),
        {
            label: 'File',
            submenu: [
                { label: 'Add a site…', accelerator: 'CmdOrCtrl+N', click: cmd('add-url') },
                { label: 'Make a composite image…', accelerator: 'CmdOrCtrl+K', click: openCompose },
                { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
                { type: 'separator' },
                isMac ? { role: 'close' } : { role: 'quit' }
            ]
        },
        { role: 'editMenu' },
        {
            label: 'View',
            submenu: [
                { label: 'UK sources', accelerator: 'CmdOrCtrl+1', click: cmd('region:uk') },
                { label: 'US sources', accelerator: 'CmdOrCtrl+2', click: cmd('region:us') },
                { label: 'Canadian sources', accelerator: 'CmdOrCtrl+3', click: cmd('region:ca') },
                { type: 'separator' },
                { label: 'Larger tiles', accelerator: 'CmdOrCtrl+=', click: cmd('scale-up') },
                { label: 'Smaller tiles', accelerator: 'CmdOrCtrl+-', click: cmd('scale-down') },
                { type: 'separator' },
                { label: 'Reload all tiles', accelerator: 'CmdOrCtrl+Shift+R', click: () => tiles && tiles.reloadAll({ force: true }) },
                { label: 'Back to grid', accelerator: 'CmdOrCtrl+G', click: cmd('collapse') },
                { type: 'separator' },
                { role: 'togglefullscreen' },
                ...(DEV ? [{ role: 'toggleDevTools' }] : [])
            ]
        },
        { role: 'windowMenu' },
        {
            role: 'help',
            submenu: [{ label: 'NewsGrid website', click: () => shell.openExternal('https://newsgrid.info') }]
        }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('before-quit', () => settings.saveNow());
app.on('window-all-closed', () => app.quit());
