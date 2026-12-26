'use strict';
// WELCOME BANNER: the picture at the top of the welcome card, drawn for each new member.
//   render({ user, count, lang, accent }) → PNG buffer (1200 × 440)
// If it throws, plugins/welcome.js sends the fixed gold banner instead: a newcomer is always welcomed.
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const Colors = require('./colors');
require('./fonts');

const W = 1200, H = 440;
const BLACK = '#0C0C0E', GOLD = '#E6A817';
const FONT = '"Chakra Petch", "DejaVu Sans", "Noto Sans Arabic", "Noto Sans CJK SC", sans-serif';

const WORDS = {
    en: ['Welcome', 'Member #{n}'],
    fr: ['Bienvenue', 'Membre n°{n}'],
    zh: ['欢迎', '第 {n} 位成员'],
    ar: ['أهلاً بك', 'العضو رقم {n}'],
};
// Chinese and Arabic need a font that can write them, else the banner would show empty squares: English then
const NEEDS = { zh: /CJK|Noto Sans SC|WenQuanYi/i, ar: /Arabic|DejaVu Sans/i };
function wordsFor(lang) {
    if (!WORDS[lang]) return WORDS.en;
    if (NEEDS[lang] && !GlobalFonts.families.some((f) => NEEDS[lang].test(f.family))) return WORDS.en;
    return WORDS[lang];
}

// The display name without emojis. In another alphabet, the username is used: it is always plain letters.
function nameOf(user) {
    const shown = String(user.globalName || user.username || '').normalize('NFKC')
        .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/\s+/g, ' ').trim();
    return /\p{Script=Latin}|\d/u.test(shown) && /^[\p{Script=Latin}\p{M}\d\x20-\x7e]+$/u.test(shown) ? shown : String(user.username || '?');
}

// Smaller letters for a long name, and "…" when even the smallest size is too wide
function fit(ctx, text, max) {
    let size = 104;
    const font = () => { ctx.font = `bold ${size}px ${FONT}`; };
    for (font(); size > 56 && ctx.measureText(text).width > max; size -= 4, font());
    if (ctx.measureText(text).width <= max) return text;
    const letters = [...text];
    while (letters.length > 1 && ctx.measureText(letters.join('') + '…').width > max) letters.pop();
    return letters.join('') + '…';
}

// The profile picture, or null after 2.5 seconds: a slow download must not hold the welcome back
async function avatarOf(user) {
    let timer;
    const late = new Promise((done) => { timer = setTimeout(() => done(null), 2500); });
    try { return await Promise.race([loadImage(user.displayAvatarURL({ extension: 'png', size: 512 })), late]); }
    catch { return null; }
    finally { clearTimeout(timer); }
}

async function render({ user, count, lang = 'en', accent = null }) {
    let color = Colors.normHex(accent) || GOLD;
    if (Colors.contrast(color, BLACK) < 3) color = GOLD;   // too dark to be seen on black
    const [hello, member] = wordsFor(lang);
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');

    // background: black, a slightly warmer left side, two slanted lines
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

    // the member's picture, in a ring
    const x = 300, y = H / 2, r = 132;
    const circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = BLACK; circle(r + 20); ctx.fill();
    ctx.fillStyle = color; circle(r + 8); ctx.fill();
    ctx.fillStyle = '#2B2D31'; circle(r); ctx.fill();
    const name = nameOf(user);
    const picture = await avatarOf(user);
    if (picture) {
        ctx.save();
        circle(r); ctx.clip();
        ctx.drawImage(picture, x - r, y - r, r * 2, r * 2);
        ctx.restore();
    } else {
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `bold 130px ${FONT}`;
        ctx.fillText([...name][0].toUpperCase(), x, y);
    }

    // the words
    const left = 504;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color;
    ctx.font = `bold 46px ${FONT}`;
    ctx.fillText(hello, left, 142);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(fit(ctx, name, W - left - 50), left, 250);

    const label = member.replace('{n}', String(count));
    ctx.font = `bold 40px ${FONT}`;
    const width = ctx.measureText(label).width + 56;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(left, 294, width, 72, 36);
    ctx.fill();
    ctx.fillStyle = Colors.contrast(color, '#FFFFFF') > 4.5 ? '#FFFFFF' : '#1C1503';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, left + 28, 331);

    return c.encode('png');
}

module.exports = { render, BLACK, GOLD };
