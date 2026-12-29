'use strict';
// THE GIVEAWAY BANNER, in the style of the welcome and live banners. Same shape for both moments:
//   open({ label, title, line })          → gold, a gift on the left: the prize while people can enter
//   ended({ label, title, line, user })   → green, the winner's picture on the left (the gift when there are several winners)
//   fits(title)                           → false when the banner has to cut it
// Both pictures are PNGs. The words arrive already translated: see drawable() in lib/welcome-banner.js for the language to use.
const { createCanvas } = require('@napi-rs/canvas');
const Colors = require('./colors');
const { avatarOf, nameOf, fit, FONT, BLACK, GOLD } = require('./welcome-banner');
const W = 1200, H = 440, GREEN = '#3BA55D';

// The prize as an admin typed it, without what the font can't draw (emojis, Discord's <:name:id>) or Markdown signs
const plain = (s) => String(s || '').normalize('NFKC').replace(/<a?:\w+:\d+>/g, '').replace(/[\p{Extended_Pictographic}\u200d\ufe0f*_~`|]/gu, '').replace(/\s+/g, ' ').trim();

function base(color) {
    const c = createCanvas(W, H), ctx = c.getContext('2d');
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = Colors.mix(BLACK, color, 0.07);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(428, 0); ctx.lineTo(288, H); ctx.lineTo(0, H);
    ctx.fill();
    for (const [x, width, paint] of [[428, 6, color], [456, 3, Colors.mix(BLACK, color, 0.4)]]) {
        ctx.strokeStyle = paint;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x - 140, H);
        ctx.stroke();
    }
    return [c, ctx];
}

function gift(ctx, color) {
    ctx.save();
    ctx.translate(190, 236);
    ctx.scale(1.15, 1.15);
    ctx.lineCap = ctx.lineJoin = 'round';
    const box = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
    ctx.fillStyle = Colors.mix(BLACK, color, 0.14); box(-92, -20, 184, 128, 14); ctx.fill();
    ctx.fillStyle = Colors.mix(BLACK, color, 0.22); box(-108, -58, 216, 52, 12); ctx.fill();
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.fillRect(-15, -58, 30, 166);
    ctx.lineWidth = 7;
    box(-92, -6, 184, 114, 14); ctx.stroke();
    box(-108, -58, 216, 52, 12); ctx.stroke();
    ctx.lineWidth = 13;   // the bow
    ctx.beginPath();
    ctx.moveTo(0, -60);
    ctx.bezierCurveTo(-22, -128, -92, -124, -78, -84); ctx.bezierCurveTo(-70, -62, -30, -60, 0, -60);
    ctx.bezierCurveTo(30, -60, 70, -62, 78, -84); ctx.bezierCurveTo(92, -124, 22, -128, 0, -60);
    ctx.stroke();
    ctx.restore();
}

async function portrait(ctx, user, color) {
    const x = 300, y = H / 2, r = 132;
    const circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = BLACK; circle(r + 20); ctx.fill();
    ctx.fillStyle = color; circle(r + 8); ctx.fill();
    ctx.fillStyle = '#2B2D31'; circle(r); ctx.fill();
    const picture = await avatarOf(user);
    if (picture) {
        ctx.save();
        circle(r); ctx.clip();
        ctx.drawImage(picture, x - r, y - r, r * 2, r * 2);
        ctx.restore();
        return;
    }
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold 130px ${FONT}`;
    ctx.fillText([...nameOf(user)][0].toUpperCase(), x, y);
}

const left = 504, room = W - left - 50;
function words(ctx, color, label, title, line) {
    if (/\p{Script=Arabic}/u.test(label)) ctx.direction = 'rtl';   // the order of the words; they still start on the left, like the others
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color;
    ctx.font = `bold 46px ${FONT}`;
    ctx.fillText(label, left, 142);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(fit(ctx, plain(title) || label, room), left, 250);
    ctx.fillStyle = '#A5A7AE';
    ctx.textBaseline = 'middle';
    ctx.fillText(fit(ctx, plain(line), room, 38), left, 331);
}

async function open({ label, title, line }) {
    const [c, ctx] = base(GOLD);
    gift(ctx, GOLD);
    words(ctx, GOLD, label, title, line);
    return c.encode('png');
}

async function ended({ label, title, line, user = null }) {
    const [c, ctx] = base(GREEN);
    if (user) await portrait(ctx, user, GREEN); else gift(ctx, GREEN);
    words(ctx, GREEN, label, user ? nameOf(user) : title, line);
    return c.encode('png');
}

// Is the prize short enough to be read whole on the banner? If not, the card writes it under the picture too
function fits(title) {
    const ctx = createCanvas(1, 1).getContext('2d');
    ctx.font = `bold 56px ${FONT}`;
    return ctx.measureText(plain(title)).width <= room;
}

module.exports = { open, ended, fits, plain };
