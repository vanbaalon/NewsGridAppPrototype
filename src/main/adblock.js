// Ad and tracker blocking for the tile session (Ghostery's prebuilt lists).
// Fewer ads means much less memory and CPU with a dozen news sites open.
// The compiled engine is cached in userData and rebuilt from fresh lists weekly.
// Sites on the allow list (settings.allowAds) are exempted with exception rules, so
// they keep the same session and cookies as the other tiles.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let blocker = null;
let loading = null;
let enabledIn = null;
let allowed = new Set();   // hostnames whose pages are left alone (applied rules)
let wanted = new Set();    // hostnames the user wants allowed

// Two exception rules per site: let every request made by its pages through, and
// don't hide elements on it. Sites like The Sun break or nag when ads are blocked.
const rulesFor = (h) => [`@@*$domain=${h}`, `@@||${h}^$elemhide`];

function applyAllowList() {
    if (!blocker) return;
    const added = [...wanted].filter(h => !allowed.has(h)).flatMap(rulesFor);
    const removed = [...allowed].filter(h => !wanted.has(h)).flatMap(rulesFor);
    if (added.length || removed.length) blocker.updateFromDiff({ added, removed });
    allowed = new Set(wanted);
}

// hosts: hostnames without "www.", e.g. ['thesun.co.uk']
function setAllowList(hosts) {
    wanted = new Set((hosts || []).filter(h => /^[a-z0-9.-]+$/i.test(h)));
    applyAllowList();
}

function cachePath() {
    return path.join(app.getPath('userData'), 'adblock-engine.bin');
}

async function getBlocker() {
    if (blocker) return blocker;
    if (loading) return loading;
    const file = cachePath();
    try {
        if (Date.now() - fs.statSync(file).mtimeMs > MAX_AGE_MS) fs.unlinkSync(file);
    } catch { /* no cache yet */ }
    loading = ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
        path: file,
        read: p => fs.promises.readFile(p),
        write: (p, buf) => fs.promises.writeFile(p, buf)
    }).then(b => { blocker = b; applyAllowList(); return b; }).finally(() => { loading = null; });
    return loading;
}

async function setEnabled(ses, on) {
    try {
        if (on && enabledIn !== ses) {
            const b = await getBlocker();
            b.enableBlockingInSession(ses);
            enabledIn = ses;
        } else if (!on && enabledIn === ses && blocker) {
            blocker.disableBlockingInSession(ses);
            enabledIn = null;
        }
    } catch (err) {
        // Offline on first run, etc.: carry on without blocking.
        console.warn('[adblock]', err.message);
    }
    return enabledIn === ses;
}

module.exports = { setEnabled, setAllowList };
