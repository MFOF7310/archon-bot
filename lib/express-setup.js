'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// EXPRESS SETUP — "Set up the essentials for me", the one-tap button of /setup.
// Fills only what is missing or broken, never replaces a setting an admin chose, and never turns back on what an
// admin turned off. One pass, in this order:
//   logs      a channel already named like a log (and where ARCHON can write). Else, when a staff-only channel exists
//             (#moderator-only…), the admin chooses: use it, or a new #archon-logs in the same category (opts.logs).
//             Else a new #archon-logs that only the staff and ARCHON can see.
//             → moderation log, and server log when that is empty too
//   rules     Discord's own rules channel, or a channel named like one (never created)
//   general   a channel named like a general chat (never created)
//   welcome   a channel named like a welcome channel, else the system channel when it isn't the general chat. When only
//             the general chat is left, the admin chooses: use it, or a new read-only #welcome (opts.welcome)
//             → welcome card on
//   goodbye   the same channel as the welcome card, when not set
//   level-ups the general chat, when not set
//   AutoMod   on, with its default rules (and Discord's own AutoMod rules, like /automod enable)
//   raid      the raid shield on (it only alerts by default: the admin picks stronger actions on the dashboard)
// Left to the admin on purpose: the member role (it hands rights to every newcomer), the staff role, verification.
// run(client, guild, opts) → { done, warn, missing, asks }. asks: [{ key: 'logs' | 'welcome', channel }] when the admin
// must choose; opts.logs / opts.welcome = { use: channelId } or { create: true } is that choice. Texts: setup.json (check.express_*).
// ═══════════════════════════════════════════════════════════════════════════
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const canPost = require('./canPost');
const audit = require('./server-audit');

const LOG_NAME = 'archon-logs';

function settingsRow(db, gid) {
    try { return db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(gid) || {}; } catch { return {}; }
}
const exists = (guild, id) => !!(id && guild.channels.cache.has(String(id)));
const writable = (guild, ch, feature) => {
    try { return !!ch && canPost.diagnose(guild, ch, guild.members.me, canPost.neededFor(feature)).ok; } catch { return false; }
};
const found = (guild, key, feature) => {
    const id = audit.foundChannel(guild, key);
    const ch = id ? guild.channels.cache.get(id) : null;
    return ch && (!feature || writable(guild, ch, feature)) ? ch : null;
};

// A channel the staff already keep to themselves (#moderator-only, #staff…): hidden from @everyone, ARCHON can write there
const STAFF_NAME = /(mod|staff|admin|moder|equipe|team|管理|版主|مشرف|إدار)/i;
function staffChannel(guild) {
    return [...guild.channels.cache.values()]
        .filter((c) => c.type === ChannelType.GuildText && STAFF_NAME.test(audit.readableName ? audit.readableName(c.name) : c.name))
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
        .find((c) => !canPost.isPublic(guild, c) && writable(guild, c, 'modlog')) || null;
}

// a staff-only text channel for ARCHON's logs: hidden from @everyone, open to ARCHON and to the staff roles
// parentId: create it in that category (beside the staff's own channel), so it sits with the staff
async function createLogChannel(guild, parentId = null) {
    const me = guild.members.me;
    if (!me?.permissions?.has(P.ManageChannels)) return { missing: 'Manage Channels' };
    const staff = audit.roles(guild).staff.filter((r) => !r.admin).slice(0, 10);   // admins see every channel anyway
    const overwrites = [
        { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
        { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory] },
        ...staff.map((r) => ({ id: r.id, allow: [P.ViewChannel, P.ReadMessageHistory] })),
    ];
    const parent = parentId && guild.channels.cache.get(String(parentId))?.type === ChannelType.GuildCategory ? String(parentId) : undefined;
    const ch = await guild.channels.create({ name: LOG_NAME, type: ChannelType.GuildText, parent, permissionOverwrites: overwrites, reason: 'ARCHON express setup: a staff-only channel for its logs' });
    return { ch };
}

// a channel every member reads but only ARCHON writes in: welcome and goodbye cards without the chat around them
const CHAT_NAME = /(general|chat|lounge|discussion|talk|main|聊天|عام|دردشة)/i;
async function createWelcomeChannel(guild, parentId = null) {
    const me = guild.members.me;
    if (!me?.permissions?.has(P.ManageChannels)) return { missing: 'Manage Channels' };
    const parent = parentId && guild.channels.cache.get(String(parentId))?.type === ChannelType.GuildCategory ? String(parentId) : undefined;
    const ch = await guild.channels.create({
        name: 'welcome', type: ChannelType.GuildText, parent, reason: 'ARCHON express setup: a channel for welcome cards',
        permissionOverwrites: [
            { id: guild.roles.everyone.id, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages] },
            { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory] },
        ],
    });
    return { ch };
}

async function run(client, guild, opts = {}) {
    const db = client.db;
    const set = (name, value) => client.updateServerSetting(guild.id, name, value);
    const s = settingsRow(db, guild.id);
    const done = [];
    const warn = [];   // done, but something still needs the admin (shown with a warning icon)
    const missing = new Set();

    // ── logs ──
    const asks = [];
    let ask = null;
    if (!exists(guild, s.mod_log_channel)) {
        let ch = found(guild, 'modlog', 'modlog');
        let created = false;
        // no log channel yet, but the staff have their own channel: the admin picks (use it, or create beside it)
        const staff = ch ? null : staffChannel(guild);
        const chosen = opts.logs?.use ? guild.channels.cache.get(String(opts.logs.use)) : null;
        if (!ch && chosen && !canPost.isPublic(guild, chosen) && writable(guild, chosen, 'modlog')) ch = chosen;
        if (!ch && staff && !opts.logs?.create) { ask = { key: 'logs', channel: staff.id }; asks.push(ask); }
        if (!ch && !ask) {
            try {
                const r = await createLogChannel(guild, staff?.parentId || null);
                if (r.missing) missing.add(r.missing);
                ch = r.ch || null;
                created = !!r.ch;
            } catch (e) { console.error('[EXPRESS] log channel:', e.message); }
        }
        if (ch) {
            set('modlog', ch.id);
            if (!exists(guild, s.log_channel)) set('log', ch.id);
            done.push({ key: created ? 'logsCreated' : 'logsFound', vars: { channel: `<#${ch.id}>` } });
        }
    }

    // ── rules (Discord's own rules channel first) ──
    let rulesCh = exists(guild, s.rules_channel) ? guild.channels.cache.get(String(s.rules_channel)) : null;
    if (!rulesCh) {
        rulesCh = (guild.rulesChannelId && guild.channels.cache.get(guild.rulesChannelId)) || found(guild, 'rules');
        if (rulesCh) { set('rules', rulesCh.id); done.push({ key: 'rules', vars: { channel: `<#${rulesCh.id}>` } }); }
    }
    // the rules channel is often read-only for everyone: say now if ARCHON can't write there, before /rules panel fails
    if (rulesCh && !writable(guild, rulesCh, 'rules')) warn.push({ key: 'rulesNoWrite', vars: { channel: `<#${rulesCh.id}>` } });

    // ── general chat ──
    let general = exists(guild, s.general_channel) ? guild.channels.cache.get(String(s.general_channel)) : null;
    if (!general) {
        general = found(guild, 'general', 'levelup-milestone');
        if (general) { set('general', general.id); done.push({ key: 'general', vars: { channel: `<#${general.id}>` } }); }
    }

    // ── welcome and goodbye (left alone when an admin switched them off) ──
    // The system channel is very often the general chat: welcome cards there flood the conversation, so a channel
    // named for welcomes comes first, and the general chat is only used when the admin says so.
    let welcomeId = exists(guild, s.welcome_channel) ? String(s.welcome_channel) : null;
    if (!welcomeId && s.welcome_enabled !== 0) {
        const sysCh = guild.systemChannel && writable(guild, guild.systemChannel, 'welcome') ? guild.systemChannel : null;
        const isChat = (c) => !!c && (c.id === general?.id || CHAT_NAME.test(audit.readableName(c.name)));
        const chat = general && writable(guild, general, 'welcome') ? general : (isChat(sysCh) ? sysCh : null);
        let ch = found(guild, 'welcome', 'welcome') || (sysCh && !isChat(sysCh) ? sysCh : null);
        const chosen = opts.welcome?.use ? guild.channels.cache.get(String(opts.welcome.use)) : null;
        if (!ch && chosen && writable(guild, chosen, 'welcome')) ch = chosen;
        if (!ch && opts.welcome?.create) {
            try {
                const r = await createWelcomeChannel(guild, chat?.parentId || null);
                if (r.missing) missing.add(r.missing);
                else if (r.ch) ch = r.ch, ch.archonMade = true;
            } catch (e) { console.error('[EXPRESS] welcome channel:', e.message); missing.add('Manage Channels'); }
        }
        if (!ch && chat && !opts.welcome?.create) asks.push({ key: 'welcome', channel: chat.id });
        if (ch) {
            set('welcome', ch.id);
            set('welcome_enabled', '1');
            welcomeId = ch.id;
            done.push({ key: ch.archonMade ? 'welcomeCreated' : 'welcome', vars: { channel: `<#${ch.id}>` } });
        }
    }
    if (welcomeId && !exists(guild, s.goodbye_channel) && s.goodbye_enabled !== 0) {
        set('goodbye', welcomeId);
        done.push({ key: 'goodbye', vars: { channel: `<#${welcomeId}>` } });
    }

    // ── level-ups in the general chat ──
    if (!exists(guild, s.levelup_channel) && general && writable(guild, general, 'levelup-milestone')) {
        set('levelupchan', general.id);
        done.push({ key: 'levelup', vars: { channel: `<#${general.id}>` } });
    }

    // ── AutoMod (with Discord's own rules) and the raid shield ──
    if (!(s.automod_enabled === 1 || s.automod_enabled === '1')) {
        try {
            const r = await require('../plugins/automod').setEnabled(client, guild, true);
            if (r?.ok) done.push({ key: 'automod' });
            for (const m of r?.missing || []) missing.add(m === 'ManageGuild' ? 'Manage Server' : m === 'ManageMessages' ? 'Manage Messages' : 'Timeout Members');
        } catch (e) { console.error('[EXPRESS] automod:', e.message); }
    }
    if (!(s.raid_enabled === 1 || s.raid_enabled === '1')) {
        try {
            db.prepare('INSERT OR IGNORE INTO server_settings (guild_id) VALUES (?)').run(guild.id);
            db.prepare('UPDATE server_settings SET raid_enabled = 1 WHERE guild_id = ?').run(guild.id);
            done.push({ key: 'raid' });
        } catch (e) { console.error('[EXPRESS] raid:', e.message); }
    }

    try { client.settings?.delete?.(guild.id); } catch { /* read fresh next time */ }
    console.log(`[EXPRESS] guild=${guild.id}: ${done.map((d) => d.key).join(', ') || 'nothing to do'}${missing.size ? ` · missing ${[...missing].join(', ')}` : ''}${asks.length ? ` · asks: ${asks.map((a) => a.key).join(', ')}` : ''}`);
    return { done, warn, missing: [...missing], asks, ask };
}

module.exports = { run, LOG_NAME };
