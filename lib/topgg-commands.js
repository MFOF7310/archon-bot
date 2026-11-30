'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// ARCHON — TOP.GG COMMANDS: the "Commands" tab on ARCHON's Top.gg page follows the real slash commands.
//   At start-up, after the list is sent to Discord, the same list goes to Top.gg (v1 API,
//   PUT /projects/@me/commands, token TOPGG_API_TOKEN). Only when it changed since the last send
//   (Top.gg's limits on these endpoints are strict), so a removed command disappears from the page too.
//   A copy is always written to data/topgg-commands.json, to paste by hand in Top.gg if the API refuses.
// ═══════════════════════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');

const DATA = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA, 'topgg-commands.json');
const HASH = path.join(DATA, 'topgg-commands.hash');
const FORGE = path.join(DATA, 'discordforge-commands.json');

// The same commands for DiscordForge's "Import JSON" (simple format): one entry per command or subcommand,
// with its usage and the /help category it belongs to, so the page lists them by section, not all under General.
// Owner-only and hidden commands stay out: they mean nothing to a visitor.
function forForge(commands, client) {
    let labels = {};
    try { labels = require('../lang/en/help.json').cat || {}; } catch { /* plain names then */ }
    const byName = new Map();
    for (const c of client?.commands?.values?.() || []) {
        const name = c.data?.name || c.slash?.name || c.name;
        if (name && !byName.has(name)) byName.set(name, c);
    }
    const label = (key) => labels[key] || key.charAt(0) + key.slice(1).toLowerCase();
    const usage = (path, opts) => [`/${path}`, ...(opts || []).filter((o) => o.type > 2)
        .map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`))].join(' ');
    const out = [];
    for (const j of commands.filter((c) => !c.type || c.type === 1)) {
        const plugin = byName.get(j.name);
        const key = String(plugin?.category || 'GENERAL').toUpperCase();
        if (key === 'OWNER' || plugin?.hidden) continue;
        const category = label(key);
        const add = (path, o) => out.push({ name: path, description: plain(o.description), usage: usage(path, o.options), category });
        const subs = (j.options || []).filter((o) => o.type === 1);
        const groups = (j.options || []).filter((o) => o.type === 2);
        for (const g of groups) for (const sc of (g.options || [])) add(`${j.name} ${g.name} ${sc.name}`, sc);
        for (const sc of subs) add(`${j.name} ${sc.name}`, sc);
        if (!subs.length && !groups.length) add(j.name, j);
    }
    return out.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

// Old descriptions start with an emoji ("⚡ Claim…"): dropped on the listing pages, like /help does
const plain = (t) => String(t || '').replace(/^[^\p{L}\p{N}(<`*\[]+/u, '').trim();

// Slash commands only (the page lists /commands, not the long-press menus), with what a reader needs
// a plugin a visitor can't use: owner-only or hidden
function ownerOnly(client) {
    const names = new Set();
    for (const c of client?.commands?.values?.() || []) {
        if (String(c.category || '').toUpperCase() === 'OWNER' || c.hidden || c.homeOnly) names.add(c.data?.name || c.name);
    }
    return names;
}

function forTopgg(commands, client) {
    const skip = ownerOnly(client);
    const strip = (o) => {
        const out = { name: o.name, description: plain(o.description), type: o.type };
        if (Array.isArray(o.options) && o.options.length) out.options = o.options.map(strip);
        if (Array.isArray(o.choices) && o.choices.length) out.choices = o.choices.map((c) => ({ name: c.name, value: c.value }));
        if (o.required) out.required = true;
        return out;
    };
    return commands.filter((c) => (!c.type || c.type === 1) && !skip.has(c.name)).map((c) => ({ ...strip(c), type: 1 }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function sync(commands, client) {
    try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(FORGE, JSON.stringify(forForge(commands, client), null, 2)); } catch (e) { console.warn('[FORGE] commands file not written:', e.message); }
    const list = forTopgg(commands, client);
    const body = JSON.stringify(list);
    try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(list, null, 2)); } catch { /* the copy is a convenience */ }
    const token = String(process.env.TOPGG_API_TOKEN || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return console.log('[TOPGG] commands: no TOPGG_API_TOKEN, page not updated (copy in data/topgg-commands.json)');
    const hash = crypto.createHash('sha1').update(body).digest('hex');
    let last = null;
    try { last = fs.readFileSync(HASH, 'utf8').trim(); } catch { /* first time */ }
    if (last === hash) return;   // same list as last time: nothing to send
    try {
        await axios.put('https://top.gg/api/v1/projects/@me/commands', list, {
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 10000,
        });
        fs.writeFileSync(HASH, hash);
        console.log(`[TOPGG] commands: the Top.gg page now lists ${list.length} slash commands`);
    } catch (e) {
        // 401/403: the token isn't a v1 token or lacks the right; the hand copy still works
        const why = e.response ? `HTTP ${e.response.status} ${JSON.stringify(e.response.data || '').slice(0, 150)}` : e.message;
        console.warn(`[TOPGG] commands not sent (${why}). Paste data/topgg-commands.json in Top.gg → Edit → Commands instead.`);
    }
}

module.exports = { sync, forTopgg, forForge };
