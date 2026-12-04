/* NewsGrid · Composed Image
 * Fully client-side composer using Canvas 2D.
 * No image data ever leaves the browser.
 *
 * State model
 * -----------
 *  S = {
 *      width, height,                       // export size in px
 *      bg,                                  // background color
 *      outerBorderWidth, outerBorderColor,  // overall frame border
 *      defaultSlotBorderWidth, defaultSlotBorderColor,
 *      gap,                                 // gap between slots in export-px
 *      numSlots,                            // 2..9
 *      templateId,                          // current template
 *      slots: Slot[]                        // one per template cell
 *  }
 *  Slot = {
 *      img: HTMLImageElement | null,        // decoded source image
 *      name: string,                        // file name (for chip label)
 *      scale: number,                       // 1.0 = "cover" baseline
 *      offsetX, offsetY,                    // in fraction of slot dims (-1..1 sensible)
 *      fit: "cover" | "contain",
 *      borderWidth: number | null,          // null → use defaultSlotBorderWidth
 *      borderColor: string | null
 *  }
 *
 * Templates are pure data: arrays of normalised rects { x, y, w, h } in [0,1].
 * The renderer translates them to pixel rects, factoring in gap and outer border.
 */
(function () {
    'use strict';

    // ---------------------------------------------------------------------
    // Template registry — extensible. Add new layouts by pushing entries.
    // Each rect is { x, y, w, h } in [0,1], slots will be laid out in order.
    // ---------------------------------------------------------------------
    // Templates are defined in compose.templates.js (loaded before this file).
    // Edit that file to add or change layouts — no changes needed here.
    const TEMPLATES = window.NG_TEMPLATES;

    function templatesFor(n) { return TEMPLATES.filter(t => t.n === n); }

    // Default template per slot count — also defined in compose.templates.js.
    const DEFAULT_TEMPLATE = window.NG_DEFAULT_TEMPLATE;

    // ---------------------------------------------------------------------
    // Validation rules — consistent with typical NewsGrid limits.
    // ---------------------------------------------------------------------
    const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
    const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    const MAX_SLOTS = 12;
    const HANDLE_SIZE = 14; // canvas-px side length of corner scale handles
    const HANDLE_HIT  = 22; // enlarged hit-test area for easier clicking

    function makeSlot() {
        return {
            img: null, name: '',
            scale: 1.0, offsetX: 0, offsetY: 0,
            fit: 'cover',
            borderWidth: null, borderColor: null,
        };
    }

    // Global state
    const S = {
        width: 1000, height: 563,
        bg: '#ffffff',
        outerBorderWidth: 0, outerBorderColor: '#ffffff',
        defaultSlotBorderWidth: 0, defaultSlotBorderColor: '#ffffff',
        gap: 10,
        numSlots: 2,
        templateId: DEFAULT_TEMPLATE[2],
        slots: Array.from({ length: 2 }, makeSlot),
        selectedSlot: -1,
    };

    // ---------------------------------------------------------------------
    // DOM refs
    // ---------------------------------------------------------------------
    const $ = (id) => document.getElementById(id);
    const editor = $('editorCanvas');
    const preview = $('previewCanvas');
    const ectx = editor.getContext('2d');
    const pctx = preview.getContext('2d');

    // ---------------------------------------------------------------------
    // Layout calculation — single source of truth used by both preview/export.
    // Returns array of pixel rects { x, y, w, h } in canvas-space.
    // ---------------------------------------------------------------------
    function computeLayout(W, H) {
        const tpl = TEMPLATES.find(t => t.id === S.templateId);
        if (!tpl) return [];
        const ob = S.outerBorderWidth;
        const gap = S.gap;
        // interior box (after outer border)
        const innerX = ob, innerY = ob;
        const innerW = Math.max(1, W - 2 * ob);
        const innerH = Math.max(1, H - 2 * ob);
        // Determine number of "columns" and "rows" implied by template rects
        // by collecting unique x/w edges → assign gap proportionally
        // Simpler robust approach: convert each rect to px, then shrink by gap/2 on each side
        // unless rect touches the inner edge.
        return tpl.rects.map(r => {
            const x = innerX + r.x * innerW;
            const y = innerY + r.y * innerH;
            const w = r.w * innerW;
            const h = r.h * innerH;
            const leftEdge   = Math.abs(r.x) < 1e-6;
            const topEdge    = Math.abs(r.y) < 1e-6;
            const rightEdge  = Math.abs(r.x + r.w - 1) < 1e-6;
            const bottomEdge = Math.abs(r.y + r.h - 1) < 1e-6;
            const gx0 = leftEdge   ? 0 : gap / 2;
            const gy0 = topEdge    ? 0 : gap / 2;
            const gx1 = rightEdge  ? 0 : gap / 2;
            const gy1 = bottomEdge ? 0 : gap / 2;
            return {
                x: x + gx0,
                y: y + gy0,
                w: Math.max(1, w - gx0 - gx1),
                h: Math.max(1, h - gy0 - gy1),
            };
        });
    }

    // ---------------------------------------------------------------------
    // Image draw params — shared by drawSlot and computeGaps.
    // Returns { drawW, drawH, cx, cy } in canvas-px.
    // ---------------------------------------------------------------------
    function getImageDrawParams(slot, ix, iy, iw, ih) {
        const img = slot.img;
        const naturalW = img.naturalWidth, naturalH = img.naturalHeight;
        const slotAspect = iw / ih;
        const imgAspect = naturalW / naturalH;
        let baseScale;
        if (slot.fit === 'cover') {
            baseScale = (imgAspect > slotAspect) ? (ih / naturalH) : (iw / naturalW);
        } else {
            baseScale = (imgAspect > slotAspect) ? (iw / naturalW) : (ih / naturalH);
        }
        const s = baseScale * slot.scale;
        const drawW = naturalW * s;
        const drawH = naturalH * s;
        const cx = ix + iw / 2 + slot.offsetX * iw;
        const cy = iy + ih / 2 + slot.offsetY * ih;
        return { drawW, drawH, cx, cy };
    }

    // ---------------------------------------------------------------------
    // Gap detection — pure function, works with any W×H (testable).
    // Returns array of slots that have exposed edges (cover mode only).
    // Each entry: { idx, rect, ix, iy, iw, ih, imgL, imgT, imgR, imgB,
    //               hasLeft, hasTop, hasRight, hasBottom }
    // ---------------------------------------------------------------------
    const GAP_EPS = 0.5; // sub-pixel tolerance

    function computeGaps(W, H) {
        const tpl = TEMPLATES.find(t => t.id === S.templateId);
        if (!tpl) return [];
        const rects = computeLayout(W, H);
        const result = [];
        for (let i = 0; i < tpl.rects.length; i++) {
            const slot = S.slots[i];
            if (!slot.img || !slot.img.complete || slot.img.naturalWidth === 0) continue;
            if (slot.fit !== 'cover') continue; // contain: gaps are intentional
            const rect = rects[i];
            const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
            const ix = rect.x + bw;
            const iy = rect.y + bw;
            const iw = Math.max(1, rect.w - 2 * bw);
            const ih = Math.max(1, rect.h - 2 * bw);
            const { drawW, drawH, cx, cy } = getImageDrawParams(slot, ix, iy, iw, ih);
            const imgL = cx - drawW / 2;
            const imgT = cy - drawH / 2;
            const imgR = cx + drawW / 2;
            const imgB = cy + drawH / 2;
            const hasLeft   = imgL > ix + GAP_EPS;
            const hasTop    = imgT > iy + GAP_EPS;
            const hasRight  = imgR < ix + iw - GAP_EPS;
            const hasBottom = imgB < iy + ih - GAP_EPS;
            if (hasLeft || hasTop || hasRight || hasBottom) {
                result.push({ idx: i, rect, ix, iy, iw, ih,
                              imgL, imgT, imgR, imgB,
                              hasLeft, hasTop, hasRight, hasBottom });
            }
        }
        return result;
    }

    // Draw red semi-transparent overlay on exposed edges (editor canvas only).
    function renderGapOverlay(ctx, W, H) {
        const gaps = computeGaps(W, H);
        for (const g of gaps) {
            ctx.save();
            ctx.fillStyle = 'rgba(220, 38, 38, 0.42)';
            // Left band
            if (g.hasLeft) {
                const rw = Math.max(0, Math.min(g.imgL, g.ix + g.iw) - g.ix);
                if (rw > 0) ctx.fillRect(g.ix, g.iy, rw, g.ih);
            }
            // Right band
            if (g.hasRight) {
                const lx = Math.max(g.imgR, g.ix);
                const rw = Math.max(0, g.ix + g.iw - lx);
                if (rw > 0) ctx.fillRect(lx, g.iy, rw, g.ih);
            }
            // Top band
            if (g.hasTop) {
                const rh = Math.max(0, Math.min(g.imgT, g.iy + g.ih) - g.iy);
                if (rh > 0) ctx.fillRect(g.ix, g.iy, g.iw, rh);
            }
            // Bottom band
            if (g.hasBottom) {
                const ty = Math.max(g.imgB, g.iy);
                const rh = Math.max(0, g.iy + g.ih - ty);
                if (rh > 0) ctx.fillRect(g.ix, ty, g.iw, rh);
            }
            ctx.restore();
        }
        return gaps;
    }

    function updateGapWarning(gaps) {
        const el = $('gapWarning');
        if (!el) return;
        if (gaps.length === 0) {
            el.style.display = 'none';
        } else {
            el.style.display = 'flex';
        }
    }

    // ---------------------------------------------------------------------
    // Render — composition rendering. Used for editor, preview & export.
    // outlineSelected: highlight selected slot (editor only).
    // ---------------------------------------------------------------------
    function render(ctx, canvas, opts = {}) {
        const W = canvas.width, H = canvas.height;
        ctx.save();
        ctx.fillStyle = S.bg;
        ctx.fillRect(0, 0, W, H);

        // Outer border (drawn last conceptually, but we fill bg over it)
        const rects = computeLayout(W, H);
        const tpl = TEMPLATES.find(t => t.id === S.templateId);
        if (!tpl) { ctx.restore(); return; }

        for (let i = 0; i < tpl.rects.length; i++) {
            const slot = S.slots[i];
            const rect = rects[i];
            drawSlot(ctx, slot, rect, i, opts);
        }

        // Gap overlay — editor only
        let gaps = [];
        if (opts.outlineSelected) {
            gaps = renderGapOverlay(ctx, W, H);
        }

        // Outer border drawn as a stroked rect on top
        if (S.outerBorderWidth > 0) {
            ctx.strokeStyle = S.outerBorderColor;
            ctx.lineWidth = S.outerBorderWidth;
            ctx.strokeRect(S.outerBorderWidth / 2, S.outerBorderWidth / 2,
                           W - S.outerBorderWidth, H - S.outerBorderWidth);
        }
        ctx.restore();
    }

    function drawSlot(ctx, slot, rect, idx, opts) {
        const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
        const bc = slot.borderColor != null ? slot.borderColor : S.defaultSlotBorderColor;

        // Inner image area (after per-slot border)
        const ix = rect.x + bw;
        const iy = rect.y + bw;
        const iw = Math.max(1, rect.w - 2 * bw);
        const ih = Math.max(1, rect.h - 2 * bw);

        // Slot background (used when image missing or contain)
        ctx.save();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

        if (slot.img && slot.img.complete && slot.img.naturalWidth > 0) {
            // Clip to inner area
            ctx.beginPath();
            ctx.rect(ix, iy, iw, ih);
            ctx.clip();

            const { drawW, drawH, cx, cy } = getImageDrawParams(slot, ix, iy, iw, ih);
            ctx.drawImage(slot.img, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
        } else {
            // Empty placeholder
            ctx.fillStyle = '#cbd5e1';
            ctx.font = `${Math.floor(Math.min(rect.w, rect.h) * 0.18)}px -apple-system, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#94a3b8';
            ctx.fillText(`+ ${idx + 1}`, rect.x + rect.w / 2, rect.y + rect.h / 2);
        }
        ctx.restore();

        // Per-slot border on top
        if (bw > 0) {
            ctx.save();
            ctx.strokeStyle = bc;
            ctx.lineWidth = bw;
            ctx.strokeRect(rect.x + bw / 2, rect.y + bw / 2, rect.w - bw, rect.h - bw);
            ctx.restore();
        }

        // Selection highlight (editor only)
        if (opts.outlineSelected && idx === S.selectedSlot) {
            ctx.save();
            ctx.strokeStyle = '#2563eb';
            ctx.setLineDash([6, 4]);
            ctx.lineWidth = 3;
            ctx.strokeRect(rect.x + 1.5, rect.y + 1.5, rect.w - 3, rect.h - 3);
            ctx.restore();
        }
        // Corner scale handles (editor only, selected slot with image)
        if (opts.outlineSelected && idx === S.selectedSlot && slot.img) {
            ctx.save();
            ctx.setLineDash([]);
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#2563eb';
            ctx.lineWidth = 2;
            const hs = HANDLE_SIZE;
            for (const [hcx, hcy] of [[ix, iy], [ix + iw, iy], [ix + iw, iy + ih], [ix, iy + ih]]) {
                ctx.fillRect(hcx - hs / 2, hcy - hs / 2, hs, hs);
                ctx.strokeRect(hcx - hs / 2, hcy - hs / 2, hs, hs);
            }
            ctx.restore();
        }
        // Gold snap guides (editor only): the frame edge(s) the image is snapped to,
        // and a dot on the corner when two edges meet there.
        if (opts.outlineSelected && snapGuides && snapGuides.slotIdx === idx) {
            drawSnapGuides(ctx, snapGuides, ix, iy, iw, ih);
        }
    }

    const SNAP_GOLD = '#f5b400';
    function drawSnapGuides(ctx, g, ix, iy, iw, ih) {
        const px = snapThreshold(1); // one screen pixel in canvas-px
        const lw = 3 * px;
        ctx.save();
        ctx.setLineDash([]);
        ctx.strokeStyle = SNAP_GOLD;
        ctx.fillStyle = SNAP_GOLD;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0,0,0,0.45)';
        ctx.shadowBlur = 2 * px;
        const x0 = ix + lw / 2, x1 = ix + iw - lw / 2, y0 = iy + lw / 2, y1 = iy + ih - lw / 2;
        ctx.beginPath();
        if (g.left)   { ctx.moveTo(x0, iy); ctx.lineTo(x0, iy + ih); }
        if (g.right)  { ctx.moveTo(x1, iy); ctx.lineTo(x1, iy + ih); }
        if (g.top)    { ctx.moveTo(ix, y0); ctx.lineTo(ix + iw, y0); }
        if (g.bottom) { ctx.moveTo(ix, y1); ctx.lineTo(ix + iw, y1); }
        ctx.stroke();
        for (const [h, v, cx, cy] of [
            [g.left,  g.top,    ix,      iy],
            [g.right, g.top,    ix + iw, iy],
            [g.right, g.bottom, ix + iw, iy + ih],
            [g.left,  g.bottom, ix,      iy + ih],
        ]) {
            if (!h || !v) continue;
            ctx.beginPath();
            ctx.arc(cx, cy, 7 * px, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }

    function renderAll() {
        // Internal resolution = export size (so canvas coordinates == export px).
        // Visual scaling is handled by CSS width:100% + height:auto — the browser
        // preserves the aspect ratio on any container/window resize.
        editor.width = S.width;
        editor.height = S.height;
        editor.style.maxWidth = Math.min(S.width, 900) + 'px';
        editor.style.width = '100%';
        editor.style.height = 'auto';

        preview.width = S.width;
        preview.height = S.height;
        preview.style.maxWidth = Math.min(S.width, 340) + 'px';
        preview.style.width = '100%';
        preview.style.height = 'auto';

        render(ectx, editor, { outlineSelected: true });
        render(pctx, preview, {});
        // Gap warning: compute against export dimensions (same as editor logical px)
        updateGapWarning(computeGaps(S.width, S.height));
    }

    function currentTemplate() {
        return TEMPLATES.find(t => t.id === S.templateId) || TEMPLATES[0];
    }

    // ---------------------------------------------------------------------
    // Templates UI
    // ---------------------------------------------------------------------
    function renderTemplateThumbs() {
        const wrap = $('templates');
        wrap.innerHTML = '';
        const tpls = templatesFor(S.numSlots);
        tpls.forEach(t => {
            const div = document.createElement('div');
            div.className = 'template-thumb' + (t.id === S.templateId ? ' active' : '');
            div.title = t.name;
            t.rects.forEach((r, i) => {
                const cell = document.createElement('div');
                cell.className = 'cell';
                cell.style.left = (r.x * 100) + '%';
                cell.style.top = (r.y * 100) + '%';
                cell.style.width = (r.w * 100) + '%';
                cell.style.height = (r.h * 100) + '%';
                cell.style.background = `hsl(${(i * 47) % 360}, 30%, 70%)`;
                div.appendChild(cell);
            });
            div.onclick = () => setTemplate(t.id);
            wrap.appendChild(div);
        });
    }

    function setTemplate(id) {
        S.templateId = id;
        const tpl = currentTemplate();
        // Preserve existing slots; resize array.
        while (S.slots.length < tpl.rects.length) S.slots.push(makeSlot());
        S.slots.length = tpl.rects.length;
        if (S.selectedSlot >= S.slots.length) S.selectedSlot = -1;
        renderTemplateThumbs();
        renderSlotsList();
        renderAll();
    }

    function setNumSlots(n) {
        S.numSlots = n;
        // pick default template
        S.templateId = DEFAULT_TEMPLATE[n] || templatesFor(n)[0]?.id;
        const tpl = currentTemplate();
        while (S.slots.length < tpl.rects.length) S.slots.push(makeSlot());
        S.slots.length = tpl.rects.length;
        if (S.selectedSlot >= S.slots.length) S.selectedSlot = -1;
        renderTemplateThumbs();
        renderSlotsList();
        renderAll();
    }

    // ---------------------------------------------------------------------
    // Slot chips list
    // ---------------------------------------------------------------------
    function renderSlotsList() {
        const wrap = $('slotsList');
        wrap.innerHTML = '';
        let dragSrc = null;
        S.slots.forEach((slot, i) => {
            const chip = document.createElement('div');
            chip.className = 'slot-chip'
                + (i === S.selectedSlot ? ' active' : '')
                + (slot.img ? ' filled' : '');
            chip.draggable = true;
            if (slot.img) {
                const img = document.createElement('img');
                img.src = slot.img.src;
                chip.appendChild(img);
            }
            const lbl = document.createElement('span');
            lbl.className = 'lbl';
            lbl.textContent = (i + 1);
            chip.appendChild(lbl);
            // Click: select / deselect
            chip.onclick = () => selectSlot(i === S.selectedSlot ? -1 : i);
            // Drag-to-reorder
            chip.addEventListener('dragstart', (e) => {
                dragSrc = i;
                e.dataTransfer.effectAllowed = 'move';
                // Delay class add so the ghost image renders before dimming
                requestAnimationFrame(() => chip.classList.add('dragging'));
            });
            chip.addEventListener('dragend', () => {
                dragSrc = null;
                wrap.querySelectorAll('.slot-chip').forEach(c =>
                    c.classList.remove('dragging', 'drag-over'));
            });
            chip.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                wrap.querySelectorAll('.slot-chip').forEach(c => c.classList.remove('drag-over'));
                if (dragSrc !== null && dragSrc !== i) chip.classList.add('drag-over');
            });
            chip.addEventListener('dragleave', () => chip.classList.remove('drag-over'));
            chip.addEventListener('drop', (e) => {
                e.preventDefault();
                if (dragSrc === null || dragSrc === i) return;
                const from = dragSrc;
                // Reorder slots array
                const [moved] = S.slots.splice(from, 1);
                S.slots.splice(i, 0, moved);
                // Keep selectedSlot pointing at the same slot
                if (S.selectedSlot === from) {
                    S.selectedSlot = i;
                } else if (from < i && S.selectedSlot > from && S.selectedSlot <= i) {
                    S.selectedSlot--;
                } else if (from > i && S.selectedSlot >= i && S.selectedSlot < from) {
                    S.selectedSlot++;
                }
                dragSrc = null;
                renderSlotsList();
                renderAll();
            });
            wrap.appendChild(chip);
        });
    }

    function selectSlot(i) {
        S.selectedSlot = i;
        const hint = $('slotHint');
        if (hint) hint.style.display = i < 0 ? '' : 'none';
        if (i >= 0) {
            const slot = S.slots[i];
            $('slotBorderWidth').value =
                slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
            $('slotBorderColor').value =
                slot.borderColor != null ? slot.borderColor : S.defaultSlotBorderColor;
        }
        updateSlotControlsEnabled(i);
        renderSlotsList();
        renderAll();
    }

    function updateSlotControlsEnabled(idx) {
        const body = $('slotControlsBody');
        if (!body) return;
        if (idx < 0) {
            body.classList.add('disabled');
        } else {
            body.classList.remove('disabled');
        }
    }

    // ---------------------------------------------------------------------
    // File loading
    // ---------------------------------------------------------------------
    function showError(msg) {
        const el = $('errorMsg');
        el.textContent = msg || '';
        if (msg) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 5000);
    }

    function validateFile(file) {
        if (!ALLOWED_TYPES.includes(file.type)) {
            return `Unsupported format: ${file.name} (${file.type || 'unknown'})`;
        }
        if (file.size > MAX_FILE_BYTES) {
            return `Too large: ${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB · max 15 MB)`;
        }
        return null;
    }

    function loadFileAsImage(file) {
        return new Promise((resolve, reject) => {
            const err = validateFile(file);
            if (err) return reject(new Error(err));
            const reader = new FileReader();
            reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
            reader.onload = () => {
                const img = new Image();
                img.onload = () => resolve({ img, name: file.name });
                img.onerror = () => reject(new Error(`Failed to decode ${file.name}`));
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    async function addFiles(files, targetSlot) {
        const arr = Array.from(files).slice(0, MAX_SLOTS);
        let firstEmpty = targetSlot != null
            ? targetSlot
            : S.slots.findIndex(s => !s.img);
        if (firstEmpty < 0) firstEmpty = 0;

        for (const f of arr) {
            try {
                const { img, name } = await loadFileAsImage(f);
                let idx = firstEmpty;
                // find next free slot in order if not directly targeting
                if (targetSlot == null) {
                    idx = S.slots.findIndex((s, k) => !s.img && k >= firstEmpty);
                    if (idx < 0) idx = S.slots.findIndex(s => !s.img);
                }
                if (idx < 0) {
                    // all full → grow if we can, else replace selected/last
                    if (S.slots.length < MAX_SLOTS) {
                        // bump count and choose a template that fits
                        const newN = Math.min(MAX_SLOTS, Math.max(2, S.slots.length + 1));
                        S.numSlots = newN;
                        S.templateId = DEFAULT_TEMPLATE[newN] || templatesFor(newN)[0]?.id
                            || S.templateId;
                        const tpl = currentTemplate();
                        while (S.slots.length < tpl.rects.length) S.slots.push(makeSlot());
                        $('numSlots').value = String(S.numSlots);
                        idx = S.slots.findIndex(s => !s.img);
                        if (idx < 0) idx = S.slots.length - 1;
                    } else {
                        showError('All slots full. Remove an image or pick a layout with more slots.');
                        return;
                    }
                }
                const slot = S.slots[idx];
                slot.img = img;
                slot.name = name;
                slot.scale = 1; slot.offsetX = 0; slot.offsetY = 0;
                slot.fit = 'cover';
                firstEmpty = idx + 1;
                targetSlot = null;
            } catch (e) {
                showError(e.message);
            }
        }
        renderTemplateThumbs();
        renderSlotsList();
        renderAll();
    }

    // ---------------------------------------------------------------------
    // Drag & drop / paste / file picker
    // ---------------------------------------------------------------------
    const dz = $('dropzone');
    dz.addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (e) => {
        if (e.target.files?.length) addFiles(e.target.files);
        e.target.value = '';
    });
    ['dragenter', 'dragover'].forEach(ev => {
        dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(ev => {
        dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', (e) => {
        if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
    });
    document.addEventListener('paste', (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        const files = [];
        for (const item of items) {
            if (item.kind === 'file') {
                const f = item.getAsFile();
                if (f) files.push(f);
            }
        }
        if (files.length) addFiles(files);
    });

    $('clearImagesBtn').onclick = () => {
        S.slots.forEach(s => { s.img = null; s.name = ''; });
        selectSlot(-1);
        renderSlotsList();
        renderAll();
    };

    // ---------------------------------------------------------------------
    // Editor canvas — drag to pan, wheel to zoom, click to select
    // ---------------------------------------------------------------------
    function canvasPoint(e) {
        const rect = editor.getBoundingClientRect();
        const cx = (e.clientX - rect.left) * (editor.width / rect.width);
        const cy = (e.clientY - rect.top) * (editor.height / rect.height);
        return { x: cx, y: cy };
    }

    function slotAt(pt) {
        const rects = computeLayout(editor.width, editor.height);
        for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
                return { idx: i, rect: r };
            }
        }
        return null;
    }

    // Returns the corner handle {x, y, cursor} hit by pt, or null.
    function hitCornerHandle(pt) {
        if (S.selectedSlot < 0) return null;
        const slot = S.slots[S.selectedSlot];
        if (!slot.img) return null;
        const rects = computeLayout(editor.width, editor.height);
        const rect = rects[S.selectedSlot];
        const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
        const ix = rect.x + bw, iy = rect.y + bw;
        const iw = Math.max(1, rect.w - 2 * bw), ih = Math.max(1, rect.h - 2 * bw);
        const half = HANDLE_HIT / 2;
        const corners = [
            { x: ix,      y: iy,      cursor: 'nw-resize' },
            { x: ix + iw, y: iy,      cursor: 'ne-resize' },
            { x: ix + iw, y: iy + ih, cursor: 'se-resize' },
            { x: ix,      y: iy + ih, cursor: 'sw-resize' },
        ];
        for (const h of corners) {
            if (pt.x >= h.x - half && pt.x <= h.x + half &&
                pt.y >= h.y - half && pt.y <= h.y + half) return h;
        }
        return null;
    }

    let dragState = null;
    editor.addEventListener('mousedown', (e) => {
        wheelState = null; // a click/drag ends any wheel zoom gesture
        const pt = canvasPoint(e);
        // Corner-resize handle? (only active when a slot with an image is selected)
        const cornerHit = hitCornerHandle(pt);
        if (cornerHit) {
            const slot = S.slots[S.selectedSlot];
            const rects = computeLayout(editor.width, editor.height);
            const rect = rects[S.selectedSlot];
            const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
            const ix = rect.x + bw, iy = rect.y + bw;
            const iw = Math.max(1, rect.w - 2 * bw), ih = Math.max(1, rect.h - 2 * bw);
            const anchor = cornerResizeAnchor(slot, cornerHit, ix, iy, iw, ih);
            dragState = {
                mode: 'cornerResize',
                slotIdx: S.selectedSlot,
                ix, iy, iw, ih,
                anchorX: anchor.x, anchorY: anchor.y,
                startCx: anchor.cx, startCy: anchor.cy,
                startOffX: slot.offsetX, startOffY: slot.offsetY,
                startDist: Math.max(Math.hypot(cornerHit.x - anchor.x, cornerHit.y - anchor.y), 1),
                startScale: slot.scale,
                startEdges: imageEdges(slot, ix, iy, iw, ih),
            };
            editor.classList.add('dragging');
            e.preventDefault();
            return;
        }
        const hit = slotAt(pt);
        if (!hit) {
            selectSlot(-1);
            return;
        }
        if (hit.idx !== S.selectedSlot) selectSlot(hit.idx);
        const slot = S.slots[hit.idx];
        if (!slot.img) {
            pickForSlot(hit.idx);
            return;
        }
        dragState = {
            mode: 'pan',
            slotIdx: hit.idx,
            startX: pt.x, startY: pt.y,
            startOffX: slot.offsetX, startOffY: slot.offsetY,
            rect: hit.rect,
        };
        editor.classList.add('dragging');
    });

    // Escape to deselect / Backspace to remove image from selected slot
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && S.selectedSlot >= 0) selectSlot(-1);
        if (e.key === 'Backspace' && S.selectedSlot >= 0) {
            if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;
            const s = S.slots[S.selectedSlot];
            s.img = null; s.name = ''; s.scale = 1; s.offsetX = 0; s.offsetY = 0;
            renderSlotsList(); renderAll();
        }
    });
    window.addEventListener('mousemove', (e) => {
        if (!dragState) return;
        const pt = canvasPoint(e);
        if (dragState.mode === 'cornerResize') {
            const d = dragState;
            const slot = S.slots[d.slotIdx];
            const dist = Math.hypot(pt.x - d.anchorX, pt.y - d.anchorY);
            slot.scale = clamp(d.startScale * dist / d.startDist, 0.2, 8);
            let guides = null;
            if (!e.altKey) { // hold Alt to resize freely
                const snap = snapScaleToFrame(d.startEdges, { x: d.anchorX, y: d.anchorY },
                    d, slot.scale / d.startScale, snapThreshold());
                const snapped = d.startScale * snap.ratio;
                if (snapped >= 0.2 && snapped <= 8) { slot.scale = snapped; guides = snap.guides; }
            }
            setSnapGuides(d.slotIdx, guides);
            // Keep the anchor point fixed on the image: the image centre moves
            // away from / towards the anchor in proportion to the scale change.
            // (When the anchor is the image centre this leaves the offset unchanged.)
            const ratio = slot.scale / d.startScale;
            const cx = d.anchorX + (d.startCx - d.anchorX) * ratio;
            const cy = d.anchorY + (d.startCy - d.anchorY) * ratio;
            slot.offsetX = (cx - d.ix - d.iw / 2) / d.iw;
            slot.offsetY = (cy - d.iy - d.ih / 2) / d.ih;
            renderAll();
            return;
        }
        // Pan
        const slot = S.slots[dragState.slotIdx];
        const dx = (pt.x - dragState.startX) / dragState.rect.w;
        const dy = (pt.y - dragState.startY) / dragState.rect.h;
        slot.offsetX = clampOffset(dragState.startOffX + dx, dragState.startOffX, slot);
        slot.offsetY = clampOffset(dragState.startOffY + dy, dragState.startOffY, slot);
        // hold Alt to drag freely
        setSnapGuides(dragState.slotIdx, e.altKey ? null : snapToFrame(slot, dragState.rect, snapThreshold()));
        renderAll();
    });
    window.addEventListener('mouseup', () => {
        if (!dragState) return;
        dragState = null;
        editor.classList.remove('dragging');
        if (snapGuides) { snapGuides = null; renderAll(); }
    });
    // Update cursor when hovering over corner handles
    editor.addEventListener('mousemove', (e) => {
        if (dragState) return;
        const pt = canvasPoint(e);
        const h = hitCornerHandle(pt);
        editor.style.cursor = h ? h.cursor : '';
    });

    editor.addEventListener('wheel', (e) => {
        const pt = canvasPoint(e);
        const hit = slotAt(pt);
        if (!hit) return;
        const slot = S.slots[hit.idx];
        if (!slot.img) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0015);
        if (hit.idx !== S.selectedSlot) selectSlot(hit.idx);

        // A burst of wheel/touchpad events is one zoom gesture. Snapping is worked out
        // from the image as it was when the gesture began and the unsnapped ("raw")
        // scale the user has wheeled to, so that scrolling on past a snap point
        // releases the image instead of keeping it stuck there.
        const now = performance.now();
        if (!wheelState || wheelState.slotIdx !== hit.idx || now - wheelState.last > WHEEL_GESTURE_MS) {
            const r = hit.rect;
            const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
            const frame = { ix: r.x + bw, iy: r.y + bw, iw: Math.max(1, r.w - 2 * bw), ih: Math.max(1, r.h - 2 * bw) };
            const edges = imageEdges(slot, frame.ix, frame.iy, frame.iw, frame.ih);
            wheelState = {
                slotIdx: hit.idx, frame, startEdges: edges, startScale: slot.scale, rawScale: slot.scale,
                anchor: { x: (edges.L + edges.R) / 2, y: (edges.T + edges.B) / 2 }, // zooms about the centre
            };
        }
        const ws = wheelState;
        ws.last = now;
        ws.rawScale = clamp(ws.rawScale * factor, 0.2, 8);
        slot.scale = ws.rawScale;
        let guides = null;
        if (!e.altKey) { // hold Alt to zoom freely
            const snap = snapScaleToFrame(ws.startEdges, ws.anchor, ws.frame, ws.rawScale / ws.startScale, snapThreshold());
            const snapped = ws.startScale * snap.ratio;
            if (snapped >= 0.2 && snapped <= 8) { slot.scale = snapped; guides = snap.guides; }
        }
        setSnapGuides(ws.slotIdx, guides);
        renderAll();
        // Hide the gold guides shortly after the wheel stops.
        clearTimeout(ws.timer);
        ws.timer = setTimeout(() => {
            if (wheelState === ws && snapGuides) { snapGuides = null; renderAll(); }
        }, WHEEL_GESTURE_MS);
    }, { passive: false });
    const WHEEL_GESTURE_MS = 300; // pause that ends a wheel/touchpad zoom gesture
    let wheelState = null;

    // Touch support — single touch pan, pinch zoom
    let touchState = null;
    editor.addEventListener('touchstart', (e) => {
        if (e.touches.length === 1) {
            const t = e.touches[0];
            const pt = canvasPoint(t);
            const hit = slotAt(pt);
            if (!hit) return;
            if (hit.idx !== S.selectedSlot) selectSlot(hit.idx);
            const slot = S.slots[hit.idx];
            if (!slot.img) return;
            touchState = {
                mode: 'pan', slotIdx: hit.idx, rect: hit.rect,
                startX: pt.x, startY: pt.y,
                startOffX: slot.offsetX, startOffY: slot.offsetY,
            };
        } else if (e.touches.length === 2 && touchState && touchState.slotIdx != null) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const slot = S.slots[touchState.slotIdx];
            const r = touchState.rect;
            const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
            const frame = { ix: r.x + bw, iy: r.y + bw, iw: Math.max(1, r.w - 2 * bw), ih: Math.max(1, r.h - 2 * bw) };
            const edges = imageEdges(slot, frame.ix, frame.iy, frame.iw, frame.ih);
            touchState = {
                ...touchState, mode: 'pinch',
                startDist: Math.hypot(dx, dy),
                startScale: slot.scale,
                frame, startEdges: edges,
                // pinch scales about the image centre
                anchor: { x: (edges.L + edges.R) / 2, y: (edges.T + edges.B) / 2 },
            };
        }
    }, { passive: true });
    editor.addEventListener('touchmove', (e) => {
        if (!touchState) return;
        if (touchState.mode === 'pan' && e.touches.length === 1) {
            const pt = canvasPoint(e.touches[0]);
            const slot = S.slots[touchState.slotIdx];
            slot.offsetX = clampOffset(touchState.startOffX + (pt.x - touchState.startX) / touchState.rect.w, touchState.startOffX, slot);
            slot.offsetY = clampOffset(touchState.startOffY + (pt.y - touchState.startY) / touchState.rect.h, touchState.startOffY, slot);
            setSnapGuides(touchState.slotIdx, snapToFrame(slot, touchState.rect, snapThreshold(16))); // fingers are less precise
            renderAll();
            e.preventDefault();
        } else if (touchState.mode === 'pinch' && e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const d = Math.hypot(dx, dy);
            const slot = S.slots[touchState.slotIdx];
            const ts = touchState;
            slot.scale = clamp(ts.startScale * (d / ts.startDist), 0.2, 8);
            const snap = snapScaleToFrame(ts.startEdges, ts.anchor, ts.frame, slot.scale / ts.startScale, snapThreshold(16));
            const snapped = ts.startScale * snap.ratio;
            let guides = null;
            if (snapped >= 0.2 && snapped <= 8) { slot.scale = snapped; guides = snap.guides; }
            setSnapGuides(ts.slotIdx, guides);
            renderAll();
            e.preventDefault();
        }
    }, { passive: false });
    editor.addEventListener('touchend', () => {
        touchState = null;
        if (snapGuides) { snapGuides = null; renderAll(); }
    });

    function pickForSlot(idx) {
        const tmp = document.createElement('input');
        tmp.type = 'file';
        tmp.accept = 'image/*';
        tmp.onchange = () => { if (tmp.files?.[0]) addFiles([tmp.files[0]], idx); };
        tmp.click();
    }

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    // Pan limit for offsetX/offsetY. Grows with zoom so a zoomed-in image can be
    // panned to its far edges, and never pulls an offset that is already beyond
    // the limit (e.g. after an anchored corner resize) back with a jump.
    function clampOffset(v, startOff, slot) {
        const lim = 1.5 * Math.max(1, slot.scale);
        return clamp(v, Math.min(-lim, startOff), Math.max(lim, startOff));
    }

    // Snapping while panning: when an image edge comes within `threshold` canvas-px
    // of the frame edge on the same side (from inside or outside), move the image so
    // the two line up exactly. Each axis snaps independently; if both edges of an
    // axis are in range, the closer one wins. rect is the slot rect from computeLayout.
    function snapToFrame(slot, rect, threshold) {
        if (!slot.img || !slot.img.complete || slot.img.naturalWidth === 0) return;
        const bw = slot.borderWidth != null ? slot.borderWidth : S.defaultSlotBorderWidth;
        const ix = rect.x + bw, iy = rect.y + bw;
        const iw = Math.max(1, rect.w - 2 * bw), ih = Math.max(1, rect.h - 2 * bw);
        const { drawW, drawH, cx, cy } = getImageDrawParams(slot, ix, iy, iw, ih);
        const shift = (lo, hi, frameLo, frameHi) => {
            const dLo = frameLo - lo, dHi = frameHi - hi; // shift needed to align each edge
            const best = Math.abs(dLo) <= Math.abs(dHi) ? dLo : dHi;
            return Math.abs(best) <= threshold ? best : 0;
        };
        const L = cx - drawW / 2, R = cx + drawW / 2, T = cy - drawH / 2, B = cy + drawH / 2;
        const sx = shift(L, R, ix, ix + iw);
        const sy = shift(T, B, iy, iy + ih);
        if (sx) slot.offsetX += sx / iw;
        if (sy) slot.offsetY += sy / ih;
        // Which frame edges the image is now attached to by the snap (for the gold guides)
        return {
            left:   !!sx && Math.abs(L + sx - ix) < 1e-6,
            right:  !!sx && Math.abs(R + sx - (ix + iw)) < 1e-6,
            top:    !!sy && Math.abs(T + sy - iy) < 1e-6,
            bottom: !!sy && Math.abs(B + sy - (iy + ih)) < 1e-6,
        };
    }

    // Snapping while resizing. The image is scaled by `ratio` about the fixed point
    // `anchor`, so each edge moves along a line: edge(r) = anchor + (edge0 - anchor)·r.
    // If some image edge is within `threshold` canvas-px of the frame edge on the same
    // side, the ratio is changed so it lines up exactly (closest edge wins). Edges that
    // do not move (they pass through the anchor) are ignored.
    //   start  = image edges { L, R, T, B } at the start of the resize
    //   frame  = slot image area { ix, iy, iw, ih }
    // Returns { ratio, guides: { left, right, top, bottom } }.
    function snapScaleToFrame(start, anchor, frame, ratio, threshold) {
        const cand = [
            ['left',   start.L, anchor.x, frame.ix],
            ['right',  start.R, anchor.x, frame.ix + frame.iw],
            ['top',    start.T, anchor.y, frame.iy],
            ['bottom', start.B, anchor.y, frame.iy + frame.ih],
        ].filter(([, e0, a]) => Math.abs(e0 - a) > 0.5);
        let best = null;
        for (const [, e0, a, f] of cand) {
            const need = (f - a) / (e0 - a);
            if (!(need > 0)) continue; // frame edge on the other side of the anchor
            const dist = Math.abs(a + (e0 - a) * ratio - f);
            if (dist <= threshold && (!best || dist < best.dist)) best = { dist, need };
        }
        const r = best ? best.need : ratio;
        const guides = { left: false, right: false, top: false, bottom: false };
        if (best) {
            for (const [name, e0, a, f] of cand) {
                if (Math.abs(a + (e0 - a) * r - f) < 0.5) guides[name] = true;
            }
        }
        return { ratio: r, guides };
    }

    // Image edges { L, R, T, B } in canvas-px.
    function imageEdges(slot, ix, iy, iw, ih) {
        const { drawW, drawH, cx, cy } = getImageDrawParams(slot, ix, iy, iw, ih);
        return { L: cx - drawW / 2, R: cx + drawW / 2, T: cy - drawH / 2, B: cy + drawH / 2 };
    }

    // Snap guides shown in the editor while dragging: { slotIdx, left, right, top, bottom }.
    let snapGuides = null;
    function setSnapGuides(slotIdx, g) {
        snapGuides = g && (g.left || g.right || g.top || g.bottom) ? { slotIdx, ...g } : null;
    }

    // Snap distance in canvas-px for `screenPx` on-screen pixels (the editor canvas is
    // drawn at export size and scaled down by CSS).
    function snapThreshold(screenPx = 10) {
        const shown = editor.getBoundingClientRect().width || editor.width;
        return screenPx * editor.width / shown;
    }

    // Fixed point for a corner-handle resize of the image in slot area (ix,iy,iw,ih).
    //
    // The fixed point is the corner diagonally opposite the dragged one, taken on the
    // visible part of the image (the image clipped to the frame). E.g. drag the
    // top-right handle → the bottom-left corner of what is visible stays put:
    //   - if the image sticks out on the left, that point lies on the left border;
    //   - if it also sticks out at the bottom, it is the frame's bottom-left corner;
    //   - if the image is fully inside the frame (contain), it is the image's own
    //     bottom-left corner.
    // Falls back to the image centre if almost nothing of the image is visible.
    //
    // Returns { x, y, cx, cy }: anchor and current image centre, in canvas-px.
    function cornerResizeAnchor(slot, corner, ix, iy, iw, ih) {
        const { drawW, drawH, cx, cy } = getImageDrawParams(slot, ix, iy, iw, ih);
        // Visible part of the image = image rect ∩ slot area
        const visL = Math.max(cx - drawW / 2, ix), visR = Math.min(cx + drawW / 2, ix + iw);
        const visT = Math.max(cy - drawH / 2, iy), visB = Math.min(cy + drawH / 2, iy + ih);
        const MIN_VIS = 2; // px
        if (visR - visL < MIN_VIS || visB - visT < MIN_VIS) return { x: cx, y: cy, cx, cy };
        const right  = corner.x > ix + iw / 2;
        const bottom = corner.y > iy + ih / 2;
        return { x: right ? visL : visR, y: bottom ? visT : visB, cx, cy };
    }

    // ---------------------------------------------------------------------
    // Slot control buttons
    // ---------------------------------------------------------------------
    $('zoomInBtn').onclick = () => withSlot(s => { s.scale = clamp(s.scale * 1.15, 0.2, 8); });
    $('zoomOutBtn').onclick = () => withSlot(s => { s.scale = clamp(s.scale / 1.15, 0.2, 8); });
    $('coverBtn').onclick = () => withSlot(s => {
        s.fit = 'cover';
        s.scale = 1; s.offsetX = 0; s.offsetY = 0;
    });
    $('resetSlotBtn').onclick = () => withSlot(s => {
        s.scale = 1; s.offsetX = 0; s.offsetY = 0;
    });
    $('fillSlotBtn').onclick = () => withSlot(s => {
        s.scale = 1; s.offsetX = 0; s.offsetY = 0; s.fit = 'cover';
    });
    $('fillAllBtn').onclick = () => {
        S.slots.forEach(s => { if (s.img) { s.scale = 1; s.offsetX = 0; s.offsetY = 0; s.fit = 'cover'; } });
        renderSlotsList(); renderAll();
    };
    $('replaceSlotBtn').onclick = () => {
        if (S.selectedSlot < 0) return;
        pickForSlot(S.selectedSlot);
    };
    $('removeSlotBtn').onclick = () => withSlot(s => {
        s.img = null; s.name = ''; s.scale = 1; s.offsetX = 0; s.offsetY = 0;
    });
    $('slotBorderWidth').addEventListener('input', (e) => withSlot(s => {
        s.borderWidth = Math.max(0, parseInt(e.target.value || '0', 10));
    }));
    $('slotBorderColor').addEventListener('input', (e) => withSlot(s => {
        s.borderColor = e.target.value;
    }));

    function withSlot(fn) {
        if (S.selectedSlot < 0) return;
        const s = S.slots[S.selectedSlot];
        fn(s);
        renderSlotsList();
        renderAll();
    }

    // ---------------------------------------------------------------------
    // Top-level controls
    // ---------------------------------------------------------------------
    $('numSlots').addEventListener('change', (e) => setNumSlots(parseInt(e.target.value, 10)));
    $('outWidth').addEventListener('input', (e) => {
        const v = clamp(parseInt(e.target.value || '0', 10) || 0, 32, 4096);
        S.width = v; renderAll();
    });
    $('outHeight').addEventListener('input', (e) => {
        const v = clamp(parseInt(e.target.value || '0', 10) || 0, 32, 4096);
        S.height = v; renderAll();
    });
    $('gapPx').addEventListener('input', e => {
        S.gap = Math.max(0, parseInt(e.target.value || '0', 10)); renderAll();
    });

    // ---------------------------------------------------------------------
    // Fullscreen preview — renders at full export resolution, centered
    // ---------------------------------------------------------------------
    function renderFullRes() {
        const out = document.createElement('canvas');
        out.width = S.width;
        out.height = S.height;
        render(out.getContext('2d'), out, {});
        return out.toDataURL('image/png');
    }

    function openPreviewTab() {
        const a = document.createElement('a');
        a.href = renderFullRes();
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    $('fullscreenBtn').onclick = () => {
        const overlay = $('fsOverlay');
        const img = $('fsImg');
        img.src = renderFullRes();
        overlay.style.display = 'flex';
        const doFS = () => {
            if (overlay.requestFullscreen) {
                overlay.requestFullscreen().catch(() => { overlay.style.display = 'none'; openPreviewTab(); });
            } else if (overlay.webkitRequestFullscreen) {
                overlay.webkitRequestFullscreen();
            } else {
                overlay.style.display = 'none';
                openPreviewTab();
            }
        };
        img.complete ? doFS() : (img.onload = doFS);
    };

    // Hide overlay when exiting fullscreen
    const onFSChange = () => {
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
            const overlay = $('fsOverlay');
            if (overlay) overlay.style.display = 'none';
        }
    };
    document.addEventListener('fullscreenchange', onFSChange);
    document.addEventListener('webkitfullscreenchange', onFSChange);

    // Click on black area (not image) to exit fullscreen
    $('fsOverlay').addEventListener('click', (e) => {
        if (e.target.id === 'fsOverlay') {
            if (document.fullscreenElement || document.webkitFullscreenElement) {
                (document.exitFullscreen || document.webkitExitFullscreen).call(document);
            } else {
                $('fsOverlay').style.display = 'none';
            }
        }
    });

    // Double-click preview canvas = fullscreen shortcut
    preview.addEventListener('dblclick', () => $('fullscreenBtn').click());

    // ---------------------------------------------------------------------
    // Export
    // ---------------------------------------------------------------------
    $('downloadBtn').onclick = async () => {
        const gaps = computeGaps(S.width, S.height);
        if (gaps.length > 0) {
            const ok = window.confirm(
                'Some images do not fully cover their slots — there will be ' +
                'visible gaps in the exported image.\n\nExport anyway?'
            );
            if (!ok) return;
        }
        const fmt = $('exportFormat').value;
        const mime = fmt === 'png' ? 'image/png'
                    : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
        const MAX_EXPORT_BYTES = 4 * 1024 * 1024; // 4 MB
        // Render to an off-screen canvas at exact export dimensions
        const out = document.createElement('canvas');
        out.width = S.width; out.height = S.height;
        render(out.getContext('2d'), out, {});
        let blob;
        if (fmt === 'png') {
            // PNG is lossless — no quality knob
            blob = await new Promise(r => out.toBlob(r, mime));
        } else {
            // Start at quality 1.0, step down by 0.05 until ≤4 MB
            for (let q = 1.0; q >= 0.5; q = Math.round((q - 0.05) * 100) / 100) {
                blob = await new Promise(r => out.toBlob(r, mime, q));
                if (blob && blob.size <= MAX_EXPORT_BYTES) break;
            }
        }
        if (!blob) { showError('Export failed.'); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        a.download = `newsgrid-compose-${S.width}x${S.height}-${ts}.${fmt === 'jpeg' ? 'jpg' : fmt}`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };

    // ---------------------------------------------------------------------
    // Initial render
    // ---------------------------------------------------------------------
    renderTemplateThumbs();
    renderSlotsList();
    selectSlot(-1);
    renderAll();

    // Expose for ad-hoc tests
    window.__NG_COMPOSE__ = { S, TEMPLATES, computeLayout, computeGaps, getImageDrawParams, cornerResizeAnchor, snapToFrame, snapScaleToFrame, imageEdges, GAP_EPS, render };
})();
