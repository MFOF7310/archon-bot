'use strict';
// Lit une date et une heure écrites par une personne, et prépare les suggestions des commandes.
// Rien n'est deviné : "9" sans AM ni PM, ou 05/06 (5 juin ou 6 mai ?), renvoie une question, pas une réponse.
const LOCALES = { en: 'en-US', fr: 'fr-FR', zh: 'zh-CN', ar: 'ar-u-nu-latn' };
const locale = (lang) => LOCALES[lang] || 'en-US';
const pad = (n) => String(n).padStart(2, '0');

// minuscules, sans accents, chiffres arabes convertis : "Aujourd’hui" et "aujourd'hui" deviennent identiques
const norm = (s) => String(s || '').trim().toLowerCase().replace(/’/g, "'")
    .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).normalize('NFD').replace(/\p{M}/gu, '');

const isoToday = (tz, now) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const weekday = (iso, lang) => new Intl.DateTimeFormat(locale(lang), { timeZone: 'UTC', weekday: 'long' }).format(new Date(iso + 'T00:00:00Z'));
const near = (n, lang) => new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' }).format(n, 'day');   // today, demain...
const NEAR = { bi: 0, sini: 1 };   // bambara
for (const l of Object.keys(LOCALES)) for (const n of [0, 1]) NEAR[norm(near(n, l))] = n;

// null si le jour n'existe pas : JavaScript transforme le 31 février en 3 mars sans prévenir
function iso(y, m, d) {
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

// Renvoie la liste des dates possibles : aucune = illisible, deux = jour et mois ambigus
function readDate(input, tz, lang = 'en', now = new Date()) {
    const s = norm(input), today = isoToday(tz, now);
    if (s in NEAR) return [addDays(today, NEAR[s])];
    for (let i = 0; i < 7; i++) {
        const day = addDays(today, i);
        if ([lang, 'en', 'fr'].some((l) => norm(weekday(day, l)) === s)) return [day];
    }
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
    if (m) return [iso(+m[1], +m[2], +m[3])].filter(Boolean);
    m = /^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?$/.exec(s);
    if (!m) return [];
    const build = (d, mo) => {
        if (m[3]) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], mo, d);
        const y = +today.slice(0, 4), here = iso(y, mo, d);
        return here && here >= today ? here : iso(y + 1, mo, d);
    };
    return [...new Set([build(+m[1], +m[2]), build(+m[2], +m[1])].filter(Boolean))];
}

// { h, m }, ou 'ampm' s'il faut préciser, ou null si c'est illisible
function readTime(input) {
    const s = norm(input).replace(/([ap])\.?\s?m\.?$/, '$1m');
    const m = /^(\d{1,2})(\s*[:h.]\s*)?(\d{2})?\s*(am|pm)?$/.exec(s);
    if (!m) return null;
    let h = +m[1];
    const min = +(m[3] || 0), ap = m[4];
    if (h > 23 || min > 59 || (ap === 'am' && (h > 12 || h === 0))) return null;
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (!ap && !m[2] && !m[3] && h >= 1 && h <= 12) return 'ampm';
    return { h, m: min };
}

function toUnix(day, time, tz) {
    const wanted = Date.parse(`${day}T${pad(time.h)}:${pad(time.m)}:00Z`);
    let guess = wanted;
    for (let i = 0; i < 2; i++) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
            timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
        guess += wanted - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    }
    return Math.floor(guess / 1000);
}

// La même heure locale n jours plus tard : ajouter des secondes décalerait d'une heure au changement d'heure
function addLocalDays(unix, n, tz) {
    const d = new Date(unix * 1000);
    const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number);
    return toUnix(addDays(isoToday(tz, d), n), { h, m }, tz);
}

// { at } en secondes, ou { error } : la clé du message à afficher
function readWhen(dateText, timeText, tz, lang = 'en', now = new Date()) {
    const days = readDate(dateText, tz, lang, now);
    if (days.length !== 1) return { error: days.length ? 'date_ambiguous' : 'bad_date' };
    const time = readTime(timeText);
    if (!time || time === 'ampm') return { error: time ? 'time_ampm' : 'bad_time' };
    const at = toUnix(days[0], time, tz);
    return at <= Math.floor(now.getTime() / 1000) ? { error: 'past' } : { at };
}

// "9:00 PM · 21:00" : les deux écritures, puisque Discord ne dit pas au bot laquelle la personne utilise
const bothClocks = (h, m) => `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'} · ${pad(h)}:${pad(m)}`;

function dateChoices(typed, tz, lang = 'en', now = new Date()) {
    const today = isoToday(tz, now), s = norm(typed);
    const long = new Intl.DateTimeFormat(locale(lang), { timeZone: 'UTC', dateStyle: 'full' });
    const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    const name = (d) => {
        const i = week.indexOf(d), full = long.format(new Date(d + 'T00:00:00Z'));
        return i === 0 || i === 1 ? `${near(i, lang)} · ${full}` : full;
    };
    const found = s ? [...readDate(s, tz, lang, now), ...week.filter((d) => norm(name(d)).includes(s) || d.includes(s))] : week;
    return [...new Set(found)].map((d) => ({ name: name(d), value: d }));
}

function timeChoices(typed, tz, now = new Date()) {
    const out = [];
    const add = (h, m) => out.push({ name: bothClocks(h, m), value: `${pad(h)}:${pad(m)}` });
    const s = norm(typed);
    if (!s) {
        const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number);
        const next = Math.floor((h * 60 + m) / 30) + 1;
        for (let i = 0; i < 12; i++) { const k = (next + i) % 48; add(Math.floor(k / 2), (k % 2) * 30); }
        return out;
    }
    const m = /^(\d{1,2})\s*[:h.]?\s*(\d{0,2})\s*([ap]?)\.?m?\.?$/.exec(s);
    if (!m || +m[1] > 23) return out;
    const h = +m[1], ap = m[3];
    const am = h % 12, pm = am + 12;
    const hours = h > 12 || h === 0 ? [h] : ap === 'a' ? [am] : ap === 'p' ? [pm] : [pm, am];
    const minutes = m[2].length === 2 ? [m[2]] : m[2] ? ['00', '15', '30', '45'].filter((x) => x.startsWith(m[2])) : ['00', '30'];
    for (const hh of hours) for (const mm of minutes) if (+mm < 60) add(hh, +mm);
    return out;
}

module.exports = { addLocalDays, readWhen, readDate, readTime, dateChoices, timeChoices, bothClocks };
