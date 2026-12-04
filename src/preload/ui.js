// Bridge for the grid UI. Tiles get no preload; Composite image doesn't use it.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('ng', {
    platform: process.platform,
    // settings + sources
    getState: () => ipcRenderer.invoke('state:get'),
    updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
    resetRegion: (region) => ipcRenderer.invoke('settings:reset-region', region),
    // tiles
    syncTiles: (urls) => ipcRenderer.invoke('tiles:sync', urls),
    layout: (rects) => ipcRenderer.send('tiles:layout', rects),
    setZoom: (percent) => ipcRenderer.send('tiles:zoom', percent),
    expand: (id) => ipcRenderer.send('tiles:expand', id),
    nav: (id, action) => ipcRenderer.send('tiles:nav', id, action),
    reloadAll: () => ipcRenderer.send('tiles:reload-all'),
    checkAll: () => ipcRenderer.send('tiles:check'),
    freeze: () => ipcRenderer.invoke('tiles:freeze'),
    unfreeze: () => ipcRenderer.send('tiles:unfreeze'),
    setAdblock: (on) => ipcRenderer.invoke('adblock:set', !!on),
    allowAds: (host, allow) => ipcRenderer.invoke('adblock:allow', host, !!allow),
    openCompose: () => ipcRenderer.send('compose:open'),
    openExternal: (url) => ipcRenderer.send('open-external', url),
    updateAction: () => ipcRenderer.send('update:act'),
    // events from main
    onTileState: on('tile:state'),
    onExpandRequest: on('tile:expand-request'),
    onCollapseRequest: on('tile:collapse-request'),
    onCommand: on('command'),
    onUpdateStatus: on('update:status')
});
