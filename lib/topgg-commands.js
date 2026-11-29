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

// Slash commands only (the page lists /commands, not the long-press menus), with what a reader needs
function forTopgg(commands) {
    const strip = (o) => {
        const out = { name: o.name, description: o.description, type: o.type };
        if (Array.isArray(o.options) && o.options.length) out.options = o.options.map(strip);
        if (Array.isArray(o.choices) && o.choices.length) out.choices = o.choices.map((c) => ({ name: c.name, value: c.value }));
        if (o.required) out.required = true;
        return out;
    };
    return commands.filter((c) => !c.type || c.type === 1).map((c) => ({ ...strip(c), type: 1 }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function sync(commands) {
    const list = forTopgg(commands);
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

module.exports = { sync, forTopgg };
