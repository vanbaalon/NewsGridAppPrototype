// User settings: a small JSON file in userData (no electron-store dependency).
// Per region: the ordered tile list {url, hidden}, including URLs the user added.
// When sources.json gets a new storageVersion (bumped in webapp/sources_config.php),
// that region's list is reset to the new defaults, as in the webapp.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const SOURCES = require('../shared/sources.json');

// Live tiles are heavy (a full browser page each), so by default at most this many
// are shown per region; the rest start hidden and can be switched on in the toolbar.
const DEFAULT_VISIBLE = 9;

const DEFAULTS = {
    schema: 1,
    region: 'uk',
    scale: 60,          // tile zoom in percent
    maxRows: 3,
    maxColumns: 4,
    adblock: true,
    // Sites where ads are not blocked (hostname without www.). The Sun breaks with
    // an ad blocker, so it starts on the list; users toggle sites from the tile header.
    allowAds: ['thesun.co.uk'],
    refreshMinutes: 5,
    regions: {},
    bounds: null
};

function regionDefaults(region) {
    const r = SOURCES.regions[region];
    const visible = Math.min(r.fixedGroupSize, DEFAULT_VISIBLE);
    return {
        storageVersion: SOURCES.storageVersion,
        items: r.sources.map((s, i) => ({ url: s.url, hidden: i >= visible }))
    };
}

let file = null;
let data = null;
let saveTimer = null;

function load() {
    file = path.join(app.getPath('userData'), 'settings.json');
    let stored = {};
    try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run or corrupt */ }
    data = { ...DEFAULTS, ...stored, regions: { ...(stored.regions || {}) } };
    for (const region of Object.keys(SOURCES.regions)) {
        const r = data.regions[region];
        if (!r || r.storageVersion !== SOURCES.storageVersion || !Array.isArray(r.items)) {
            data.regions[region] = regionDefaults(region);
        }
    }
    if (!SOURCES.regions[data.region]) data.region = 'uk';
    return data;
}

function get() { return data; }

// Shallow merge of top-level keys; `regions` entries are replaced per region.
function update(patch) {
    for (const [k, v] of Object.entries(patch || {})) {
        if (k === 'regions') Object.assign(data.regions, v);
        else if (k in DEFAULTS) data[k] = v;
    }
    scheduleSave();
    return data;
}

function resetRegion(region) {
    if (SOURCES.regions[region]) data.regions[region] = regionDefaults(region);
    scheduleSave();
    return data;
}

function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
}

function saveNow() {
    clearTimeout(saveTimer);
    if (!file || !data) return;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
}

module.exports = { load, get, update, resetRegion, saveNow, SOURCES };
