'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// ASK THE OWNER BEFORE LEAVING — for /ghostclean (plugins/ghostclean.js).
// A server quiet for 90+ days isn't left straight away: ARCHON first asks its owner, in a DM, or in the server's
// updates or log channel if their DMs are closed. The owner answers with a button:
//   Keep ARCHON  → the server counts as active again and drops off the quiet list
//   You can leave → ARCHON leaves right away
// No answer after WAIT_DAYS: the bot owner can leave it from /ghostclean. Activity in the server (a message, a command)
// also cancels the question, since the server isn't quiet any more.
// Texts in lang/<locale>/ghostask.json, in the server's own language.
// ═══════════════════════════════════════════════════════════════════════════
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const v2 = require('./games/v2');
const i18n = require('./i18n');
const { pickLang } = require('./pick-lang');

const WAIT_DAYS = 7;
const GOLD = 0xE6A817, GREEN = 0x2ECC71, GREY = 0x95A5A6;
const T = (lang, key, vars) => i18n.t('ghostask.' + key, lang, vars);
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };

function setup(db) {
    try { db.prepare('CREATE TABLE IF NOT EXISTS ghost_asks (guild_id TEXT PRIMARY KEY, asked_at INTEGER, via TEXT, answer TEXT, answered_at INTEGER)').run(); } catch { /* read-only db */ }
}

// { asked_at, via, answer } for this server, or null. A question older than the server's last activity no longer counts.
function status(db, gid, lastActive = 0) {
    setup(db);
    let r = null;
    try { r = db.prepare('SELECT * FROM ghost_asks WHERE guild_id = ?').get(gid) || null; } catch { r = null; }
    if (r && lastActive && r.asked_at < lastActive && r.answer !== 'leave') return null;
    return r;
}

// what /ghostclean may do with a 90+ day server: 'ask' (not asked yet), 'waiting' (asked, no answer, n days left),
// 'leave' (the owner said so, or no answer after WAIT_DAYS)
function stage(db, gid, lastActive) {
    const r = status(db, gid, lastActive);
    if (!r) return { stage: 'ask' };
    if (r.answer === 'leave') return { stage: 'leave', why: 'said' };
    const days = Math.floor((Date.now() / 1000 - r.asked_at) / 86400);
    if (days >= WAIT_DAYS) return { stage: 'leave', why: 'silent', asked: days };
    return { stage: 'waiting', asked: days, left: WAIT_DAYS - days };
}

function questionCard(guild, lang, quietDays) {
    return v2.card(GOLD, [
        { text: `-# ARCHON · ${guild.name}\n## ${em('ic_ghost', '👋')} ${T(lang, 'title')}` },
        { text: T(lang, 'body', { server: guild.name, days: quietDays, wait: WAIT_DAYS }) },
        { row: new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ghostask:keep:${guild.id}`).setStyle(ButtonStyle.Success).setLabel(T(lang, 'keep')),
            new ButtonBuilder().setCustomId(`ghostask:leave:${guild.id}`).setStyle(ButtonStyle.Secondary).setLabel(T(lang, 'leave'))) },
        { text: `-# ${T(lang, 'foot')}` },
    ]);
}

// Sends the question to the owner (DM first, then the updates or log channel). Returns 'dm', 'channel' or null.
async function ask(client, gid, quietDays) {
    const db = client.db;
    setup(db);
    const guild = client.guilds.cache.get(gid);
    if (!guild) return null;
    const lang = pickLang(client, gid, null, guild.ownerId);
    const payload = questionCard(guild, lang, quietDays);
    let via = null;
    const owner = await client.users.fetch(guild.ownerId).catch(() => null);
    if (owner && await owner.send(payload).then(() => true).catch(() => false)) via = 'dm';
    if (!via) {
        let ch = null;
        try {
            const b = require('./broadcast-ai');
            ch = b.targetChannel(client, guild) || b.fallbackChannel(guild);
        } catch { ch = null; }
        if (ch && await ch.send(payload).then(() => true).catch(() => false)) via = 'channel';
    }
    if (!via) return null;
    try {
        db.prepare('INSERT INTO ghost_asks (guild_id, asked_at, via, answer, answered_at) VALUES (?, ?, ?, NULL, NULL) ON CONFLICT(guild_id) DO UPDATE SET asked_at = excluded.asked_at, via = excluded.via, answer = NULL, answered_at = NULL')
            .run(gid, Math.floor(Date.now() / 1000), via);
    } catch (e) { console.error('[GHOSTASK] save:', e.message); }
    console.log(`[GHOSTASK] asked the owner of ${guild.name} (${gid}) by ${via}`);
    return via;
}

// The owner's buttons: ghostask:keep:<guild> / ghostask:leave:<guild>. In a DM only the server owner can answer; in a
// channel, anyone with Manage Server there.
async function handleComponent(ix, client) {
    const [, action, gid] = ix.customId.split(':');
    const guild = client.guilds.cache.get(gid);
    const lang = guild ? pickLang(client, gid, ix, ix.user.id) : 'en';
    const say = (k, v) => ix.reply({ content: T(lang, k, v), flags: 64 }).catch(() => {});
    if (!guild) return ix.update(v2.card(GREY, [{ text: T(lang, 'gone') }])).catch(() => say('gone'));
    let allowed = ix.user.id === guild.ownerId;
    if (!allowed) {
        const m = await guild.members.fetch(ix.user.id).catch(() => null);
        allowed = !!m?.permissions?.has(PermissionFlagsBits.ManageGuild);
    }
    if (!allowed) return say('notYours', { server: guild.name });
    const db = client.db;
    setup(db);
    const now = Math.floor(Date.now() / 1000);
    if (action === 'keep') {
        try {
            db.prepare("UPDATE global_server_stats SET last_active = strftime('%s','now') WHERE guild_id = ?").run(gid);
            db.prepare('DELETE FROM ghost_asks WHERE guild_id = ?').run(gid);
        } catch (e) { console.error('[GHOSTASK] keep:', e.message); }
        console.log(`[GHOSTASK] ${guild.name} (${gid}): the owner keeps ARCHON`);
        return ix.update(v2.card(GREEN, [{ text: `${em('ic_ok', '✅')} ${T(lang, 'kept', { server: guild.name })}` }])).catch(() => {});
    }
    if (action === 'leave') {
        try { db.prepare("UPDATE ghost_asks SET answer = 'leave', answered_at = ? WHERE guild_id = ?").run(now, gid); } catch { /* still leaving */ }
        await ix.update(v2.card(GREY, [{ text: T(lang, 'bye', { server: guild.name }) }])).catch(() => {});
        (client.ghostLeaving ||= new Set()).add(gid);   // recorded as "left", not "removed"
        await guild.leave().then(() => console.log(`[GHOSTASK] left ${guild.name} (${gid}) at the owner's request`))
            .catch((e) => { client.ghostLeaving.delete(gid); console.error(`[GHOSTASK] could not leave ${gid}: ${e.message}`); });
    }
}

module.exports = { WAIT_DAYS, status, stage, ask, handleComponent };
