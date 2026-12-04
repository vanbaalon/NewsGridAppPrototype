/* NewsGrid desktop: grid UI.
 *
 * This page draws the toolbar, the tile frames (header strip + empty body) and the
 * dialogs. The live pages are native views owned by the main process; after every
 * layout change this page measures each .tile-body and sends the rects over
 * (window.ng.layout), and the main process puts the views exactly there.
 * Native views paint above HTML, so while a dialog is open the tiles are "frozen":
 * the views are hidden and a snapshot is shown in each tile body instead.
 */
(function () {
    'use strict';
    const ng = window.ng;
    const $ = (id) => document.getElementById(id);
    const REGIONS = ['uk', 'us', 'ca'];

    let settings = null;       // mirror of main's settings.json
    let sources = null;        // sources.json
    const tileState = new Map(); // url -> {title, favicon, loading, error, url, canGoBack, ...}
    let shown = [];            // urls currently in the grid (visible and within rows x cols)
    let expanded = null;       // url of the full-window tile, or null
    let frozen = 0;            // nesting count of open dialogs
    let refreshAt = 0;

    // ------------------------------------------------------------ helpers
    const regionData = () => settings.regions[settings.region];
    const items = () => regionData().items;

    function hostOf(url) {
        try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
    }
    function iconFor(url) {
        const st = tileState.get(url);
        if (st && st.favicon && /^(https:|data:image\/)/.test(st.favicon)) return st.favicon;
        return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(url))}&sz=32`;
    }
    function svg(name) {
        const paths = {
            reload: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
            expand: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
            shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
            shieldOff: '<path d="M19.69 14a6.9 6.9 0 0 0 .31-2V5l-8-3-3.16 1.18"/><path d="M4.73 4.73 4 5v7c0 6 8 10 8 10a20.29 20.29 0 0 0 5.62-4.38"/><line x1="1" y1="1" x2="23" y2="23"/>',
            hide: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'
        };
        return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
    }
    function el(tag, props = {}, children = []) {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (k === 'class') e.className = v;
            else if (k === 'html') e.innerHTML = v;
            else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
            else if (k === 'text') e.textContent = v;
            else e.setAttribute(k, v);
        }
        for (const c of children) e.append(c);
        return e;
    }

    function save(patch) {
        Object.assign(settings, patch);
        return ng.updateSettings(patch);
    }
    function saveItems() {
        return ng.updateSettings({ regions: { [settings.region]: regionData() } });
    }

    // ------------------------------------------------------------ grid geometry
    // Pick the column count (within max rows/cols) whose tiles come closest to a
    // 4:3 shape for the current window. Returns {cols, rows, capacity}.
    function gridShape(n) {
        const g = $('grid');
        const W = g.clientWidth, H = g.clientHeight;
        const maxC = Math.max(1, settings.maxColumns), maxR = Math.max(1, settings.maxRows);
        if (n === 0) return { cols: 1, rows: 1, capacity: 0 };
        let best = null;
        for (let cols = 1; cols <= Math.min(maxC, n); cols++) {
            const rows = Math.ceil(n / cols);
            if (rows > maxR) continue;
            const aspect = (W / cols) / (H / rows);
            const score = Math.abs(Math.log(aspect / (4 / 3))) + (cols * rows - n) * 0.05;
            if (!best || score < best.score) best = { cols, rows, score };
        }
        if (!best) return { cols: maxC, rows: maxR, capacity: maxC * maxR };
        return { cols: best.cols, rows: best.rows, capacity: n };
    }

    // ------------------------------------------------------------ rendering
    function render() {
        const visible = items().filter(i => !i.hidden).map(i => i.url);
        const shape = gridShape(visible.length);
        shown = visible.slice(0, shape.capacity);
        if (expanded && !shown.includes(expanded)) expanded = null;

        renderRegions();
        renderSources();
        renderGrid(shape);
        $('scaleLabel').textContent = settings.scale + '%';
        ng.syncTiles(shown).then(states => { states.forEach(applyState); sendLayout(); });
        sendLayout();
    }

    function renderRegions() {
        for (const a of document.querySelectorAll('#regions a')) {
            a.classList.toggle('highlight', a.dataset.region === settings.region);
        }
    }

    function renderSources() {
        const box = $('sources');
        box.textContent = '';
        for (const item of items()) {
            const overflow = !item.hidden && !shown.includes(item.url);
            const chip = el('div', {
                class: 'component' + (item.hidden ? ' is-hidden' : '') + (overflow ? ' is-overflow' : ''),
                title: hostOf(item.url) + (item.hidden ? ' (hidden: click to show)'
                    : overflow ? ' (grid is full: raise max rows/columns in Settings, or hide another site)'
                        : ' (click to hide, drag to reorder)'),
                draggable: 'true',
                onclick: () => toggleHidden(item.url)
            }, [
                el('img', { src: iconFor(item.url), alt: '' }),
                el('span', {
                    class: 'component-remove', text: '✕', title: 'Remove ' + hostOf(item.url),
                    onclick: (e) => { e.stopPropagation(); removeItem(item.url); }
                })
            ]);
            makeDraggable(chip, item.url);
            box.append(chip);
        }
    }

    function renderGrid(shape) {
        const grid = $('grid');
        grid.textContent = '';
        grid.style.gridTemplateColumns = `repeat(${shape.cols}, minmax(0, 1fr))`;
        grid.style.gridTemplateRows = `repeat(${shape.rows}, minmax(0, 1fr))`;
        if (!shown.length) {
            grid.append(el('div', { class: 'grid-empty', html:
                'No sites are shown.<br>Click a site icon in the toolbar to show it, or use <b>Add URL</b>.' }));
            return;
        }
        for (const url of shown) {
            const head = el('div', { class: 'tile-head', draggable: 'true', title: 'Drag to reorder · double-click to expand' }, [
                el('img', { src: iconFor(url), alt: '' }),
                el('span', { class: 'tile-title', text: hostOf(url) }),
                el('span', { class: 'tile-age' }),
                adButton(url),
                el('button', { class: 'tb-icon', title: 'Reload', html: svg('reload'), onclick: () => ng.nav(url, 'reload') }),
                el('button', { class: 'tb-icon', title: 'Expand (double-click the header)', html: svg('expand'), onclick: () => expand(url) }),
                el('button', { class: 'tb-icon', title: 'Hide this site', html: svg('hide'), onclick: () => toggleHidden(url) })
            ]);
            head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) expand(url); });
            makeDraggable(head, url);
            const tile = el('section', { class: 'tile loading', 'data-url': url }, [
                head, el('div', { class: 'tile-body' }, [el('div', { class: 'tile-msg', text: 'Loading ' + hostOf(url) + '…' })])
            ]);
            grid.append(tile);
            const st = tileState.get(url);
            if (st) applyState(st);
        }
    }

    // Per-site ad blocking switch. Some sites (The Sun) break or nag with a blocker.
    function adsAllowed(url) { return (settings.allowAds || []).includes(hostOf(url)); }
    function adButton(url) {
        const allowed = adsAllowed(url);
        const b = el('button', {
            class: 'tb-icon' + (allowed ? ' ads-allowed' : ''),
            html: svg(allowed ? 'shieldOff' : 'shield'),
            title: !settings.adblock ? 'Ad blocking is off for all sites (Settings)'
                : allowed ? 'Ads are allowed on ' + hostOf(url) + '. Click to block them again.'
                    : 'Ads are blocked. Click to allow ads on ' + hostOf(url) + ' (for sites that break or complain).',
            onclick: async () => {
                settings.allowAds = await ng.allowAds(hostOf(url), !adsAllowed(url));
                render();
            }
        });
        if (!settings.adblock) b.disabled = true;
        return b;
    }

    function tileEl(url) {
        return [...document.querySelectorAll('#grid .tile')].find(t => t.dataset.url === url) || null;
    }

    function applyState(st) {
        tileState.set(st.id, Object.assign(tileState.get(st.id) || {}, st));
        const t = tileEl(st.id);
        if (t) {
            t.classList.toggle('loading', !!st.loading);
            const titleEl = t.querySelector('.tile-title');
            if (st.title) titleEl.textContent = st.title;
            titleEl.title = (st.title || hostOf(st.id)) + (st.check ? '\n' + describeCheck(st.check) : '');
            const age = t.querySelector('.tile-age');
            if (st.loadedAt) {
                age.textContent = '↻ ' + hhmm(st.loadedAt);
                age.title = `Page loaded at ${hhmm(st.loadedAt)}` + (st.check ? '\n' + describeCheck(st.check) : '');
                age.classList.toggle('fresh', Date.now() - st.loadedAt < 2 * 60 * 1000);
            }
            if (st.favicon && /^(https:|data:image\/)/.test(st.favicon)) t.querySelector('.tile-head img').src = st.favicon;
            const msg = t.querySelector('.tile-msg');
            if (msg) msg.textContent = st.error ? `Could not load ${hostOf(st.id)}: ${st.error}` : (st.loading ? `Loading ${hostOf(st.id)}…` : '');
        }
        if (expanded === st.id) {
            $('stageUrl').textContent = st.url || st.id;
            document.querySelector('[data-nav=back]').disabled = !st.canGoBack;
            document.querySelector('[data-nav=forward]').disabled = !st.canGoForward;
        }
    }

    // Tooltip text for the last update check of a tile (see TileManager.checkTile).
    function hhmm(ms) { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    function describeCheck(c) {
        let msg = `Checked for new stories at ${hhmm(c.at)}: `;
        if (c.kind === 'not-modified') msg += 'the site says nothing changed.';
        else if (c.kind === 'links') msg += c.newCount ? `${c.newCount} new, tile reloaded.` : 'no new stories.';
        else if (c.kind === 'opaque') msg += c.reloaded ? 'page can\'t be checked, reloaded (at most every 30 min).'
            : 'page can\'t be checked, so it reloads at most every 30 min.';
        else msg += `the site refused the check (${c.status || c.detail || 'error'}).` +
            (c.nextAt ? ` Next check after ${hhmm(c.nextAt)}.` : '') + (c.reloaded ? ' Tile reloaded.' : '');
        return msg;
    }

    // Measure placeholders and hand the rects to the main process.
    let layoutRaf = 0;
    function sendLayout() {
        cancelAnimationFrame(layoutRaf);
        layoutRaf = requestAnimationFrame(() => {
            if (expanded) {
                const r = $('stageBody').getBoundingClientRect();
                ng.layout([{ id: expanded, x: r.left, y: r.top, w: r.width, h: r.height }]);
                return;
            }
            const rects = [];
            for (const t of document.querySelectorAll('#grid .tile')) {
                const r = t.querySelector('.tile-body').getBoundingClientRect();
                rects.push({ id: t.dataset.url, x: r.left, y: r.top, w: r.width, h: r.height });
            }
            ng.layout(rects);
        });
    }

    // ------------------------------------------------------------ actions
    function setRegion(region) {
        if (!REGIONS.includes(region) || region === settings.region) return;
        expanded = null;
        showStage(false);
        save({ region });
        render();
    }

    function toggleHidden(url) {
        const it = items().find(i => i.url === url);
        if (!it) return;
        it.hidden = !it.hidden;
        if (it.hidden && expanded === url) collapse();
        saveItems();
        render();
    }

    function removeItem(url) {
        const list = items();
        const i = list.findIndex(x => x.url === url);
        if (i < 0) return;
        list.splice(i, 1);
        if (expanded === url) collapse();
        saveItems();
        render();
    }

    function moveItem(url, beforeUrl) {
        if (url === beforeUrl) return;
        const list = items();
        const from = list.findIndex(x => x.url === url);
        if (from < 0) return;
        const [it] = list.splice(from, 1);
        const to = beforeUrl ? list.findIndex(x => x.url === beforeUrl) : -1;
        list.splice(to < 0 ? list.length : to, 0, it);
        saveItems();
        render();
    }

    function makeDraggable(node, url) {
        node.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/x-ng-url', url);
            e.dataTransfer.effectAllowed = 'move';
        });
        node.addEventListener('dragover', (e) => {
            if (!e.dataTransfer.types.includes('text/x-ng-url')) return;
            e.preventDefault();
            node.classList.add('drag-over');
        });
        node.addEventListener('dragleave', () => node.classList.remove('drag-over'));
        node.addEventListener('drop', (e) => {
            e.preventDefault();
            node.classList.remove('drag-over');
            const from = e.dataTransfer.getData('text/x-ng-url');
            if (from) moveItem(from, url);
        });
    }

    function setScale(v) {
        const scale = Math.max(20, Math.min(150, v));
        if (scale === settings.scale) return;
        save({ scale });
        $('scaleLabel').textContent = scale + '%';
    }

    // ------------------------------------------------------------ expand
    function showStage(on) {
        $('grid').hidden = on;
        $('stage').hidden = !on;
    }

    function expand(url) {
        if (!shown.includes(url) || frozen) return;
        expanded = url;
        showStage(true);
        ng.expand(url);
        const st = tileState.get(url);
        if (st) applyState(st);
        sendLayout();
    }

    function collapse() {
        if (!expanded) return;
        expanded = null;
        ng.expand(null);
        showStage(false);
        sendLayout();
    }

    // ------------------------------------------------------------ dialogs (freeze tiles)
    async function openDialog(dlg) {
        if (dlg.open) return;
        frozen++;
        try {
            const shots = await ng.freeze();
            const paint = (body, url) => { if (shots[url]) body.style.backgroundImage = `url("${shots[url]}")`; };
            for (const t of document.querySelectorAll('#grid .tile')) paint(t.querySelector('.tile-body'), t.dataset.url);
            if (expanded) paint($('stageBody'), expanded);
        } catch { /* show the dialog anyway */ }
        dlg.showModal();
    }

    function onDialogClosed() {
        frozen = Math.max(0, frozen - 1);
        if (frozen) return;
        for (const b of document.querySelectorAll('.tile-body, #stageBody')) b.style.backgroundImage = '';
        ng.unfreeze();
        sendLayout();
    }

    function normaliseUrl(input) {
        let s = (input || '').trim();
        if (!s) throw new Error('Enter an address.');
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
        let u;
        try { u = new URL(s); } catch { throw new Error('That does not look like a web address.'); }
        if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https addresses are supported.');
        if (!u.hostname.includes('.')) throw new Error('That does not look like a web address.');
        return u.href;
    }

    function setupDialogs() {
        for (const dlg of document.querySelectorAll('dialog')) {
            dlg.addEventListener('close', onDialogClosed);
            dlg.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dlg.close()));
        }

        // Add URL
        const addDlg = $('addUrlDialog');
        $('addUrlButton').addEventListener('click', openAdd);
        $('addUrlForm').addEventListener('submit', (e) => {
            e.preventDefault();
            let url;
            try { url = normaliseUrl($('addUrlInput').value); } catch (err) { $('addUrlError').textContent = err.message; return; }
            const list = items();
            const existing = list.findIndex(i => i.url === url);
            if (existing >= 0) list.splice(existing, 1);
            list.unshift({ url, hidden: false, custom: true });
            saveItems();
            addDlg.close();
            render();
        });

        // Settings
        const setDlg = $('settingsDialog');
        $('settingsButton').addEventListener('click', openSettings);
        $('settingsForm').addEventListener('submit', (e) => {
            e.preventDefault();
            const int = (id, lo, hi, dflt) => Math.max(lo, Math.min(hi, parseInt($(id).value, 10) || dflt));
            const patch = {
                maxRows: int('setRows', 1, 8, 3),
                maxColumns: int('setCols', 1, 8, 4),
                refreshMinutes: int('setRefresh', 1, 120, 5)
            };
            const adblock = $('setAdblock').checked;
            save(patch);
            if (adblock !== settings.adblock) { settings.adblock = adblock; ng.setAdblock(adblock); }
            setDlg.close();
            resetCountdown();
            render();
        });
        $('resetRegionButton').addEventListener('click', async () => {
            settings = await ng.resetRegion(settings.region);
            setDlg.close();
            render();
        });
    }

    function openAdd() {
        $('addUrlInput').value = '';
        $('addUrlError').textContent = '';
        openDialog($('addUrlDialog')).then(() => $('addUrlInput').focus());
    }

    function openSettings() {
        $('setRows').value = settings.maxRows;
        $('setCols').value = settings.maxColumns;
        $('setRefresh').value = settings.refreshMinutes;
        $('setAdblock').checked = !!settings.adblock;
        openDialog($('settingsDialog'));
    }

    // ------------------------------------------------------------ refresh countdown
    function resetCountdown() { refreshAt = Date.now() + settings.refreshMinutes * 60 * 1000; }

    function tick() {
        let left = Math.max(0, refreshAt - Date.now());
        if (left === 0) {
            if (!frozen) ng.checkAll();
            resetCountdown();
            left = refreshAt - Date.now();
        }
        for (const a of document.querySelectorAll('.tile-age.fresh')) {
            const st = tileState.get(a.closest('.tile').dataset.url);
            if (!st || Date.now() - st.loadedAt >= 2 * 60 * 1000) a.classList.remove('fresh');
        }
        const s = Math.ceil(left / 1000);
        $('countdown').textContent = `⟳ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    // ------------------------------------------------------------ commands
    function command(name) {
        if (name.startsWith('region:')) return setRegion(name.slice(7));
        switch (name) {
            case 'add-url': return openAdd();
            case 'settings': return openSettings();
            case 'scale-up': return setScale(settings.scale + 5);
            case 'scale-down': return setScale(settings.scale - 5);
            case 'collapse': return collapse();
        }
    }

    function setupToolbar() {
        for (const a of document.querySelectorAll('#regions a')) {
            a.addEventListener('click', (e) => { e.preventDefault(); setRegion(a.dataset.region); });
        }
        $('scaleUp').addEventListener('click', () => setScale(settings.scale + 5));
        $('scaleDown').addEventListener('click', () => setScale(settings.scale - 5));
        $('countdown').addEventListener('click', () => { ng.checkAll(); resetCountdown(); });
        $('composeButton').addEventListener('click', () => ng.openCompose());
        $('collapseButton').addEventListener('click', collapse);
        for (const b of document.querySelectorAll('[data-nav]')) {
            b.addEventListener('click', () => expanded && ng.nav(expanded, b.dataset.nav));
        }
        $('updateButton').addEventListener('click', () => ng.updateAction());

        // Plain-key shortcuts from the webapp; only when the toolbar/grid has focus,
        // never while typing in a dialog.
        document.addEventListener('keydown', (e) => {
            if (frozen || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.target.closest && e.target.closest('input, textarea, dialog')) return;
            if (e.key === '+' || e.key === '=') setScale(settings.scale + 5);
            else if (e.key === '-') setScale(settings.scale - 5);
            else if (e.key === 'x') setRegion(REGIONS[(REGIONS.indexOf(settings.region) + 1) % REGIONS.length]);
            else if (e.key === 'Escape') collapse();
        });
    }

    // ------------------------------------------------------------ start
    async function init() {
        const state = await ng.getState();
        settings = state.settings;
        sources = state.sources;
        state.tiles.forEach(st => tileState.set(st.id, st));
        $('appVersion').textContent = 'v' + state.version;
        $('appVersion').title = `NewsGrid ${state.version}`;
        $('versionNote').textContent = `NewsGrid ${state.version} · sources v${sources.storageVersion}`;

        setupToolbar();
        setupDialogs();
        ng.onTileState(applyState);
        ng.onExpandRequest((url) => { if (!frozen) expand(url); });
        ng.onCollapseRequest(() => collapse());
        ng.onCommand(command);
        ng.onUpdateStatus((u) => {
            const b = $('updateButton');
            if (u.state === 'downloading') { b.hidden = true; return; }
            b.hidden = false;
            b.textContent = u.state === 'ready' ? `Restart to update to ${u.version}` : `Update ${u.version} available`;
        });

        new ResizeObserver(() => {
            // The grid shape depends on the window size, so re-render when it changes a lot.
            if (expanded) { sendLayout(); return; }
            const visible = items().filter(i => !i.hidden).length;
            const shape = gridShape(visible);
            const g = $('grid');
            if (g.style.gridTemplateColumns !== `repeat(${shape.cols}, minmax(0, 1fr))` ||
                Math.min(visible, shape.capacity) !== shown.length) render();
            else sendLayout();
        }).observe(document.body);
        window.addEventListener('resize', sendLayout);

        render();
        resetCountdown();
        tick();
        setInterval(tick, 1000);
    }

    init();
})();
