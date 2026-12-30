// lib/canPost.js — ARCHON CG-223
// Can ARCHON post in this channel, and if not, exactly why? One rule set for the bot, .postcheck, the dashboard health card and safeSend.
//   diagnose(guild, channel, me, needed?, opts?) → { ok } or { ok:false, reason, key, missing, role, blocker }. Never throws.
//   log(guild, channel, me, context, needed?)     → diagnose, one console line per boot, and the failure journal (lib/postProblems)
//   isPublic(guild, channel)                      → can ordinary members see it? (@everyone, or the role all members get)
//   needsOf(payload, { reply })                   → what a message really needs: embeds → Embed Links, files → Attach Files, a reply → Read Message History
//   featureOf(setting)                            → what ARCHON does in the channel a setting points at (log_channel → 'serverlog')
// Reasons: private · role_block · missing_perm · gone · wrong_type · thread_locked · timeout
//   (safeSend adds "refused": Discord said no although the check passed)
// When ARCHON's own member or the channel's permissions are not available, the answer is { ok: true, unverified: true }:
// the send itself then decides, and a refusal is still recorded by safeSend.
const { PermissionFlagsBits: F } = require('discord.js');

const PERMS = {
    view: ['View Channel', F.ViewChannel],
    send: ['Send Messages', F.SendMessages],
    sendThreads: ['Send Messages in Threads', F.SendMessagesInThreads],
    embed: ['Embed Links', F.EmbedLinks],
    files: ['Attach Files', F.AttachFiles],
    history: ['Read Message History', F.ReadMessageHistory],
    emojis: ['Use External Emojis', F.UseExternalEmojis],
    threads: ['Manage Threads', F.ManageThreads],
    manageChannels: ['Manage Channels', F.ManageChannels],
    moveMembers: ['Move Members', F.MoveMembers],
    connect: ['Connect', F.Connect],
    invite: ['Create Invite', F.CreateInstantInvite],
    manageGuild: ['Manage Server', F.ManageGuild],
};

// ARCHON posts text and Components V2 cards, and Discord doesn't ask for Embed Links on those ("by design",
// github.com/discord/discord-api-docs/issues/8462). Only a classic embed needs it: the feature that still sends one says so below.
const NEEDED = [PERMS.view, PERMS.send];
// Sends that upload a card/image need Attach Files on top of the base pair.
const CARD_NEEDED = [...NEEDED, PERMS.files];
// A reply quotes the member's message, and Discord refuses it without Read Message History.
const REPLY_NEEDED = [PERMS.view, PERMS.send, PERMS.history];

const REASON_SUFFIX = {
    private: 'Private', role_block: 'RoleBlock', missing_perm: 'MissingPerm',
    gone: 'Gone', wrong_type: 'WrongType', thread_locked: 'ThreadLocked', timeout: 'Timeout', refused: 'Refused',
};
const REASONS = Object.keys(REASON_SUFFIX);
const keyFor = (prefix, reason) => prefix + (REASON_SUFFIX[reason] || 'Private');

const fail = (reason, extra = {}) => ({ ok: false, reason, key: keyFor('cantPost', reason), missing: [], role: null, blocker: null, ...extra });

const isThread = (ch) => (typeof ch?.isThread === 'function' ? ch.isThread() : [10, 11, 12].includes(ch?.type));
// Forums, media channels and categories hold posts or channels, not messages.
const holdsMessages = (ch) => typeof ch?.send === 'function' && (typeof ch.isTextBased === 'function' ? ch.isTextBased() : true);
// An administrator can't be timed out, even with a date left on its profile.
const timedOut = (me) => {
    const until = me?.communicationDisabledUntilTimestamp;
    return typeof until === 'number' && until > Date.now() && !me.permissions?.has?.(F.Administrator);
};
const KEPT = new Set([F.ViewChannel, F.ReadMessageHistory]);   // all a timed-out member keeps

// Discord ignores every other permission of a channel ARCHON can't view, and of a voice channel it can't connect to
// (its docs call them implicit permissions): those two always come with the rest, whatever the caller asked for.
// Kick, ban, timeouts and Manage Server belong to the server, not to a channel: they work from anywhere.
const SERVER_WIDE = new Set([F.KickMembers, F.BanMembers, F.ModerateMembers, F.ManageGuild]);
const VOICE = new Set([2, 13]);   // voice and stage channels
const notInvited = (ch) => ch?.type === 12 && ch.joined === false;   // a private thread opens only to its members and to those who manage threads
function withAccess(needed, channel) {
    const here = needed.filter(([, bit]) => !SERVER_WIDE.has(bit));
    const access = here.length ? [PERMS.view] : [];
    if (VOICE.has(channel?.type) && here.some(([, bit]) => bit !== F.ViewChannel)) access.push(PERMS.connect);
    if (here.length && notInvited(channel)) access.push(PERMS.threads);
    return [...access, ...needed.filter(([, bit]) => !access.some((a) => a[1] === bit))];
}
// In a thread, "Send Messages" is "Send Messages in Threads"; everything else comes from the parent channel.
const adapt = (needed, thread) => (thread ? needed.map((p) => (p[1] === F.SendMessages ? PERMS.sendThreads : p)) : needed);

// Who takes the permission away, in the order Discord applies channel overwrites:
// ARCHON's own overwrite wins, then its roles (a deny that no allow cancels), then @everyone.
function findBlocker(guild, source, me, bits) {
    const ows = source?.permissionOverwrites?.cache;
    if (!ows || typeof ows.get !== 'function') return null;
    const has = (ow, side, bit) => !!ow?.[side]?.has?.(bit);
    const roleName = (id) => {
        const n = guild.roles?.cache?.get(id)?.name;
        return n ? (n.startsWith('@') ? n : '@' + n) : '@role';
    };
    const mine = ows.get(me.id);
    for (const bit of bits) {
        if (has(mine, 'deny', bit)) return { type: 'member', id: me.id, name: '@' + (me.displayName || me.user?.username || 'ARCHON') };
    }
    const roleOws = [...ows.values()].filter((ow) => ow.type === 0 && ow.id !== guild.id && me.roles?.cache?.has?.(ow.id));
    for (const bit of bits) {
        if (has(mine, 'allow', bit) || roleOws.some((ow) => has(ow, 'allow', bit))) continue;
        const denier = roleOws.find((ow) => has(ow, 'deny', bit));
        if (denier) return { type: 'role', id: denier.id, name: roleName(denier.id) };
    }
    const everyone = ows.get(guild.id);
    for (const bit of bits) {
        if (has(everyone, 'deny', bit)) return { type: 'everyone', id: guild.id, name: '@everyone' };
    }
    return null;
}

// The permission is turned off for ARCHON's own role or for ARCHON itself: "@Archon is blocking…" would sound like its own fault
const isSelf = (me, blocker) => !!blocker && (blocker.id === me?.id || blocker.id === me?.roles?.botRole?.id);

function diagnose(guild, channel, me, needed = NEEDED) {
    try {
        if (!channel) return fail('gone');
        me = me || guild?.members?.me;
        if (!guild || !me) return { ok: true, unverified: true };
        const asked = withAccess(Array.isArray(needed) && needed.length ? needed : NEEDED, channel);
        // Posting needs a channel that holds messages. Other checks (Manage Channels for slowmode, the ban/kick guards) do not.
        const posting = asked.some(([, bit]) => bit === F.SendMessages || bit === F.SendMessagesInThreads);
        if (posting && !holdsMessages(channel)) return fail('wrong_type', { channelType: channel.type });
        // Timed out, nothing works except seeing the channel and reading it.
        if (timedOut(me) && asked.some(([, bit]) => !KEPT.has(bit))) return fail('timeout', { until: me.communicationDisabledUntilTimestamp });

        const thread = isThread(channel);
        const want = adapt(asked, thread);
        const chPerms = typeof channel.permissionsFor === 'function' ? channel.permissionsFor(me) : null;
        if (!chPerms) return { ok: true, unverified: true };

        const names = (list) => list.map(([name]) => name);
        const lacks = want.filter(([, bit]) => !chPerms.has(bit));
        if (lacks.length === 0) {
            if (posting && thread && channel.locked && !chPerms.has(F.ManageThreads)) return fail('thread_locked', { missing: [PERMS.threads[0]] });
            return { ok: true };
        }

        // A channel ARCHON can't see. Since 16 November 2026 Discord says nothing more about it (the one overwrite it sends is
        // made up), so what else is closed there is unknown: everything needed is named, and one visit to the settings is enough.
        const onRole = (bit) => !!me.permissions?.has?.(bit);
        const lacking = (bit) => lacks.some((p) => p[1] === bit);
        const unseen = lacking(F.ViewChannel) ? onRole(F.ViewChannel) : notInvited(channel) && lacking(F.ManageThreads);
        if (unseen) return fail('private', { missing: names(want) });

        // Missing on the whole server: the role itself has to be fixed first. What this channel gives back is not missing here.
        const missingGuild = lacks.filter(([, bit]) => !onRole(bit));
        if (missingGuild.length) return fail('missing_perm', { missing: names(missingGuild) });

        // The role has it, so a channel overwrite takes it away: name the one that does.
        const blocker = findBlocker(guild, thread ? channel.parent : channel, me, lacks.map(([, bit]) => bit));
        return fail('role_block', { missing: names(lacks), role: blocker ? blocker.name : null, blocker });
    } catch (e) {
        console.error('[canPost] check failed:', e.message);
        return { ok: true, unverified: true };
    }
}

// Everything ARCHON uses in a channel: [permission, what it's for (lang/*/postcheck.json)]. The first ones are essential; without
// the others it still posts, with limits. One list for /postcheck on a channel, on the whole server, and the dashboard: each used
// to have its own, so the server could be all green while one of its channels was not.
const USES = [['view', 'useCore'], ['send', 'useCore'], ['embed', 'useEmbeds'], ['files', 'useFiles'], ['history', 'useReplies'], ['emojis', 'useEmojis']];
function usesOf(channel) {
    return (VOICE.has(channel?.type) ? [USES[0], ['connect', 'useCore'], ...USES.slice(1)] : USES)   // a voice channel's chat only opens to those who can connect
        .filter(([key]) => key !== 'emojis' || require('./emoji-check').anyOnServer())   // its own app emojis work everywhere
        .map(([key, use]) => [key === 'send' && isThread(channel) ? PERMS.sendThreads : PERMS[key], use]);
}
// The ones ARCHON lacks there. In a channel it can't see, nothing else works either
function missingIn(guild, channel) {
    const perms = typeof channel?.permissionsFor === 'function' ? channel.permissionsFor(guild?.members?.me) : null;
    if (!perms) return [];
    const seen = !!perms.has(F.ViewChannel);
    return usesOf(channel).map(([p]) => p).filter((p) => !(seen && perms.has(p[1])));
}
// What is lost without each of them: a key of lang/*/postcheck.json, "cause"
const LOSES = { 'Embed Links': 'loseEmbeds', 'Attach Files': 'loseFiles', 'Read Message History': 'loseReplies', 'Use External Emojis': 'loseEmojis' };

// What a message really needs, from what it carries.
function needsOf(payload, opts = {}) {
    const list = [PERMS.view, PERMS.send];
    const p = payload && typeof payload === 'object' ? payload : {};
    if (Array.isArray(p.embeds) && p.embeds.length) list.push(PERMS.embed);
    if (Array.isArray(p.files) && p.files.length) list.push(PERMS.files);
    if (opts.reply) list.push(PERMS.history);
    return list;
}

function consoleText(d) {
    switch (d.reason) {
        case 'private': return 'channel is private — add the ARCHON role to its permissions';
        case 'role_block': return `${d.role || 'an override'} is denying ${d.missing.join(', ')} — add the ARCHON role with allow`;
        case 'missing_perm': return `role missing ${d.missing.join(', ')} server-wide — Server Settings → Roles → ARCHON`;
        case 'gone': return 'the channel no longer exists';
        case 'wrong_type': return 'not a channel that holds messages (forum, media or category)';
        case 'thread_locked': return 'the thread is locked';
        case 'timeout': return 'ARCHON is timed out on this server';
        default: return d.reason;
    }
}

// Background sends: a console line once per boot, and the failure journal the admins and the dashboard read.
const warned = new Set();
function log(guild, channel, me, context = 'bot', needed = NEEDED) {
    const d = diagnose(guild, channel, me, needed);
    if (!d.ok) {
        const id = `${context}:${guild?.id}:${channel?.id}:${d.reason}`;
        if (!warned.has(id)) {
            warned.add(id);
            console.warn(`[canPost] ⛔ ${context} → #${channel?.name || channel?.id || '?'} (${guild?.name || guild?.id}) — ${consoleText(d)}`);
        }
    }
    // the failure journal the admins and the dashboard read (loaded here: it needs this file too)
    try { require('./postProblems').fromCheck(guild, channel, context, d); } catch (e) { console.error('[canPost] journal:', e.message); }
    return d;
}

// Localized permission names, as Discord's own fr/zh client shows them.
// Arabic and Bambara have no Discord interface: admins see the English labels, so those map to themselves.
const PERM_LOCALE = {
    fr: {
        'View Channel': 'Voir le salon', 'Send Messages': 'Envoyer des messages', 'Embed Links': 'Intégrer des liens',
        'Manage Channels': 'Gérer les salons', 'Manage Roles': 'Gérer les rôles', 'Attach Files': 'Joindre des fichiers',
        'Read Message History': 'Voir les anciens messages', 'Send Messages in Threads': 'Envoyer des messages dans les fils',
        'Use External Emojis': 'Utiliser des émojis externes', 'Manage Threads': 'Gérer les fils',
        'Move Members': 'Déplacer des membres', 'Connect': 'Se connecter', 'Create Invite': 'Créer une invitation',
    },
    zh: {
        'View Channel': '查看频道', 'Send Messages': '发送消息', 'Embed Links': '嵌入链接',
        'Manage Channels': '管理频道', 'Manage Roles': '管理身份组', 'Attach Files': '上传文件',
        'Read Message History': '阅读消息历史记录', 'Send Messages in Threads': '在子区中发送消息',
        'Use External Emojis': '使用外部表情符号', 'Manage Threads': '管理子区',
        'Move Members': '移动成员', 'Connect': '连接', 'Create Invite': '创建邀请',
    },
};
const localize = (names, lang) => (names || []).map((n) => (PERM_LOCALE[lang] || {})[n] || n);

// What each feature sends, for the checks that have no message in hand (.postcheck, the dashboard health card).
// safeSend does not use this table: it reads the message itself.
// Not listed: NEEDED (text or a Components V2 card without a file, which is most of them).
const FEATURE_NEEDED = {
    see: [PERMS.view],                                        // members are only pointed there
    welcome: CARD_NEEDED,                                     // these come with an image or a file
    goodbye: CARD_NEEDED,
    'levelup-milestone': CARD_NEEDED,
    'ticket-log': CARD_NEEDED,
    daily: [...NEEDED, PERMS.embed],                          // the reminder for closed DMs is still a classic embed
    // /tempvoice: create, move into and delete rooms in the hub's category (nothing is posted)
    tempvoice: [PERMS.view, PERMS.manageChannels, PERMS.moveMembers, PERMS.connect],
    // lib/rejoin-invite: a lasting link back in, for verification kicks and accepted appeals
    rejoin: [PERMS.invite, PERMS.manageGuild],
};
const neededFor = (feature) => FEATURE_NEEDED[feature] || NEEDED;

// What ARCHON does in the channel each setting points at (a feature above; not listed = NEEDED). One list for /setup,
// /channels, /postcheck and the dashboard: each kept its own, so the setup could tick a channel /postcheck refused.
const SETTING_FEATURE = {
    rules_channel: 'see', general_channel: 'see',             // /rules panel makes its own check when an admin runs it
    welcome_channel: 'welcome', goodbye_channel: 'goodbye', levelup_channel: 'levelup-milestone', level_channel: 'birthday',
    mod_log_channel: 'modlog', log_channel: 'serverlog', automod_log_channel: 'automod-log',
    ticket_transcript_channel: 'ticket-log', daily_channel: 'daily',
};
const featureOf = (setting) => SETTING_FEATURE[setting] || 'default';
// the other way round: the setting a feature posts to, or null
const settingOf = (feature) => ({ youtube: 'youtube_channel', tiktok: 'tiktok_channel' })[feature] || Object.keys(SETTING_FEATURE).find((s) => SETTING_FEATURE[s] === feature && feature !== 'see') || null;

// The roles this server gives to all its members: the automatic role and the one given once verified.
function memberRoles(guild) {
    try {
        const s = guild.client.db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {};
        const ids = [s.join_role_id, s.auto_role_id, s.member_role, s.verify_role_id].filter(Boolean).map(String);
        return [...new Set(ids)].map((id) => guild.roles.cache.get(id)).filter(Boolean);
    } catch { return []; }
}
// True when ordinary members can see the channel: fine for a welcome card, not for logs or transcripts.
// @everyone isn't enough: many servers hide everything from it and open the channels to a @Member role instead.
function isPublic(guild, ch) {
    const sees = (role) => { try { return !!ch?.permissionsFor?.(role)?.has(F.ViewChannel); } catch { return false; } };
    return sees(guild?.roles?.everyone) || memberRoles(guild).some(sees);
}

module.exports = {
    diagnose, usesOf, missingIn, LOSES, isSelf, log, keyFor, localize, neededFor, featureOf, settingOf, needsOf, isPublic,
    FEATURE_NEEDED, CARD_NEEDED, NEEDED, REPLY_NEEDED, PERMS, REASONS,
};
