'use strict';
// ARCHON FACT SHEET
// What ARCHON AI may say about ARCHON itself, on ARCHON's own support server (GUILD_ID in .env).
// She uses only what is written here: anything missing, she says the staff will confirm.
//
// Three layers, assembled by sheet():
//   1. the stable facts below, written by hand (what ARCHON is, free vs premium, the dashboard);
//   2. the command list, read from the plugins ARCHON loaded, so it is never behind the code;
//   3. the latest releases, read from config/changelog.json.
// Layers 2 and 3 need no maintenance: add a command or a changelog entry and the next restart picks it up.

const text = `Verified facts about ARCHON (the bot this support server is for). Use only these facts about ARCHON; if a question goes beyond them, say the staff will confirm.
- ARCHON is a multipurpose Discord bot: captcha verification for new members, welcome and goodbye cards, AutoMod set up in Discord's native AutoMod tab, tickets with transcripts, levels, and a built-in AI assistant, ARCHON AI.
- Languages: English, French, Chinese, Arabic and Bambara.
- Getting started: add ARCHON, run /setup (four questions: rules, welcome, member role, logs), then /postcheck to check it can post everywhere. Everything else is in the dashboard, no commands needed.
- Dashboard: https://archon223.com
- Dashboard, finding a setting: sign in with Discord, pick the server (you need Manage Server), then use the left menu; its search box finds a page. Press "Save changes" after an edit; switches in Modules and AI channels apply at once. Menu names below are the English ones; the French name follows when it differs. On the French dashboard, Server is Serveur, Features is Fonctionnalités, Save changes is Enregistrer: give each reader the names they see.
- Turn a feature on or off (economy, leveling, music, tickets, moderation, AI, CODM, AFK): Server > Modules. A feature that is off disappears from the menu and its commands are blocked: a missing page means its module is off, turn it back on in Modules.
- Prefix, language, timezone, auto-role, and the mod-log, log, rules, updates and vote channels: Server > General (Général).
- Mute role, ticket staff role, daily streak and level reward roles: Server > Roles (Rôles).
- Turn a single command or a category on or off: Server > Commands (Commandes).
- Ticket channels, staff role, auto-close, categories, ARCHON AI in tickets: Features > Tickets. In a ticket, ARCHON AI answers questions about what is allowed from the server's own rules: the ones saved with /rules, or else the rules channel.
- Currency, daily bonus, starting balance, resale, economy channels: Features > Economy (Économie).
- AutoMod, link and invite filters, allowed links, exceptions, warnings, raid detection: Features > Moderation (Modération).
- The server's rules: /rules settings in Discord. ARCHON AI writes them from four questions, or the admin types them; then one button posts them in the rules channel, and any change can be undone. Members can accept them (for a role) and read them in their own language.
- How strict AutoMod is: /automod in Discord. Essential (scams, floods, raids), Community (also hate, sexual content, invites) or Strict (also swear words, capitals, emoji, unknown links). Outside Strict, a first fault is only a warning.
- Captcha, verified and unverified roles, auto-kick, verification panel: Features > Verification (Vérification).
- XP per message, cooldown, multiplier, level-up message and its channel: Features > Leveling (Niveaux).
- ARCHON AI on or off, its channels, its model (Premium): Features > AI / Archon (IA / Archon).
- Welcome and goodbye messages and their channels: Features > Welcome (Bienvenue).
- Free: tickets and transcripts, captcha verification, the raid shield.
- Premium: AI features (AI replies in tickets, after a free trial; AI toxicity detection; ARCHON AI's premium model), HTML transcripts, AutoMod's advanced protection (image, attachment and @everyone spam).
- Music is temporarily unavailable; it is being fixed. Do not promise a date.
- ARCHON is listed on top.gg; voting there helps the bot grow.`;

// Layer 2 — every command ARCHON has, grouped by category.
// Owner tools (homeOnly) stay out: they are not for members to hear about.
function commandList(plugins) {
    const byCat = new Map();
    for (const p of plugins || []) {
        if (!p || !p.data || p.homeOnly === true) continue;
        let j = null;
        try { j = typeof p.data.toJSON === 'function' ? p.data.toJSON() : p.data; } catch { continue; }
        if (!j || !j.name || !j.description) continue;
        const subs = (j.options || []).filter((o) => o.type === 1 || o.type === 2).map((o) => o.name);
        const desc = String(j.description).replace(/^[^\p{L}\p{N}]+/u, '').trim();
        const cat = String(p.category || 'OTHER').toUpperCase();
        if (!byCat.has(cat)) byCat.set(cat, []);
        byCat.get(cat).push(`/${j.name}${subs.length ? ` (${subs.join(', ')})` : ''} — ${desc}`);
    }
    if (!byCat.size) return '';
    const out = ["ARCHON's commands, as they exist right now. Only these exist; never invent a command or an option."];
    for (const [cat, lines] of [...byCat].sort((a, b) => a[0].localeCompare(b[0]))) {
        out.push(`${cat}`, ...lines.sort().map((l) => `- ${l}`));
    }
    return out.join('\n');
}

// Layer 3 — the latest releases, in English (ARCHON AI answers in the member's own language anyway).
function recentChanges(count = 2) {
    let releases = [];
    try { releases = require('../config/changelog.json').releases || []; } catch { return ''; }
    const take = releases.slice(0, count).filter((r) => r && r.version);
    if (!take.length) return '';
    const out = ["ARCHON's most recent updates. Use these for \"what is new\" questions; the full history is in /changelog."];
    for (const r of take) {
        const head = (r.headline && r.headline.en) || '';
        out.push(`${r.version} (${r.date || '?'})${head ? ` — ${head}` : ''}`);
        // 'improved' is left out on purpose: it is the most verbose section and the least useful in support.
        for (const key of ['new', 'fixed']) {
            for (const item of Array.isArray(r[key]) ? r[key] : []) {
                const line = typeof item === 'string' ? item : (item && item.en);
                if (line) out.push(`- ${key}: ${line}`);
            }
        }
    }
    return out.join('\n');
}

// The whole sheet. Built on the first question and kept for the life of the process; a restart rebuilds it.
// Nothing is cached until the commands are actually there, in case the first call lands before they load.
let built = null;
function sheet(plugins) {
    if (built) return built;
    const commands = commandList(plugins);
    const out = [text, commands, recentChanges()].filter(Boolean).join('\n\n');
    if (commands) built = out;
    return out;
}

const isSupportServer = (guildId) => !!process.env.GUILD_ID && String(guildId) === String(process.env.GUILD_ID);

module.exports = { text, sheet, commandList, recentChanges, isSupportServer };
