// Light check for "has this front page got new stories?" without reloading the tile.
//
// One GET of the page's HTML only (no scripts, images or ads), made from inside the
// tile's page (falls back to the tile session) so it looks exactly like the tile. It is a
// conditional request when we have an ETag / Last-Modified, so cooperative sites
// answer 304 with no body. The HTML's article links are compared with the set seen
// at the last reload: new links = new stories = reload the tile.
'use strict';

const TIMEOUT_MS = 20 * 1000;
const MIN_LINKS = 12;          // fewer article links than this: page is built by JS, can't judge
const BOT_WALL = /verifying (you are|your) (human|device)|just a moment\.\.\.|access denied|attention required|captcha|tollbit|are you a robot/i;

function strip(u) {
    u.hash = '';
    u.search = '';
    return u.href.replace(/\/$/, '');
}

// Article-looking links on the same site (the page's host or its subdomains).
function articleLinks(html, baseUrl) {
    const base = new URL(baseUrl);
    const site = base.hostname.replace(/^www\./, '');
    const out = new Set();
    const re = /<a\b[^>]*?\bhref\s*=\s*["']([^"'#][^"']*)["']/gi;
    let m;
    while ((m = re.exec(html))) {
        let u;
        try { u = new URL(m[1].replace(/&amp;/g, '&'), base); } catch { continue; }
        if (!/^https?:$/.test(u.protocol)) continue;
        const h = u.hostname.replace(/^www\./, '');
        if (h !== site && !h.endsWith('.' + site)) continue;
        const p = u.pathname;
        // Section fronts and utility pages are short; stories have long or numbered paths.
        const segs = p.split('/').filter(Boolean);
        const story = p.length >= 25 && (segs.length >= 2 || /\d{4,}/.test(p) || /-[a-z0-9]+-[a-z0-9]+-/i.test(p));
        if (story) out.add(strip(u));
    }
    return out;
}

const ISOLATED_WORLD = 7301;   // our own JS world in the tile: the site's scripts can't see it

// Fetch from inside the tile's page (isolated world). This is the most browser-like
// request possible: same headers, client hints and cookies as the page itself, so it
// passes bot checks (Times, Sun, Daily Mail, Sky) that a plain fetch from the app fails.
async function fetchInPage(wc, url, headers) {
    const code = `fetch(${JSON.stringify(url)}, { cache: 'no-store', credentials: 'include',
            headers: ${JSON.stringify(headers)} })
        .then(async r => ({ status: r.status, url: r.url, etag: r.headers.get('etag'),
            lastModified: r.headers.get('last-modified'), text: r.status === 200 ? await r.text() : '' }))
        .catch(e => ({ error: String(e) }))`;
    const r = await Promise.race([
        wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code }]),
        new Promise(res => setTimeout(() => res({ error: 'timeout' }), TIMEOUT_MS))
    ]);
    if (!r || r.error) throw new Error(r ? r.error : 'no result');
    return r;
}

async function fetchInSession(ses, url, headers) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
        const res = await ses.fetch(url, { headers, cache: 'no-store', redirect: 'follow', signal: ctrl.signal });
        return {
            status: res.status, url: res.url, etag: res.headers.get('etag'),
            lastModified: res.headers.get('last-modified'), text: res.status === 200 ? await res.text() : ''
        };
    } finally {
        clearTimeout(timer);
    }
}

function classify(r, url, validators) {
    const etag = r.etag || undefined;
    const lastModified = r.lastModified || undefined;
    if (r.status === 304) return { kind: 'not-modified', status: 304, etag: validators.etag, lastModified: validators.lastModified };
    if ([202, 402, 403, 429, 503].includes(r.status)) return { kind: 'blocked', status: r.status };
    if (r.status !== 200) return { kind: 'error', status: r.status };
    const html = r.text;
    const head = html.slice(0, 20000);
    const title = (head.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
    if (html.length < 3000 || BOT_WALL.test(title) || (html.length < 30000 && BOT_WALL.test(head))) {
        return { kind: 'blocked', status: r.status, detail: 'bot check page' };
    }
    const links = articleLinks(html, r.url || url);
    return { kind: links.size < MIN_LINKS ? 'opaque' : 'links', status: r.status, etag, lastModified, links };
}

/**
 * One light check of a front page: a single request for its HTML, conditional when
 * we have validators. Made from inside the tile when possible, else from the session.
 * @param {Electron.Session} ses   tile session (cookies, UA)
 * @param {string} url             front page URL
 * @param {{etag?: string, lastModified?: string}} validators from the last check
 * @param {Electron.WebContents} [wc] the tile showing that page
 * @returns {Promise<{kind: 'not-modified'|'links'|'opaque'|'blocked'|'error', status?: number,
 *          links?: Set<string>, etag?: string, lastModified?: string, detail?: string, via?: string}>}
 */
async function probe(ses, url, validators = {}, wc = null) {
    const headers = { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' };
    if (validators.etag) headers['If-None-Match'] = validators.etag;
    if (validators.lastModified) headers['If-Modified-Since'] = validators.lastModified;
    let first = null;
    if (wc && !wc.isDestroyed()) {
        try {
            first = { ...classify(await fetchInPage(wc, url, headers), url, validators), via: 'page' };
            if (first.kind !== 'blocked' && first.kind !== 'error') return first;
        } catch (err) {
            first = { kind: 'error', detail: err.message, via: 'page' };
        }
    }
    try {
        const second = { ...classify(await fetchInSession(ses, url, headers), url, validators), via: 'session' };
        // Prefer the in-page answer when both failed: it is what the tile itself would see.
        return (first && (second.kind === 'blocked' || second.kind === 'error')) ? first : second;
    } catch (err) {
        return first || { kind: 'error', detail: err.name === 'AbortError' ? 'timeout' : err.message, via: 'session' };
    }
}

module.exports = { probe, articleLinks, MIN_LINKS };
