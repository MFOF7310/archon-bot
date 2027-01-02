'use strict';
// THE BANNERS OF /bot, in the black and gold of the other ARCHON banners. Words and numbers arrive ready to draw.
//   stats({ icon, cells: [[number, label] ×4] })   ARCHON's picture, then four big numbers
//   week({ title, total, days: [{ name, n }] })    one bar per day, the busiest in full gold
const { createCanvas } = require('@napi-rs/canvas');
const Colors = require('./colors');
const { avatarOf, fit, FONT, BLACK, GOLD } = require('./welcome-banner');
const W = 1200, GREY = '#A5A7AE';
const rtl = (ctx, s) => { ctx.direction = /\p{Script=Arabic}/u.test(s) ? 'rtl' : 'ltr'; };

async function stats({ icon, cells }) {
    const H = 440, c = createCanvas(W, H), ctx = c.getContext('2d');
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = Colors.mix(BLACK, GOLD, 0.07);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(380, 0); ctx.lineTo(260, H); ctx.lineTo(0, H);
    ctx.fill();
    for (const [x, width, paint] of [[380, 6, GOLD], [404, 3, Colors.mix(BLACK, GOLD, 0.4)]]) {
        ctx.strokeStyle = paint; ctx.lineWidth = width;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x - 120, H); ctx.stroke();
    }
    const x = 160, y = H / 2, r = 92, circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = GOLD; circle(r + 6); ctx.fill();
    ctx.fillStyle = BLACK; circle(r); ctx.fill();
    const picture = icon ? await avatarOf({ displayAvatarURL: () => icon }) : null;
    if (picture) { ctx.save(); circle(r); ctx.clip(); ctx.drawImage(picture, x - r, y - r, r * 2, r * 2); ctx.restore(); }
    else {
        ctx.fillStyle = GOLD; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = `bold 96px ${FONT}`;
        ctx.fillText('A', x, y);
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    cells.slice(0, 4).forEach(([n, label], i) => {
        const left = i % 2 ? 820 : 450, top = i < 2 ? 140 : 320, room = i % 2 ? 340 : 340;
        ctx.direction = 'ltr';
        ctx.fillStyle = '#FFFFFF'; ctx.fillText(fit(ctx, n, room, 84), left, top);
        rtl(ctx, label);
        ctx.fillStyle = GREY; ctx.fillText(fit(ctx, label, room, 38), left, top + 54);
    });
    return c.encode('png');
}

async function week({ title, total, days }) {
    const H = 440, c = createCanvas(W, H), ctx = c.getContext('2d');
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    rtl(ctx, title); ctx.textAlign = 'left';
    ctx.fillStyle = GOLD; ctx.font = `bold 44px ${FONT}`; ctx.fillText(title, 50, 74);
    rtl(ctx, total); ctx.textAlign = 'right';
    ctx.fillStyle = '#FFFFFF'; ctx.fillText(total, W - 50, 74);

    const top = Math.max(1, ...days.map((d) => d.n)), slot = (W - 100) / days.length, base = 360, tall = 200;
    ctx.textAlign = 'center';
    days.forEach((d, i) => {
        const mid = 50 + slot * (i + 0.5), h = d.n ? Math.max(12, Math.round(d.n / top * tall)) : 4, best = d.n === top;
        ctx.fillStyle = d.n ? (best ? GOLD : Colors.mix(BLACK, GOLD, 0.4)) : '#2B2D31';
        ctx.beginPath(); ctx.roundRect(mid - 46, base - h, 92, h, Math.min(12, h / 2)); ctx.fill();
        if (d.n) { ctx.direction = 'ltr'; ctx.fillStyle = best ? '#FFFFFF' : GREY; ctx.font = `bold 32px ${FONT}`; ctx.fillText(d.label || String(d.n), mid, base - h - 14); }
        rtl(ctx, d.name);
        ctx.fillStyle = GREY; ctx.fillText(fit(ctx, d.name, slot - 16, 34), mid, base + 50);
    });
    return c.encode('png');
}

module.exports = { stats, week };
