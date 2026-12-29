'use strict';
// THE BANNER OF THE TICKET PANEL, in the style of the welcome, live and giveaway banners: the server's icon on the left,
// then "Support", the server's name and whether tickets are open. render({ label, name, line, icon }) → PNG
// (icon: the address of the server's picture, or null: its first letter is drawn). The words arrive already translated.
const { createCanvas } = require('@napi-rs/canvas');
const Colors = require('./colors');
const { avatarOf, fit, FONT, BLACK, GOLD } = require('./welcome-banner');
const { plain } = require('./giveaway-banner');
const W = 1200, H = 360, LEFT = 490;

async function render({ label, name, line, icon = null }) {
    const c = createCanvas(W, H), ctx = c.getContext('2d');
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = Colors.mix(BLACK, GOLD, 0.07);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(420, 0); ctx.lineTo(305, H); ctx.lineTo(0, H);
    ctx.fill();
    for (const [x, width, paint] of [[420, 6, GOLD], [446, 3, Colors.mix(BLACK, GOLD, 0.4)]]) {
        ctx.strokeStyle = paint;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x - 115, H);
        ctx.stroke();
    }

    const title = plain(name) || label;
    const x = 290, y = H / 2, r = 112;
    const circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = BLACK; circle(r + 18); ctx.fill();
    ctx.fillStyle = GOLD; circle(r + 7); ctx.fill();
    ctx.fillStyle = '#2B2D31'; circle(r); ctx.fill();
    const picture = icon ? await avatarOf({ displayAvatarURL: () => icon }) : null;
    if (picture) {
        ctx.save();
        circle(r); ctx.clip();
        ctx.drawImage(picture, x - r, y - r, r * 2, r * 2);
        ctx.restore();
    } else {
        ctx.fillStyle = GOLD;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `bold 110px ${FONT}`;
        ctx.fillText([...title][0].toUpperCase(), x, y);
    }

    if (/\p{Script=Arabic}/u.test(label)) ctx.direction = 'rtl';   // the order of the words; they still start on the left
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = GOLD;
    ctx.font = `bold 44px ${FONT}`;
    ctx.fillText(label, LEFT, 112);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(fit(ctx, title, W - LEFT - 50, 92), LEFT, 212);
    ctx.fillStyle = '#A5A7AE';
    ctx.fillText(fit(ctx, line, W - LEFT - 50, 36), LEFT, 284);
    return c.encode('png');
}

module.exports = { render };
