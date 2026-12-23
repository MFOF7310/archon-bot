'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// EXPRESS SETUP — "Set up the essentials for me", the one-tap button of /setup.
// Fills only what is missing or broken, never replaces a setting an admin chose, and never turns back on what an
// admin turned off. One pass, in this order:
//   logs      a private channel named like a log where ARCHON can write. Else the admin chooses between a private channel
//             the staff already has and a new #archon-logs (opts.logs). Without any private channel on the server, a new
//             #archon-logs that only the staff and ARCHON can see. A public channel is never picked on its own.
//             → moderation log, and server log when that is empty too
//   rules     Discord's own rules channel, or a channel named like one (never created)
//   general   a channel named like a general chat (never created)
//   welcome   a channel named like a welcome channel, else the system channel when it isn't the general chat. When only
//             the general chat is left, the admin chooses: use it, or a new read-only #welcome (opts.welcome)
//             → welcome card on
//   goodbye   the same channel as the welcome card, when not set
//   level-ups the general chat, when not set
//   AutoMod   on, at the level that fits the server: Community when Discord's Community features are on, else Essential
//   raid      the raid shield on (it only alerts by default: the admin picks stronger actions on the dashboard)
// Left to the admin on purpose: the member role (it hands rights to every newcomer), the staff role, verification.
//
// A channel that exists but is closed to ARCHON is never doubled in silence. What can be done depends on its reach:
//   ok        ARCHON can post there
//   blocked   ARCHON is in it but can't write (a read-only #welcome…): one tap, and ARCHON opens it to itself (setup-fix.js)
//   hidden    ARCHON isn't in it. Discord then gives a bot neither the channel's name nor the right to change anything
//             there, so the admin adds ARCHON by hand: the card says how, and ARCHON does the rest. On a Community server
//             Discord still says which channel is the moderators' own: #moderator-only, on a new server
// When ARCHON's own role lacks a permission on the whole server, no channel can make up for it: the card names it (missing).
//
// run(client, guild, opts) → { done, warn, missing, asks }. Texts: setup.json (check.express_*).
//   asks: [{ key: 'logs' | 'welcome', channel, reach, tried, create, menu }], when the admin must choose. channel is null
//   when ARCHON knows of no fitting one · tried: 'first' once the admin picked a channel ARCHON isn't in, 'again' when it
//   still isn't · create: a new channel is on offer · menu: there are private channels ARCHON can't name, let the admin pick
//   opts.logs / opts.welcome is the answer: { use: channelId, again } or { create: true }.
// ═══════════════════════════════════════════════════════════════════════════
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const canPost = require('./canPost');
const audit = require('./server-audit');
const fix = require('./setup-fix');
const { turnedOff } = require('./switches');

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

// ── what ARCHON can do in a channel (the header explains the three words). null: it could never post there ──
const REACH = { role_block: 'blocked', private: 'hidden' };
function reach(guild, ch, feature) {
    const d = canPost.diagnose(guild, ch, guild.members.me, canPost.neededFor(feature));
    return d.ok ? 'ok' : REACH[d.reason] || null;
}
// the easiest one first; channels that are equal keep their order (sort is stable)
const ORDER = ['ok', 'blocked', 'hidden'];
const easiest = (guild, list, feature) => list.map((c) => ({ ...c, reach: reach(guild, c.ch, feature) }))
    .filter((c) => c.reach).sort((a, b) => ORDER.indexOf(a.reach) - ORDER.indexOf(b.reach))[0] || null;
// what ARCHON's own role lacks on the whole server for this feature
const roleLacks = (guild, feature) => canPost.neededFor(feature).filter(([, bit]) => !guild.members.me?.permissions?.has(bit)).map(([name]) => name);
const canCreate = (guild) => !!guild.members.me?.permissions?.has(P.ManageChannels);

// The channel an admin picked: { ch, opened } once ARCHON can post there. Else { picked, warn }: a channel ARCHON isn't in
// is not an error, the next question says how to let it in.
async function take(guild, id, feature) {
    const ch = id && guild.channels.cache.get(String(id));
    if (!ch) return { warn: [] };
    const r = await fix.unblock(guild, ch, feature);
    if (r.ok) return { ch, opened: !r.already, warn: [] };
    return { picked: r.why ? ch : null, warn: r.why && r.why !== 'cantSee' ? [{ why: r.why, vars: { channel: `<#${ch.id}>` } }] : [] };
}

// Discord refuses a new channel in a category ARCHON can't open, and any permission ARCHON doesn't have itself
function parentFor(guild, id) {
    const cat = id && guild.channels.cache.get(String(id));
    return cat?.type === ChannelType.GuildCategory && cat.permissionsFor(guild.members.me)?.has([P.ViewChannel, P.ManageChannels]) ? cat.id : undefined;
}
const own = (guild, bits) => bits.filter((b) => guild.members.me.permissions.has(b));
const WRITE = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory];

// a staff-only text channel for ARCHON's logs: hidden from @everyone, open to ARCHON and to the staff roles
// parentId: create it in that category (beside the staff's own channel), so it sits with the staff
function createLogChannel(guild, parentId = null) {
    const staff = audit.roles(guild).staff.filter((r) => !r.admin).slice(0, 10);   // admins see every channel anyway
    return guild.channels.create({
        name: LOG_NAME, type: ChannelType.GuildText, parent: parentFor(guild, parentId), reason: 'ARCHON express setup: a staff-only channel for its logs',
        permissionOverwrites: [
            { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
            { id: guild.members.me.id, allow: own(guild, WRITE) },
            ...staff.map((r) => ({ id: r.id, allow: own(guild, [P.ViewChannel, P.ReadMessageHistory]) })),
        ],
    });
}

// a channel every member reads but only ARCHON writes in: welcome and goodbye cards without the chat around them
function createWelcomeChannel(guild, parentId = null) {
    return guild.channels.create({
        name: 'welcome', type: ChannelType.GuildText, parent: parentFor(guild, parentId), reason: 'ARCHON express setup: a channel for welcome cards',
        permissionOverwrites: [
            { id: guild.roles.everyone.id, allow: own(guild, [P.ViewChannel, P.ReadMessageHistory]), deny: [P.SendMessages] },
            { id: guild.members.me.id, allow: own(guild, WRITE) },
        ],
    });
}

// ── the logs: { ch, how, open } when it's settled, { ask } when the admin must choose; warn and missing say what failed ──
// The private channels that could hold them: named like a log first, then the staff's own (#staff, #moderator-only…)
const STAFF_NAME = /(mod|staff|admin|moder|equipe|team|管理|版主|مشرف|إدار)/i;
function logChannels(guild) {
    const logs = audit.matching(guild, 'modlog');
    // Community servers tell Discord which channel is the moderators' own: the only one ARCHON can point at without being in it
    const mods = [guild.publicUpdatesChannelId, guild.safetyAlertsChannelId].filter(Boolean).map(String);
    const staff = [...guild.channels.cache.values()]
        .filter((c) => c.type === ChannelType.GuildText && !logs.includes(c) && !canPost.isPublic(guild, c) && (mods.includes(c.id) || STAFF_NAME.test(audit.readableName(c.name))))
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
    return [...logs.map((ch) => ({ ch, isLog: true })), ...staff.map((ch) => ({ ch, isLog: false }))];
}

async function pickLogs(guild, answer = {}) {
    const lacks = roleLacks(guild, 'modlog');
    if (lacks.length) return { missing: lacks };
    const { ch, opened, picked, warn } = await take(guild, answer.use, 'modlog');
    // the admin's own choice stands, even a public channel: the card says who will read the logs there
    if (ch) return { ch, how: opened ? 'logsOpened' : 'logsFound', warn: canPost.isPublic(guild, ch) ? [{ key: 'logsPublic' }] : [] };
    const best = picked ? { ch: picked, reach: reach(guild, picked, 'modlog') } : easiest(guild, logChannels(guild), 'modlog');
    if (best?.isLog && best.reach === 'ok') return { ch: best.ch, how: 'logsFound' };
    const create = canCreate(guild);
    if (!answer.create) {
        // private channels ARCHON isn't in: it can't tell what they are for, so the admin may point at one in a menu
        const menu = [...guild.channels.cache.values()].some((c) => c.type === ChannelType.GuildText && c.id !== best?.ch.id && reach(guild, c, 'modlog') === 'hidden');
        const tried = picked || (best && !create) ? (answer.again ? 'again' : 'first') : null;
        if (best || menu) return { ask: { key: 'logs', channel: best?.ch.id || null, reach: best?.reach || 'hidden', tried, create, menu }, warn, missing: best || create ? [] : ['Manage Channels'] };
    }
    if (!create) return { missing: ['Manage Channels'], warn };
    const open = best ? null : audit.matching(guild, 'modlog', canPost.isPublic)[0];   // a #logs everyone reads: say why it wasn't used
    try {
        return { ch: await createLogChannel(guild, best?.ch.parentId), how: open ? 'logsCreatedOpen' : 'logsCreated', open, warn };
    } catch (e) {
        console.error('[EXPRESS] log channel:', e.message);
        return { warn: [...warn, { why: 'refused', vars: { channel: `#${LOG_NAME}` } }] };
    }
}

// ── the welcome card: same answers as pickLogs ──
// The system channel is very often the general chat: welcome cards there flood the conversation, so a channel
// named for welcomes comes first, and the general chat is only used when the admin says so.
const CHAT_NAME = /(general|chat|lounge|discussion|talk|main|聊天|عام|دردشة)/i;
async function pickWelcome(guild, general, answer = {}) {
    const lacks = roleLacks(guild, 'welcome');
    if (lacks.length) return { missing: lacks };
    const { ch, opened, warn } = await take(guild, answer.use, 'welcome');
    if (ch) return { ch, how: opened ? 'welcomeOpened' : 'welcome' };
    const named = easiest(guild, audit.matching(guild, 'welcome').map((c) => ({ ch: c })), 'welcome');
    if (named?.reach === 'ok') return { ch: named.ch, how: 'welcome' };
    // #welcome is often read-only for everyone, ARCHON included: a permission to add, not a second #welcome to create
    if (named?.reach === 'blocked') return { ask: { key: 'welcome', channel: named.ch.id, reach: 'blocked', tried: null, create: false, menu: false }, warn };
    const sysCh = guild.systemChannel && writable(guild, guild.systemChannel, 'welcome') ? guild.systemChannel : null;
    const isChat = (c) => !!c && (c.id === general?.id || CHAT_NAME.test(audit.readableName(c.name)));
    if (sysCh && !isChat(sysCh)) return { ch: sysCh, how: 'welcome', warn };
    const chat = general && writable(guild, general, 'welcome') ? general : sysCh;
    if (answer.create) {
        if (!canCreate(guild)) return { missing: ['Manage Channels'], warn };
        try { return { ch: await createWelcomeChannel(guild, chat?.parentId), how: 'welcomeCreated', warn }; } catch (e) {
            console.error('[EXPRESS] welcome channel:', e.message);
            return { warn: [...warn, { why: 'refused', vars: { channel: '#welcome' } }] };
        }
    }
    return chat ? { ask: { key: 'welcome', channel: chat.id, reach: 'ok', tried: null, create: canCreate(guild), menu: false }, warn } : { warn };
}

async function express(client, guild, opts) {
    const db = client.db;
    const set = (name, value) => client.updateServerSetting(guild.id, name, value);
    const s = settingsRow(db, guild.id);
    const done = [];
    const warn = [];   // done, but something still needs the admin (shown with a warning icon)
    const missing = new Set();

    const asks = [];
    // what pickLogs / pickWelcome answered: the notes for the card, then the channel when there is one
    const settle = (r) => {
        for (const m of r.missing || []) missing.add(m);
        warn.push(...(r.warn || []));
        if (r.ask) asks.push(r.ask);
        if (r.ch) done.push({ key: r.how, vars: { channel: `<#${r.ch.id}>`, ...(r.open && { open: `<#${r.open.id}>` }) } });
        return r.ch || null;
    };

    // ── logs ──
    if (!exists(guild, s.mod_log_channel)) {
        const ch = settle(await pickLogs(guild, opts.logs));
        if (ch) {
            set('modlog', ch.id);
            if (!exists(guild, s.log_channel)) set('log', ch.id);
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
    let welcomeId = exists(guild, s.welcome_channel) ? String(s.welcome_channel) : null;
    if (!welcomeId && s.welcome_enabled !== 0) {
        const ch = settle(await pickWelcome(guild, general, opts.welcome));
        if (ch) {
            set('welcome', ch.id);
            set('welcome_enabled', '1');
            welcomeId = ch.id;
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
    if (!(s.automod_enabled === 1 || s.automod_enabled === '1' || turnedOff(s, 'automod_enabled'))) {
        try {
            const r = await require('../plugins/automod').setEnabled(client, guild, true);
            if (r?.ok) done.push({ key: 'automod', vars: { level: r.level || 'essential' } });
            for (const m of r?.missing || []) missing.add(m === 'ManageGuild' ? 'Manage Server' : m === 'ManageMessages' ? 'Manage Messages' : 'Timeout Members');
        } catch (e) { console.error('[EXPRESS] automod:', e.message); }
    }
    if (!(s.raid_enabled === 1 || s.raid_enabled === '1' || turnedOff(s, 'raid_enabled'))) {
        try {
            db.prepare('INSERT OR IGNORE INTO server_settings (guild_id) VALUES (?)').run(guild.id);
            db.prepare('UPDATE server_settings SET raid_enabled = 1 WHERE guild_id = ?').run(guild.id);
            done.push({ key: 'raid' });
        } catch (e) { console.error('[EXPRESS] raid:', e.message); }
    }

    try { client.settings?.delete?.(guild.id); } catch { /* read fresh next time */ }
    console.log(`[EXPRESS] guild=${guild.id}: ${done.map((d) => d.key).join(', ') || 'nothing to do'}${missing.size ? ` · missing ${[...missing].join(', ')}` : ''}${asks.length ? ` · asks: ${asks.map((a) => a.key).join(', ')}` : ''}`);
    return { done, warn, missing: [...missing], asks };
}

// One run at a time per server. The card answers the tap before the channel exists, so a second tap in the meantime
// found nothing set yet and created #archon-logs twice.
const running = new Map();
function run(client, guild, opts = {}) {
    const mine = (running.get(guild.id) || Promise.resolve()).then(() => express(client, guild, opts));
    const tail = mine.catch(() => { /* the caller sees it; the next run goes on */ });
    running.set(guild.id, tail);
    tail.then(() => { if (running.get(guild.id) === tail) running.delete(guild.id); });
    return mine;
}

module.exports = { run, LOG_NAME };
