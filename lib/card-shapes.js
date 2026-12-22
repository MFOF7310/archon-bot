'use strict';
// THE SHAPE OF A THEME
// A ready theme (THEME_PRESETS in plugins/leveling.js) is three colours and, for most of them, a shape: the angle its
// gradient runs at and a texture drawn over it. Without the shape, every theme was the same picture repainted.
//
// The level banner and the rank card both draw from here, so the two never drift apart.
// A theme that isn't listed (Dark, a server's own colours, anything saved before shapes existed) keeps the original
// look: the corner-to-corner gradient and the diagonal lines, which stay in the renderers.
//
// To add one: a texture below, then a line in SHAPES. A texture draws in card units (850 × 260). The avatar and the
// text sit on the left half, so keep the strong part on the right.

const shape = (angle, texture) => ({ angle, texture });

// ─── helpers ───
// The same "random" numbers every time: a sky whose stars moved at every /rank would look like a glitch
function seeded(seed) {
    let s = seed;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
// 0 on the text side, 1 on the free side
const toRight = (x, from, to) => Math.min(1, Math.max(0, (x - from) / (to - from)));

function poly(c, points, close = true) {
    c.beginPath();
    points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    if (close) c.closePath();
}
const diamond = (c, x, y, w, h) => poly(c, [[x, y - h], [x + w, y], [x, y + h], [x - w, y]]);
function dot(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }

// ─── textures ───
function stars(c, W, H, t) {
    const rnd = seeded(7);
    c.fillStyle = '#ffffff';
    for (let i = 0; i < 120; i++) {
        const x = rnd() * W, y = rnd() * H * 0.95, r = 0.5 + rnd() * 1.2, a = 0.18 + rnd() * 0.45;
        c.globalAlpha = a * (0.45 + 0.55 * toRight(x, 380, 520));
        dot(c, x, y, r);
    }
    c.fillStyle = t.accent;
    c.globalAlpha = 0.85;
    for (const [x, y, size] of [[610, 62, 6], [742, 118, 8], [560, 150, 4], [690, 190, 5]]) {
        poly(c, Array.from({ length: 8 }, (_, k) => {
            const r = k % 2 ? size * 0.22 : size, a = (k * Math.PI) / 4 - Math.PI / 2;
            return [x + Math.cos(a) * r, y + Math.sin(a) * r];
        }));
        c.fill();
    }
}

function sun(c, W, H, t) {
    c.fillStyle = t.accent;
    for (const [r, a] of [[210, 0.05], [165, 0.07], [122, 0.10], [82, 0.20]]) { c.globalAlpha = a; dot(c, 748, H + 8, r); }
    // the horizon, its lines closer together near the ground
    c.strokeStyle = '#ffffff';
    c.lineWidth = 1.2;
    c.globalAlpha = 0.06;
    for (let i = 0; i < 9; i++) { const y = H - 14 - i * i * 2.6; poly(c, [[0, y], [W, y]], false); c.stroke(); }
}

// Three rows of signs in the spirit of bogolan, the Malian mud cloth: chevrons, crosses, diamonds
function bogolan(c, W, H, t) {
    const from = 514, w = 44;
    c.strokeStyle = c.fillStyle = t.accent;
    c.lineWidth = 2.4;
    for (let row = 0; row < 6; row++) {
        for (let x = from; x < W; x += w) {
            const y = row * w - 2, mid = x + w / 2;
            c.globalAlpha = 0.07 + 0.20 * toRight(x, from, from + 300);
            if (row % 3 === 0) {
                for (const dy of [0, 10]) { poly(c, [[x, y + 32 + dy], [mid, y + 12 + dy], [x + w, y + 32 + dy]], false); c.stroke(); }
            } else if (row % 3 === 1) {
                poly(c, [[mid - 9, y + 13], [mid + 9, y + 31]], false); c.stroke();
                poly(c, [[mid + 9, y + 13], [mid - 9, y + 31]], false); c.stroke();
                dot(c, x, y + 22, 2.6);
            } else {
                diamond(c, mid, y + 22, 14, 14); c.stroke();
                dot(c, mid, y + 22, 3);
            }
        }
    }
}

function waves(c, W, H, t) {
    for (let i = 0; i < 7; i++) {
        c.globalAlpha = 0.035 + i * 0.008;
        c.fillStyle = i % 2 ? t.accent : '#ffffff';
        c.beginPath();
        c.moveTo(0, H);
        for (let x = 0; x <= W + 6; x += 6) c.lineTo(x, 70 + i * 30 + Math.sin(x / (62 + i * 7) + i * 1.3) * (13 - i) + Math.sin(x / 150 + i) * 8);
        c.lineTo(W + 6, H);
        c.closePath();
        c.fill();
    }
}

function lattice(c, W, H, t) {
    const w = 68, h = 44;
    c.strokeStyle = c.fillStyle = t.accent;
    c.lineWidth = 1;
    for (let row = -1; row * h < H + h; row++) {
        for (let x = row % 2 ? w / 2 : 0; x < W + w; x += w) {
            const a = 0.15 * toRight(x, 400, 850);
            if (!a) continue;
            c.globalAlpha = a;
            diamond(c, x, row * h, w / 2, h); c.stroke();
            c.globalAlpha = a * 1.6;
            diamond(c, x, row * h, 3, 5); c.fill();
        }
    }
}

// Height lines, like a map of the hills
function contours(c, W, H, t) {
    c.strokeStyle = t.accent;
    c.lineWidth = 1.2;
    for (const [cx, cy, rings, turn] of [[700, 70, 13, 1], [430, 280, 9, 2]]) {
        for (let k = 1; k <= rings; k++) {
            const points = [];
            for (let a = 0; a < Math.PI * 2; a += 0.05) {
                const r = k * 19 * (1 + 0.16 * Math.sin(a * 3 + turn) + 0.09 * Math.sin(a * 5 + turn * 2 + k * 0.12));
                points.push([cx + Math.cos(a) * r * 1.35, cy + Math.sin(a) * r * 0.85]);
            }
            c.globalAlpha = 0.16 - 0.007 * k;
            poly(c, points);
            c.stroke();
        }
    }
}

function grid(c, W, H, t) {
    const horizon = 128, vx = 600;
    c.strokeStyle = t.accent;
    c.lineWidth = 1.1;
    c.globalAlpha = 0.24;
    for (let i = -22; i <= 22; i++) { poly(c, [[vx + i * 16, horizon], [vx + i * 105, H]], false); c.stroke(); }
    for (let k = 0; k < 9; k++) { const y = horizon + (k / 8) ** 2 * (H - horizon); poly(c, [[0, y], [W, y]], false); c.stroke(); }
    // the glow over the horizon
    const glow = c.createRadialGradient(vx, horizon, 0, vx, horizon, 260);
    glow.addColorStop(0, t.accent);
    glow.addColorStop(1, `${t.accent}00`);
    c.globalAlpha = 0.16;
    c.fillStyle = glow;
    c.fillRect(0, 0, W, horizon);
}

function petals(c, W, H, t) {
    c.fillStyle = t.accent;
    for (const [x, y, size, turn] of [[735, 70, 64, 0.2], [560, 212, 46, 0.7], [600, 40, 26, 0.1], [815, 215, 38, 0.4]]) {
        for (const [scale, a] of [[1, 0.10], [0.68, 0.12], [0.38, 0.18]]) {
            const r = size * scale;
            for (let k = 0; k < 6; k++) {
                c.save();
                c.globalAlpha = a;
                c.translate(x, y);
                c.rotate(turn + (k * Math.PI) / 3 + (1 - scale));
                c.beginPath();
                c.ellipse(r * 0.55, 0, r * 0.55, r * 0.34, 0, 0, Math.PI * 2);
                c.fill();
                c.restore();
            }
        }
    }
}

// Preset key → its shape. The angle is in degrees: 0 runs left to right, 90 top to bottom.
const SHAPES = {
    night: shape(90, stars),
    sunset: shape(100, sun),
    mali: shape(0, bogolan),
    ocean: shape(70, waves),
    royal: shape(45, lattice),
    forest: shape(120, contours),
    neon: shape(90, grid),
    rose: shape(20, petals),
};
const has = (key) => Object.hasOwn(SHAPES, String(key));

// The background gradient of a theme, from bg1 to bg2, over a canvas of CW × CH pixels
function gradient(ctx, CW, CH, t) {
    let g;
    if (has(t.shape)) {
        const a = (SHAPES[t.shape].angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
        const half = (Math.abs(CW * dx) + Math.abs(CH * dy)) / 2;   // long enough for both colours to reach the corners
        g = ctx.createLinearGradient(CW / 2 - dx * half, CH / 2 - dy * half, CW / 2 + dx * half, CH / 2 + dy * half);
    } else g = ctx.createLinearGradient(0, 0, CW, CH);
    g.addColorStop(0, t.bg1);
    g.addColorStop(1, t.bg2);
    return g;
}

// Draws the theme's texture. False when it has none: the renderer then draws its own diagonal lines.
function texture(ctx, W, H, SCALE, t) {
    if (!has(t.shape)) return false;
    ctx.save();
    ctx.scale(SCALE, SCALE);
    try { SHAPES[t.shape].texture(ctx, W, H, t); } finally { ctx.restore(); }
    return true;
}

module.exports = { SHAPES, has, gradient, texture };
