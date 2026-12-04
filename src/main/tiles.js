// TileManager: one WebContentsView per tile, positioned by the UI renderer.
//
// Tiles are real top-level browser pages (not iframes), so sites that refuse to be
// framed, or block datacenter IPs, just work: the request comes from the user's own
// connection with the user's own cookies. Tiles never get Node, a preload or any
// permission; their audio is muted.
'use strict';
const { WebContentsView, session, shell } = require('electron');
const { probe } = require('./probe');

const PARTITION = 'persist:tiles';
const LOAD_STAGGER_MS = 600;     // spacing between first loads, to avoid a CPU spike
const RELOAD_STAGGER_MS = 2000;  // spacing between scheduled reloads
const IDLE_BEFORE_RELOAD_MS = 2 * 60 * 1000; // don't reload a tile the user just touched
const CHECK_STAGGER_MS = 1500;   // spacing between update checks of different tiles
const FALLBACK_RELOAD_MS = 30 * 60 * 1000;  // pages we can't check: reload this often at most
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const SEEN_CAP = 5000;

let sessionReady = false;

function tileSession() {
    const ses = session.fromPartition(PARTITION);
    if (sessionReady) return ses;
    sessionReady = true;
    // No permission is ever granted to a tile (notifications, location, camera, ...).
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    // Look like plain Chrome: some sites serve odd pages to an "Electron" UA.
    ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|newsgrid-desktop|NewsGrid)\/\S+/g, ''));
    return ses;
}

class TileManager {
    /**
     * @param {BrowserWindow} win
     * @param {{ send: (channel: string, payload: any) => void }} ui
     */
    constructor(win, ui) {
        this.win = win;
        this.ui = ui;
        this.tiles = new Map();        // id (= url) -> { view, url, lastInput, state }
        this.zoom = 0.6;
        this.expandedId = null;
        this.frozen = false;
        this.rects = new Map();        // id -> {x, y, width, height} from the last layout
        this.loadQueue = [];
        this.loadTimer = null;
        this.reloadTimer = null;
        tileSession();
    }

    // Make the set of live tiles match `urls` (visible tiles of the current region).
    sync(urls) {
        const wanted = new Set(urls);
        for (const id of [...this.tiles.keys()]) {
            if (!wanted.has(id)) this.destroy(id);
        }
        for (const url of urls) {
            if (!this.tiles.has(url)) this.create(url);
        }
        if (this.expandedId && !this.tiles.has(this.expandedId)) this.expandedId = null;
    }

    create(url) {
        const view = new WebContentsView({
            webPreferences: {
                partition: PARTITION,
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                spellcheck: false,
                backgroundThrottling: true,
                autoplayPolicy: 'document-user-activation-required'
            }
        });
        view.setBackgroundColor('#ffffff');
        view.setVisible(false);
        const wc = view.webContents;
        wc.setAudioMuted(true);
        const tile = {
            view, url, lastInput: 0,
            frontUrl: null,      // url after redirects on first load (e.g. dailymail.co.uk -> .com)
            // Update checks (see checkAll): every article link ever seen in the page's
            // HTML, the HTTP validators, back-off after refusals.
            check: { seen: null, etag: undefined, lastModified: undefined, failures: 0, nextAt: 0, lastReload: Date.now(), seeded: false },
            state: { id: url, title: '', favicon: '', url, loading: true }
        };
        this.tiles.set(url, tile);
        this.win.contentView.addChildView(view);

        const emit = (extra) => {
            if (wc.isDestroyed()) return;
            Object.assign(tile.state, extra, {
                url: wc.getURL() || url,
                canGoBack: wc.navigationHistory.canGoBack(),
                canGoForward: wc.navigationHistory.canGoForward()
            });
            this.ui.send('tile:state', tile.state);
        };
        wc.on('page-title-updated', (_e, title) => emit({ title }));
        wc.on('page-favicon-updated', (_e, icons) => emit({ favicon: icons[0] || '' }));
        wc.on('did-start-loading', () => emit({ loading: true }));
        wc.on('did-stop-loading', () => emit({ loading: false }));
        wc.on('did-navigate', (_e, navUrl) => {
            if (!tile.frontUrl) tile.frontUrl = navUrl;
            this.applyZoom(url);
            emit({});
        });
        wc.on('did-finish-load', () => {
            if (!this.onFront(tile)) return;
            tile.check.lastReload = Date.now();
            emit({ loadedAt: tile.check.lastReload });
            // Learn the page's current stories once, shortly after the first load, so
            // the first scheduled check can already tell what is new.
            if (!tile.check.seeded) {
                tile.check.seeded = true;
                setTimeout(() => this.checkTile(tile, 0, { seedOnly: true }).catch(() => {}), 8000 + Math.random() * 20000);
            }
        });
        wc.on('did-navigate-in-page', () => emit({}));
        wc.on('dom-ready', () => this.applyZoom(url));
        wc.on('did-fail-load', (_e, code, desc, failedUrl, isMain) => {
            if (isMain && code !== -3) emit({ loading: false, error: `${desc} (${code})` });
        });
        wc.on('input-event', () => { tile.lastInput = Date.now(); });
        // Ctrl/Cmd + wheel inside a tile changes Chromium zoom; keep ours instead.
        wc.on('zoom-changed', () => this.applyZoom(url));
        wc.on('render-process-gone', (_e, details) => {
            emit({ error: `Page crashed (${details.reason})` });
            setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 3000);
        });
        // Links that want a new window: show them in this tile, expanded.
        wc.setWindowOpenHandler(({ url: target }) => {
            if (/^https?:/i.test(target)) {
                wc.loadURL(target);
                this.ui.send('tile:expand-request', url);
            }
            return { action: 'deny' };
        });
        wc.on('before-input-event', (e, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape' && this.expandedId === url) {
                e.preventDefault();
                this.ui.send('tile:collapse-request', url);
            }
        });

        this.queueLoad(url);
        return tile;
    }

    queueLoad(id) {
        this.loadQueue.push(id);
        if (this.loadTimer) return;
        const next = () => {
            const nid = this.loadQueue.shift();
            if (!nid) { this.loadTimer = null; return; }
            const t = this.tiles.get(nid);
            if (t) t.view.webContents.loadURL(t.url).catch(() => { /* reported by did-fail-load */ });
            this.loadTimer = setTimeout(next, LOAD_STAGGER_MS);
        };
        next();
    }

    destroy(id) {
        const t = this.tiles.get(id);
        if (!t) return;
        this.tiles.delete(id);
        this.rects.delete(id);
        try { this.win.contentView.removeChildView(t.view); } catch { /* window closing */ }
        if (!t.view.webContents.isDestroyed()) t.view.webContents.close();
    }

    destroyAll() {
        for (const id of [...this.tiles.keys()]) this.destroy(id);
    }

    // rects: [{id, x, y, w, h}] in window content coordinates. Tiles without a
    // rect are hidden but stay alive.
    layout(rects) {
        this.rects.clear();
        for (const r of rects) {
            this.rects.set(r.id, {
                x: Math.round(r.x), y: Math.round(r.y),
                width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h))
            });
        }
        this.applyLayout();
    }

    applyLayout() {
        for (const [id, t] of this.tiles) {
            const rect = this.rects.get(id);
            if (rect && !this.frozen) {
                t.view.setBounds(rect);
                t.view.setVisible(true);
            } else {
                t.view.setVisible(false);
            }
        }
    }

    setZoom(percent) {
        this.zoom = Math.min(2, Math.max(0.2, percent / 100));
        for (const id of this.tiles.keys()) this.applyZoom(id);
    }

    applyZoom(id) {
        const t = this.tiles.get(id);
        if (!t || t.view.webContents.isDestroyed()) return;
        t.view.webContents.setZoomFactor(id === this.expandedId ? 1 : this.zoom);
    }

    // Expanded tile is shown at 100% zoom; the UI sends a layout with only that tile.
    expand(id) {
        const prev = this.expandedId;
        this.expandedId = id && this.tiles.has(id) ? id : null;
        if (prev) this.applyZoom(prev);
        if (this.expandedId) {
            this.applyZoom(this.expandedId);
            this.tiles.get(this.expandedId).view.webContents.focus();
        }
    }

    nav(id, action) {
        const t = this.tiles.get(id);
        if (!t) return;
        const wc = t.view.webContents;
        const h = wc.navigationHistory;
        switch (action) {
            case 'back': if (h.canGoBack()) h.goBack(); break;
            case 'forward': if (h.canGoForward()) h.goForward(); break;
            case 'reload': wc.reload(); break;
            case 'stop': wc.stop(); break;
            case 'home': wc.loadURL(t.url); break;
            case 'external': shell.openExternal(wc.getURL() || t.url); break;
        }
    }

    // Reload every tile showing this site (hostname without www.).
    reloadHost(host) {
        for (const t of this.tiles.values()) {
            const wc = t.view.webContents;
            if (wc.isDestroyed()) continue;
            let h = '';
            try { h = new URL(wc.getURL() || t.url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
            if (h === host || h.endsWith('.' + host)) wc.reload();
        }
    }

    onFront(tile) {
        if (!this.alive(tile)) return false;
        const norm = (u) => { try { const x = new URL(u); return x.host + x.pathname.replace(/\/$/, ''); } catch { return u; } };
        const cur = norm(tile.view.webContents.getURL());
        return cur === norm(tile.url) || (!!tile.frontUrl && cur === norm(tile.frontUrl));
    }

    // Scheduled update check (instead of blind reloads). For each tile, one tile at a
    // time: fetch only the front page's HTML (conditional request when possible) and
    // reload the tile only if it links to stories never seen before. Tiles in use
    // (expanded, touched in the last 2 min, or navigated away from the front page)
    // are left alone. Sites that refuse the check are backed off exponentially.
    async checkAll(intervalMs) {
        if (this.checking) return;
        this.checking = true;
        try {
            const now = Date.now();
            const due = [...this.tiles.values()].filter(t =>
                t.url !== this.expandedId && now - t.lastInput > IDLE_BEFORE_RELOAD_MS &&
                now >= t.check.nextAt && this.onFront(t));
            for (const t of due) {
                if (!this.alive(t)) continue;
                await this.checkTile(t, intervalMs);
                await new Promise(r => setTimeout(r, CHECK_STAGGER_MS + Math.random() * 1000));
            }
        } finally {
            this.checking = false;
        }
    }

    alive(t) {
        return this.tiles.get(t.url) === t && !!t.view.webContents && !t.view.webContents.isDestroyed();
    }

    async checkTile(t, intervalMs, { seedOnly = false } = {}) {
        if (!this.alive(t)) return;   // tile closed (e.g. region switched) before the timer fired
        const wc = t.view.webContents;
        const c = t.check;
        const r = await probe(tileSession(), t.frontUrl || t.url, { etag: c.etag, lastModified: c.lastModified }, wc);
        if (!this.alive(t)) return;
        const now = Date.now();
        let action = 'none', newCount = 0;

        if (r.kind === 'blocked' || r.kind === 'error') {
            c.failures++;
            c.nextAt = now + Math.min(MAX_BACKOFF_MS, (intervalMs || 5 * 60 * 1000) * 2 ** c.failures);
            if (!seedOnly && now - c.lastReload >= FALLBACK_RELOAD_MS) action = 'reload';
        } else {
            c.failures = 0;
            c.nextAt = 0;
            if (r.etag) c.etag = r.etag;
            if (r.lastModified) c.lastModified = r.lastModified;
            if (r.kind === 'links') {
                if (!c.seen) c.seen = new Set();
                const fresh = c.seen.size ? [...r.links].filter(l => !c.seen.has(l)) : [];
                for (const l of r.links) c.seen.add(l);
                if (c.seen.size > SEEN_CAP) c.seen = new Set(r.links);
                newCount = fresh.length;
                if (newCount > 0 && !seedOnly) action = 'reload';
            } else if (r.kind === 'opaque') {
                // Page builds its content with JavaScript: nothing to compare.
                if (!seedOnly && now - c.lastReload >= FALLBACK_RELOAD_MS) action = 'reload';
            }
        }
        if (action === 'reload' && now - t.lastInput > IDLE_BEFORE_RELOAD_MS && t.url !== this.expandedId) {
            wc.reload();
        } else {
            action = 'none';
        }
        t.state.check = {
            at: now, kind: r.kind, status: r.status || null, detail: r.detail || null,
            newCount, reloaded: action === 'reload', nextAt: c.nextAt || null, via: r.via || null
        };
        this.ui.send('tile:state', t.state);
        if (process.env.NG_PROBE_LOG) console.log('[check]', t.url, JSON.stringify(t.state.check), 'links', r.links ? r.links.size : '-');
    }

    // Reload now, one tile at a time (menu "Reload all tiles", clicking the countdown).
    reloadAll({ force = false } = {}) {
        clearTimeout(this.reloadTimer);
        const now = Date.now();
        const ids = [...this.tiles.keys()].filter(id =>
            force || (id !== this.expandedId && now - this.tiles.get(id).lastInput > IDLE_BEFORE_RELOAD_MS));
        const step = () => {
            const id = ids.shift();
            if (!id) return;
            const t = this.tiles.get(id);
            if (t && !t.view.webContents.isDestroyed()) t.view.webContents.reload();
            this.reloadTimer = setTimeout(step, force ? 300 : RELOAD_STAGGER_MS);
        };
        step();
    }

    // Native views paint over the UI's HTML, so while a dialog is open the UI shows
    // snapshots in place of the tiles and the views are hidden.
    async freeze() {
        const shots = await this.capture([...this.rects.keys()], 'jpeg');
        this.frozen = true;
        this.applyLayout();
        return shots;
    }

    unfreeze() {
        this.frozen = false;
        this.applyLayout();
    }

    // Returns {id: dataURL} of what each tile currently shows.
    async capture(ids, format = 'png') {
        const out = {};
        await Promise.all(ids.map(async id => {
            const t = this.tiles.get(id);
            if (!t || t.view.webContents.isDestroyed()) return;
            try {
                const img = await t.view.webContents.capturePage();
                if (img.isEmpty()) return;
                out[id] = format === 'jpeg'
                    ? 'data:image/jpeg;base64,' + img.toJPEG(80).toString('base64')
                    : img.toDataURL();
            } catch { /* tile navigated or closed meanwhile */ }
        }));
        return out;
    }

    states() {
        return [...this.tiles.values()].map(t => t.state);
    }

    metrics() {
        return [...this.tiles.values()].map(t => ({ id: t.url, pid: t.view.webContents.getOSProcessId() }));
    }
}

module.exports = { TileManager, tileSession, PARTITION };
