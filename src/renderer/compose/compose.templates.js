/**
 * NewsGrid · Composed Image — Template definitions
 * ===================================================
 * Edit this file to add, remove, or tweak layouts.
 *
 * HOW TEMPLATES WORK
 * ------------------
 * Each template describes how to divide the canvas into rectangular slots.
 * Positions are expressed as fractions of the canvas (0.0 – 1.0), so
 * layouts work at any output size.
 *
 *   { x, y, w, h }  →  origin top-left, width and height in fractions
 *
 * Example:  { x: 0, y: 0, w: 0.5, h: 1 }
 *           = left half of the canvas, full height.
 *
 * HOW TO ADD A NEW TEMPLATE
 * --------------------------
 *  1. Copy any existing entry that has the right slot count (n).
 *  2. Give it a unique id (string).
 *  3. Give it a human-readable name.
 *  4. Define the rects array — one { x, y, w, h } per slot, in fill order.
 *  5. Optionally set it as the default for its slot count in NG_DEFAULT_TEMPLATE.
 *
 * HELPER FUNCTIONS
 * ----------------
 *  grid(cols, rows)  — uniform grid, left-to-right, top-to-bottom
 *  col(n)            — n equal columns, full height
 *  row(n)            — n equal rows, full width
 *  autoGrid(n)       — best-fit grid for n slots (last row stretched if needed)
 *
 * The helpers return a rects array you can use directly:
 *   { id: 'my-6', n: 6, name: '3×2 grid', rects: grid(3, 2) }
 */

// -----------------------------------------------------------------
// Private helpers (available inside this file only)
// -----------------------------------------------------------------

/** Uniform cols×rows grid */
function _grid(cols, rows) {
    const r = [];
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            r.push({ x: col / cols, y: row / rows, w: 1 / cols, h: 1 / rows });
        }
    }
    return r;
}

/** n equal columns, full height */
function _col(n) { return _grid(n, 1); }

/** n equal rows, full width */
function _row(n) { return _grid(1, n); }

/** Best-fit auto grid; last row stretched evenly if it has fewer cells */
function _autoGrid(n) {
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const r = [];
    for (let i = 0; i < n; i++) {
        const cx = i % cols;
        const cy = Math.floor(i / cols);
        const lastRowCount = n - (rows - 1) * cols;
        const colsThisRow = cy === rows - 1 ? lastRowCount : cols;
        r.push({
            x: cx / colsThisRow,
            y: cy / rows,
            w: 1 / colsThisRow,
            h: 1 / rows,
        });
    }
    return r;
}

// -----------------------------------------------------------------
// Template list
// Each entry: { id, n (slot count), name, rects }
// Entries with the same n are shown together in the UI.
// -----------------------------------------------------------------
window.NG_TEMPLATES = [

    // ── 2 slots ─────────────────────────────────────────────────
    //
    // ┌────┬────┐   ┌──┬──────┐   ┌──────┬──┐
    // │ 1  │ 2  │   │1 │  2   │   │  1   │2 │
    // └────┴────┘   └──┴──────┘   └──────┴──┘
    //   1/2 + 1/2    1/3 + 2/3      2/3 + 1/3

    {
        id: '2-h',
        n: 2,
        name: '1/2 + 1/2',
        rects: [
            { x: 0,   y: 0, w: 0.5, h: 1 },
            { x: 0.5, y: 0, w: 0.5, h: 1 },
        ],
    },
    {
        id: '2-1/3+2/3',
        n: 2,
        name: '1/3 + 2/3',
        rects: [
            { x: 0,   y: 0, w: 1/3, h: 1 },
            { x: 1/3, y: 0, w: 2/3, h: 1 },
        ],
    },
    {
        id: '2-2/3+1/3',
        n: 2,
        name: '2/3 + 1/3',
        rects: [
            { x: 0,   y: 0, w: 2/3, h: 1 },
            { x: 2/3, y: 0, w: 1/3, h: 1 },
        ],
    },

    // ── 3 slots ─────────────────────────────────────────────────
    //
    // ┌──────┬──┐   ┌──────┐   ┌──┬──┬──┐
    // │  1   │2 │   │  1   │   │1 │2 │3 │
    // │      ├──┤   ├──┬───┤   │  │  │  │
    // │      │3 │   │2 │ 3 │   │  │  │  │
    // └──────┴──┘   └──┴───┘   └──┴──┴──┘
    // 1L + 2 right  1T + 2B   3 columns

    {
        id: '3-1L2R',
        n: 3,
        name: '1 large + 2 right',
        rects: [
            { x: 0,   y: 0,   w: 0.6, h: 1   },
            { x: 0.6, y: 0,   w: 0.4, h: 0.5 },
            { x: 0.6, y: 0.5, w: 0.4, h: 0.5 },
        ],
    },
    {
        id: '3-1T2B',
        n: 3,
        name: '1 top + 2 bottom',
        rects: [
            { x: 0,   y: 0,   w: 1,   h: 0.5 },
            { x: 0,   y: 0.5, w: 0.5, h: 0.5 },
            { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        ],
    },
    {
        id: '3-col',
        n: 3,
        name: '3 columns',
        rects: _col(3),
    },

    // ── 4 slots ─────────────────────────────────────────────────
    //
    // ┌──┬──┐   ┌──────┬──┐   ┌─┬─┬─┬─┐   ┌──────┐
    // │1 │2 │   │      │2 │   │1│2│3│4│   │  1   │
    // ├──┼──┤   │  1   ├──┤   └─┴─┴─┴─┘   ├──────┤
    // │3 │4 │   │      │3 │              │  2   │
    // └──┴──┘   │      ├──┤              ├──────┤
    //  2×2 grid │      │4 │              │  3   │
    //           └──────┴──┘              ├──────┤
    //          1L + 3R  4 cols           │  4   │  ← 4 rows
    //                                   └──────┘

    {
        id: '4-2x2',
        n: 4,
        name: '2×2 grid',
        rects: _grid(2, 2),
    },
    {
        id: '4-1L3R',
        n: 4,
        name: '1 large + 3 right',
        rects: [
            { x: 0,   y: 0,   w: 0.6, h: 1     },
            { x: 0.6, y: 0,   w: 0.4, h: 1/3   },
            { x: 0.6, y: 1/3, w: 0.4, h: 1/3   },
            { x: 0.6, y: 2/3, w: 0.4, h: 1/3   },
        ],
    },
    {
        id: '4-col',
        n: 4,
        name: '4 columns',
        rects: _col(4),
    },
    {
        id: '4-row',
        n: 4,
        name: '4 rows',
        rects: _row(4),
    },

    // ── 5 slots ─────────────────────────────────────────────────
    //
    // ┌──────────┐   ┌──────┬─┬─┬─┬─┐
    // │    1     │   │      │2│3│4│5│
    // ├──┬──┬──┬─┤   │  1   │ │ │ │ │
    // │2 │3 │4 │5│   │      │ │ │ │ │
    // └──┴──┴──┴─┘   └──────┴─┴─┴─┴─┘
    //  Hero + 4 strip   1L + 4 right

    {
        id: '5-hero',
        n: 5,
        name: 'Hero + 4 strip',
        rects: [
            { x: 0,    y: 0,   w: 1,    h: 0.6 },
            { x: 0,    y: 0.6, w: 0.25, h: 0.4 },
            { x: 0.25, y: 0.6, w: 0.25, h: 0.4 },
            { x: 0.5,  y: 0.6, w: 0.25, h: 0.4 },
            { x: 0.75, y: 0.6, w: 0.25, h: 0.4 },
        ],
    },
    {
        id: '5-1L4R',
        n: 5,
        name: '1 large + 4 right',
        rects: [
            { x: 0,   y: 0,    w: 0.6, h: 1    },
            { x: 0.6, y: 0,    w: 0.4, h: 0.25 },
            { x: 0.6, y: 0.25, w: 0.4, h: 0.25 },
            { x: 0.6, y: 0.5,  w: 0.4, h: 0.25 },
            { x: 0.6, y: 0.75, w: 0.4, h: 0.25 },
        ],
    },

    // ── 6 slots ─────────────────────────────────────────────────
    //
    // ┌─┬─┬─┐   ┌─┬─┐
    // │1│2│3│   │1│2│
    // ├─┼─┼─┤   ├─┼─┤
    // │4│5│6│   │3│4│
    // └─┴─┴─┘   ├─┼─┤
    //  3×2 grid  │5│6│  ← 2×3 grid
    //            └─┴─┘

    {
        id: '6-3x2',
        n: 6,
        name: '3×2 grid',
        rects: _grid(3, 2),
    },
    {
        id: '6-2x3',
        n: 6,
        name: '2×3 grid',
        rects: _grid(2, 3),
    },

    // ── 7–9 slots ───────────────────────────────────────────────

    {
        id: '7-auto',
        n: 7,
        name: 'Auto grid',
        rects: _autoGrid(7),
    },
    {
        id: '8-auto',
        n: 8,
        name: 'Auto grid',
        rects: _autoGrid(8),
    },
    {
        id: '9-3x3',
        n: 9,
        name: '3×3 grid',
        rects: _grid(3, 3),
    },

];

// -----------------------------------------------------------------
// Default template selected when the user picks a slot count.
// Change the value for any count to use a different starting layout.
// -----------------------------------------------------------------
window.NG_DEFAULT_TEMPLATE = {
    2: '2-h',
    3: '3-1L2R',
    4: '4-2x2',
    5: '5-hero',
    6: '6-3x2',
    7: '7-auto',
    8: '8-auto',
    9: '9-3x3',
};
