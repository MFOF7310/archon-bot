'use strict';
// WELCOME BANNER: the picture at the top of the welcome card, drawn for each new member.
//   render({ user, count, lang, accent }) → PNG buffer (1200 × 440)
//   renderBye({ user, lang, accent, away }) → the goodbye banner, thinner and in grey (1200 × 320)
// If it throws, plugins/welcome.js sends the fixed gold banner instead: a newcomer is always welcomed.
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const Colors = require('./colors');
require('./fonts');

const W = 1200, H = 440;
const BLACK = '#0C0C0E', GOLD = '#E6A817';
const FONT = '"Chakra Petch", "DejaVu Sans", "Noto Sans Arabic", "Noto Sans CJK SC", sans-serif';

// The number is an order of arrival, not how many members there are now: the words must say so.
// English has four endings (1st, 2nd, 3rd, 4th). Node knows the rule, 11th included.
const ENDING = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
const order = new Intl.PluralRules('en', { type: 'ordinal' });
const WORDS = {
    en: ['Welcome', (n) => `${n}${ENDING[order.select(n)]} to join`],
    fr: ['Bienvenue', (n) => `${n}${n === 1 ? 're' : 'e'} arrivée`],
    zh: ['欢迎', (n) => `第 ${n} 位加入`],
    ar: ['أهلاً بك', (n) => `رقم الانضمام ${n}`],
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
function fit(ctx, text, max, size = 104) {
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

    const label = member(Number(count) || 1);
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

// Goodbye: everything in grey, except how long they stayed. away(lang) gives that text, or null when it isn't known.
const BYE = { en: 'Goodbye', fr: 'Au revoir', zh: '再见', ar: 'وداعًا' };
async function renderBye({ user, lang = 'en', accent = null, away = () => null }) {
    const L = BYE[lang] && (lang === 'en' || wordsFor(lang) !== WORDS.en) ? lang : 'en';   // English when no font can write it
    let color = Colors.normHex(accent) || GOLD;
    if (Colors.contrast(color, BLACK) < 3) color = GOLD;
    const GREY = '#8A8A90', height = 320;
    const c = createCanvas(W, height);
    const ctx = c.getContext('2d');

    // background and slanted lines
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, W, height);
    ctx.fillStyle = '#141416';
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(320, 0); ctx.lineTo(218, height); ctx.lineTo(0, height);
    ctx.fill();
    for (const [x, width, paint] of [[320, 5, GREY], [344, 3, '#3F3F44']]) {
        ctx.strokeStyle = paint;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x - 102, height);
        ctx.stroke();
    }

    // the picture, turned to grey
    const x = 224, y = height / 2, r = 98;
    const circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = BLACK; circle(r + 18); ctx.fill();
    ctx.fillStyle = GREY; circle(r + 7); ctx.fill();
    ctx.fillStyle = '#2B2D31'; circle(r); ctx.fill();
    const name = nameOf(user);
    const picture = await avatarOf(user);
    if (picture) {
        ctx.save();
        circle(r); ctx.clip();
        ctx.drawImage(picture, x - r, y - r, r * 2, r * 2);
        ctx.globalCompositeOperation = 'saturation';   // keeps light and dark, takes the colours away
        ctx.fillStyle = '#808080';
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
        ctx.restore();
    } else {
        ctx.fillStyle = GREY;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `bold 96px ${FONT}`;
        ctx.fillText([...name][0].toUpperCase(), x, y);
    }

    // the words, lower when there is no time to show under them
    const left = 400, label = away(L), top = label ? 0 : 42;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#B0B0B6';
    ctx.font = `bold 38px ${FONT}`;
    ctx.fillText(BYE[L], left, 90 + top);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(fit(ctx, name, W - left - 50, 84), left, 176 + top);
    if (label) {
        ctx.font = `bold 34px ${FONT}`;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(left, 210, ctx.measureText(label).width + 52, 62, 31);
        ctx.fill();
        ctx.fillStyle = Colors.contrast(color, '#FFFFFF') > 4.5 ? '#FFFFFF' : '#1C1503';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, left + 26, 242);
    }
    return c.encode('png');
}

// The words on both banners, in the language they are really drawn in
function wordsOf(lang) {
    const [hello, member] = wordsFor(lang);
    return { hello, member, bye: BYE[lang] && (lang === 'en' || wordsFor(lang) !== WORDS.en) ? BYE[lang] : BYE.en };
}

// The language a banner can really be drawn in: English when no font can write the asked one
const drawable = (lang) => (WORDS[lang] && (lang === 'en' || wordsFor(lang) !== WORDS.en) ? lang : 'en');

module.exports = { render, renderBye, wordsOf, drawable, nameOf, fit, FONT, BLACK, GOLD };
