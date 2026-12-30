'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// ICONS FOR TICKET CATEGORIES: what the dashboard's icon picker offers, and what the panel shows.
//   ARCHON's own icons   every "ic_…" app emoji, read from Discord: a new one is offered without touching this file.
//                        A category saves "icon:<name>", never the ID, so redoing an icon (new ID) can't break a panel.
//   the server's emojis  saved as <:name:id>, like one typed by hand.
// Anything deleted since falls back to a plain emoji: in a button, Discord would refuse the whole panel.
// ═══════════════════════════════════════════════════════════════════════════
// These come first in the picker, in this order; the others follow in alphabetical order
const FIRST = [
    ['ic_lifebuoy', '🛟'], ['ic_bug', '🐛'], ['ic_card', '💳'], ['ic_flag', '🚩'], ['ic_gavel', '🔨'], ['ic_help', '❓'],
    ['ic_handshake', '🤝'], ['ic_crown', '👑'], ['ic_shop', '🛒'], ['ic_gift', '🎁'], ['ic_games', '🎮'], ['ic_bot', '🤖'],
];
// Parts of ARCHON's own cards (numbers, levels, arrows, switches, and white icons made for coloured buttons): no use on a ticket
const PARTS = /^ic_(num_\d+|lvl\d+|rank\d+|medal_\d+|status_\w+|toggle_\w+|chevron_\w+|circle_dashed|on|off|online|offline|ok|no|x|check|join|minus|add|remove|next|back|skip|win|loss|draw|fix|round_\w+)$/;
const CUSTOM = /^<(a?):(\w{2,32}):(\d{15,25})>$/;
const KEEP = 60000;   // both lists are asked to Discord once a minute at most

let bot = null;
const app = { at: 0, byName: new Map(), ids: new Set() };
const servers = new Map();   // server id → { at, emojis }

// ARCHON's app emojis as they are on Discord now. When Discord doesn't answer, the last list stays (then config/emojis.js)
async function load(client) {
    bot = client || bot;
    if (Date.now() - app.at < KEEP || typeof bot?.application?.emojis?.fetch !== 'function') return;
    app.at = Date.now();
    try {
        const all = [...(await bot.application.emojis.fetch()).values()];
        app.byName = new Map(all.map((e) => [e.name, e]));
        app.ids = new Set(all.map((e) => e.id));
    } catch (e) { console.error('[TICKET ICONS] app emojis:', e.message); }
}

// The emojis of one server that ARCHON can use. Discord doesn't announce new or deleted ones to ARCHON: its memory of them is corrected here
async function sync(guild) {
    if (typeof guild?.emojis?.fetch !== 'function') return [];
    const known = servers.get(guild.id);
    if (known && Date.now() - known.at < KEEP) return known.emojis;
    try {
        const all = await guild.emojis.fetch();
        for (const id of [...guild.emojis.cache.keys()]) if (!all.has(id)) guild.emojis.cache.delete(id);
        const mine = guild.members?.me?.roles?.cache;
        // off when the server lost its boosts, or kept for roles ARCHON doesn't have: Discord would refuse those
        const emojis = [...all.values()].filter((e) => e.available !== false && (!e.roles?.cache?.size || e.roles.cache.some((r) => mine?.has(r.id))));
        servers.set(guild.id, { at: Date.now(), emojis });
        return emojis;
    } catch (e) {
        console.error('[TICKET ICONS] server emojis', guild.id, e.message);
        return known?.emojis || [...guild.emojis.cache.values()].filter((x) => x.available !== false);
    }
}

const code = (e) => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
const picture = (id, animated) => `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'webp'}?size=48`;
const plain = (key) => new Map(FIRST).get(key) || require('./ui/icons').plainOf(key) || '🎫';

// One of ARCHON's icons: as it is on Discord, else as written in config/emojis.js if that emoji still exists
function custom(key) {
    const live = app.byName.get(key);
    if (live) return code(live);
    let v = null;
    try { v = require('../config/emojis')?.[key]; } catch { return null; }
    const m = typeof v === 'string' && CUSTOM.exec(v);
    if (!m) return null;
    const check = require('./emoji-check');
    return check.usable(v) && (!app.ids.size || app.ids.has(m[3]) || check.needsPermission(v)) ? v : null;
}

// What a category saved → the emoji to show
function resolve(value) {
    const text = String(value || '').trim();
    const key = /^icon:(\w{2,32})$/.exec(text)?.[1];
    if (key) return custom(key) || plain(key);
    const id = CUSTOM.exec(text)?.[3];
    if (!id || !bot || app.ids.has(id)) return value;
    const found = bot.guilds?.cache?.find((g) => g.emojis?.cache?.has(id))?.emojis.cache.get(id);
    if (found) return found.available === false ? '🎫' : value;
    return Number(BigInt(id) >> 22n) + 1420070400000 > (bot.readyTimestamp || Date.now()) ? value : '🎫';   // newer than ARCHON's start: it may simply not know it yet
}

// For the picker: the key to save, the picture to show (null when the icon isn't made yet) and its plain emoji
function list() {
    let config = [];
    if (!app.byName.size) try { config = Object.keys(require('../config/emojis')); } catch { /* no config */ }
    const first = FIRST.map(([key]) => key);
    const rest = [...app.byName.keys(), ...config].filter((k) => /^ic_\w+$/.test(k) && !PARTS.test(k) && !first.includes(k) && custom(k)).sort();
    return [...first, ...new Set(rest)].map((key) => {
        const m = CUSTOM.exec(custom(key) || '');
        return { key, fb: plain(key), url: m ? picture(m[3], m[1]) : null };
    });
}

// The server's own emojis for the picker, by name
async function serverList(guild) {
    return (await sync(guild)).map((e) => ({ value: code(e), name: e.name, url: picture(e.id, e.animated) })).sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { load, sync, resolve, list, serverList };
