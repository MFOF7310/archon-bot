// ═══ ARCHON CG-223 — POSTCHECK ═══
// "Can I post here, and what should change if not?"
//   /postcheck [channel]   one channel: the permissions ARCHON uses there, what each one is for, and what blocks the missing ones
//   /postcheck all:True    the whole server: what to fix, one block per cause (lib/health-causes), then what works (Manage Server only)
//   .postcheck [#channel]  ·  .postcheck all
// Both have a "Check again" button, which also says how many things were fixed since the last check, and for admins
// "Fix it for me" when ARCHON can open the channel to itself (lib/setup-fix, the same repair as /setup).
// Same rules as the dashboard and the "couldn't post" alerts (lib/canPost, lib/health-route, lib/postProblems).
// Texts: lang/<locale>/postcheck.json (English and French written; the other languages fall back to English).
const { SlashCommandBuilder, ChannelType, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const cp = require('../lib/canPost');
const i18n = require('../lib/i18n');
const { card } = require('../lib/games/v2');
const { icon } = require('../lib/ui/icons');
const { slash } = require('../lib/cmd');

const T = (key, lang, vars) => i18n.t(`postcheck.${key}`, lang, vars);
const GREEN = 0x2ECC71, AMBER = 0xF0B232, RED = 0xE74C3C;
const ALL_WORDS = /^(all|tout|tous|everything)$/i;
const when = () => `<t:${Math.floor(Date.now() / 1000)}:R>`;
const botName = (me) => me?.roles?.botRole?.name || me?.displayName || 'ARCHON';

// "Check again": the id carries what to check, the card's language, where the command came from (s slash, p prefix) and,
// for the whole server, how many things were left to fix
const again = (what, lang, from, left = '') => new ButtonBuilder().setCustomId(`pcheck:${what}:${lang}:${from}:${left}`).setLabel(T('alertBtnCheck', lang)).setEmoji(icon('refresh')).setStyle(ButtonStyle.Secondary);

// "Fix it for me": ARCHON gives itself what's turned off there (lib/setup-fix), for itself alone. Admins only.
const fixer = (what, lang, from, label, left = '') => new ButtonBuilder().setCustomId(`pcheck:fix-${what}:${lang}:${from}:${left}`).setLabel(label).setEmoji(icon('fix')).setStyle(ButtonStyle.Success);
// Why one couldn't be repaired: the same sentences as /setup's repair
const whyNot = (channelId, why, lang) => i18n.t('setup.check.fix_failed', lang, { channel: `<#${channelId}>`, why: i18n.t(`setup.check.fix_why_${why}`, lang) });

// The permissions ARCHON uses in a channel, and what each one is for.
const LIST = [['view', 'useCore'], ['send', 'useCore'], ['embed', 'useEmbeds'], ['files', 'useFiles'], ['history', 'useReplies'], ['emojis', 'useEmojis']];

// where: the message or interaction the card is shown in (ARCHON's own icons only where it may use them)
// The permissions that count in this channel: [permission, what it's for]
function uses(channel) {
    const voice = [2, 13].includes(channel.type);   // a voice or stage channel: its chat only opens to those who can connect
    return (voice ? [LIST[0], ['connect', 'useCore'], ...LIST.slice(1)] : LIST)
        .filter(([key]) => key !== 'emojis' || require('../lib/emoji-check').anyOnServer())   // its own app emojis work everywhere
        .map(([key, use]) => [key === 'send' && channel.isThread?.() ? cp.PERMS.sendThreads : cp.PERMS[key], use]);
}
// The ones ARCHON lacks there. In a channel it can't see, nothing else works either
function missingIn(guild, channel) {
    const perms = typeof channel?.permissionsFor === 'function' ? channel.permissionsFor(guild.members.me) : null;
    if (!perms) return [];
    const seen = !!perms.has(cp.PERMS.view[1]);
    return uses(channel).map(([p]) => p).filter((p) => !(seen && perms.has(p[1])));
}

// admin: the reader may let ARCHON repair it · note: what a repair just did
function oneChannel(guild, channel, lang, hint, where, from = 's', admin = false, note = null) {
    const me = guild.members.me;
    const target = channel ? String(channel) : T('alertNoChannel', lang);
    const vars = (d) => ({ channel: target, bot: botName(me), perms: cp.localize(d.missing || [], lang).join(', '), role: d.role || T('someRole', lang) });
    const explain = (d) => `${T(cp.isSelf(me, d.blocker) ? 'whySelf' : cp.keyFor('why', d.reason), lang, vars(d))}\n\n${T(cp.keyFor('fix', d.reason), lang, vars(d))}`;

    // the permissions, essential ones first (one line when they agree), then each one a feature needs
    const perms = channel && typeof channel.permissionsFor === 'function' ? channel.permissionsFor(me) : null;
    const thread = !!channel?.isThread?.();
    const core = [], extra = [], missing = missingIn(guild, channel);
    if (perms) for (const [p, use] of uses(channel)) (use === 'useCore' ? core : extra).push({ has: !missing.includes(p), name: cp.localize([p[0]], lang)[0], use });
    const mark = (has) => icon(has ? 'round_ok' : 'round_no', where);
    const lines = [];
    if (core.length) {
        lines.push(`-# ${T('groupCore', lang)}`);
        if (core.every((c) => c.has === core[0].has)) lines.push(`${mark(core[0].has)} ${core.map((c) => `**${c.name}**`).join(' · ')}`);
        else for (const c of core) lines.push(`${mark(c.has)} **${c.name}**`);
    }
    if (extra.length) {
        lines.push(`-# ${T('groupFeature', lang)}`);
        for (const c of extra) lines.push(`${mark(c.has)} **${c.name}** · ${T(c.use, lang)}`);
    }
    const list = lines.length ? [{ rule: true }, { text: lines.join('\n') }] : [];
    const total = core.length + extra.length;
    const sub = [total ? T('countOf', lang, { ok: total - missing.length, total }) : null, T('checkedShort', lang, { when: when() })].filter(Boolean).join(' · ');
    const head = (title) => ({ text: `### ${title}\n-# ${sub}${note ? `\n${note}` : ''}` });
    // d: what's wrong. ARCHON can only repair a permission turned off in this channel, and only if it may edit the channel's permissions
    const foot = (d = null) => {
        const blocked = d?.reason === 'role_block' && admin, may = blocked && require('../lib/setup-fix').mayEditPerms(guild, thread ? channel.parent : channel);
        const buttons = channel?.id ? [...(may ? [fixer(channel.id, lang, from, T('fixBtn', lang))] : []), again(channel.id, lang, from)] : [];
        return [{ text: `-# ${blocked && !may ? `${T('fixNeeds', lang, { perm: manageRoles(lang) })}\n-# ` : ''}${hint}` }, ...(buttons.length ? [{ row: new ActionRowBuilder().addComponents(buttons) }] : [])];
    };

    // first: can ARCHON post here at all?
    let coreCheck = cp.diagnose(guild, channel, me, [cp.PERMS.view, cp.PERMS.send]);
    // a channel it can't see: everything it will use there is named now, so the admin goes to the settings once
    if (coreCheck.reason === 'private' && missing.length) coreCheck = cp.diagnose(guild, channel, me, missing);
    if (!coreCheck.ok) return card(RED, [head(`${icon('round_no', where)} ${T('noTitle', lang, { channel: target })}`), ...list, { rule: true }, { text: explain(coreCheck) }, ...foot(missing.length ? cp.diagnose(guild, channel, me, missing) : coreCheck)]);
    if (!missing.length) return card(GREEN, [head(`${icon('round_ok', where)} ${T('okTitle', lang, { channel: target })}`), ...list, ...foot()]);
    // it posts, but some things will not work here: name what blocks them
    const d = cp.diagnose(guild, channel, me, missing);
    return card(AMBER, [head(`${icon('warn', where)} ${T('limitTitle', lang, { channel: target })}`), ...list, ...(d.ok ? [] : [{ rule: true }, { text: explain(d) }]), ...foot(d)]);
}

const manageRoles = (lang) => ({ fr: 'Gérer les rôles', zh: '管理身份组' })[lang] || 'Manage Roles';   // as Discord names it

const LIMIT = 3400;   // Discord refuses a card with more than 4000 characters of text: the last causes give way to a count

// left: how many things there were to fix at the last check (the "Check again" button), or null · note: what a repair just did
function allChannels(guild, db, lang, where, from = 's', left = null, note = null) {
    let row = {};
    try { row = db?.prepare?.('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch { row = {}; }
    const h = require('../lib/health-route').build(guild, row, lang, db), fix = require('../lib/health-causes').fixable(guild, h);
    const cmd = (name) => slash(guild.client || global.client, name, { guild });
    const list = require('../lib/health-causes').causes(guild, h, lang, cmd);
    const todo = list.filter((c) => c.level === 'no').length, limits = list.some((c) => c.level === 'warn');

    const vars = { when: when(), count: todo };
    const state = todo ? T(todo === 1 ? 'allProblemOne' : 'allProblemMany', lang, vars) : T(limits ? 'allWarnOnly' : 'allOk', lang, vars);
    const done = left > todo ? ` · ${T('fixedSince', lang, { n: left - todo })}` : '';
    const items = [{ text: `### ${T('allTitle', lang, { guild: guild.name })}\n-# ${state}${done}` }, ...(note ? [{ rule: true }, { text: note }] : [])];
    let size = 0, shown = 0;
    for (const c of list) {
        const text = [`${icon({ info: 'history', no: 'round_no' }[c.level] || c.level, where)} **${c.title}**`, c.affects && c.affects.split('\n').map((x) => `-# ${x}`).join('\n'), c.fix].filter(Boolean).join('\n');
        if (size + text.length > LIMIT || shown === 12) break;
        size += text.length;
        shown++;
        items.push({ rule: true }, { text });
    }
    if (shown < list.length) items.push({ rule: true }, { text: `-# ${T('restOnDashboard', lang, { n: list.length - shown })}` });

    if (fix.cannot) items.push({ text: `-# ${T('fixNeeds', lang, { perm: manageRoles(lang) })}` });

    // what works, on one line once something is wrong (real channels: two settings can share one)
    const ids = (list) => new Set(list.map((c) => c.channelId)), off = ids(h.channels.filter((c) => c.status !== 'ok' || c.soft?.length)), used = ids(h.channels).size;
    const works = [['Channels', used - off.size, used],
        ['Perms', h.permissions.filter((p) => p.ok).length, h.permissions.length],
        ['Roles', h.roles.filter((r) => r.status === 'ok').length, h.roles.length + (h.roleGaps?.length || 0)]].filter(([, ok]) => ok);
    const lines = works.map(([k, ok, total]) => (ok === total ? `${icon('round_ok', where)} ${T(`sum${k}Ok${ok === 1 ? 'One' : ''}`, lang, { n: ok })}` : null)).filter(Boolean);
    const part = works.filter(([, ok, total]) => ok < total).map(([k, ok, total]) => `${icon('round_ok', where)} ${T(`part${k}`, lang, { ok, total })}`);
    const good = [...lines, ...part];
    if (!h.channels.length) good.push(`${T('noChannels', lang)} ${cmd('channels view')}`);
    if (good.length) items.push({ rule: true }, { text: good.join('\n') });

    const { dashboardUrl } = require('../lib/postProblems');
    const n = fix.can.length, label = n === 1 && todo === 1 ? T('fixBtn', lang) : T(n === 1 ? 'fixBtnOne' : 'fixBtnMany', lang, { n });
    items.push({ row: new ActionRowBuilder().addComponents(...(n ? [fixer('all', lang, from, label, todo)] : []), again('all', lang, from, todo),
        new ButtonBuilder().setURL(dashboardUrl(guild.id)).setLabel(T('alertBtnDashboard', lang)).setEmoji(icon('dashboard')).setStyle(ButtonStyle.Link)) });
    return card(todo ? RED : limits ? AMBER : GREEN, items);
}

const isAdmin = (perms) => !!perms?.has?.(PermissionFlagsBits.ManageGuild);

// The line under a channel's card: how to check the whole server
const hintOf = (client, guild, lang, from) => T(from === 'p' ? 'allHintPrefix' : 'allHintSlash', lang, { prefix: client.getServerSettings?.(guild.id)?.prefix || '.', cmd: slash(client, 'postcheck', { guild }) });

module.exports = {
    name: 'postcheck',
    aliases: ['checkperms', 'canipost', 'accesscheck'],
    description: '🔍 Check whether I can post in a channel, or in every channel I use here',
    category: 'CONFIG',
    cooldown: 3000,
    usage: '.postcheck [#channel] | .postcheck all',
    examples: ['.postcheck', '.postcheck #welcome', '.postcheck all'],

    data: new SlashCommandBuilder()
        .setName('postcheck')
        .setDescription('🔍 Check whether I can post in a channel, or in every channel I use here')
        .addChannelOption(o => o.setName('channel').setDescription('Channel to check (default: this one)').setRequired(false)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.PublicThread,
                ChannelType.PrivateThread, ChannelType.AnnouncementThread ?? 10, ChannelType.GuildForum))
        .addBooleanOption(o => o.setName('all').setDescription('Check every channel I use on this server (admins)').setRequired(false)),

    run: async (client, message, args, db, serverSettings, usedCommand, lang) => {
        lang = lang || require('../lib/pick-lang').pickLang(client, message.guild?.id, message, message.author?.id);
        if (!message.guild) return;
        try {
            if (ALL_WORDS.test(String(args?.[0] || ''))) {
                if (!isAdmin(message.member?.permissions) && message.author.id !== message.guild.ownerId) return message.reply(T('adminsOnlyAll', lang)).catch(() => {});
                return message.reply(allChannels(message.guild, db || client.db, lang, message, 'p')).catch((e) => console.error('[POSTCHECK] all:', e.message));
            }
            const target = message.mentions.channels.first() || message.channel;
            return message.reply(oneChannel(message.guild, target, lang, hintOf(client, message.guild, lang, 'p'), message, 'p', isAdmin(message.member?.permissions) || message.author.id === message.guild.ownerId)).catch((e) => console.error('[POSTCHECK] one:', e.message));
        } catch (e) {
            console.error('[POSTCHECK]', e.message);
            return message.reply(T('alertUnavailable', lang)).catch(() => {});
        }
    },

    execute: async (interaction, client) => {
        const lang = i18n.slashLang(interaction);
        if (!interaction.guild) return interaction.reply({ content: T('alertUnavailable', lang), flags: 64 }).catch(() => {});
        const ephemeral = (payload) => ({ ...payload, flags: payload.flags | 64 });
        try {
            if (interaction.options.getBoolean('all')) {
                if (!isAdmin(interaction.memberPermissions) && interaction.user.id !== interaction.guild.ownerId) {
                    return interaction.reply({ content: T('adminsOnlyAll', lang), flags: 64 });
                }
                return await interaction.reply(ephemeral(allChannels(interaction.guild, client.db, lang, interaction)));
            }
            const target = interaction.options.getChannel('channel') || interaction.channel;
            return await interaction.reply(ephemeral(oneChannel(interaction.guild, target, lang, hintOf(client, interaction.guild, lang, 's'), interaction, 's', isAdmin(interaction.memberPermissions) || interaction.user.id === interaction.guild.ownerId)));
        } catch (e) {
            console.error('[POSTCHECK]', e.message);
            if (!interaction.replied) return interaction.reply({ content: T('alertUnavailable', lang), flags: 64 }).catch(() => {});
        }
    },

    // "Check again" and "Fix it for me": the same card, with what is true now (after the repair, for the second)
    handleComponent: async (interaction, client) => {
        const [, action, lang, from, left] = interaction.customId.split(':');
        const guild = interaction.guild;
        if (!guild) return;
        const fixing = action.startsWith('fix-'), what = fixing ? action.slice(4) : action;
        const admin = isAdmin(interaction.memberPermissions) || interaction.user.id === guild.ownerId;
        if (!admin && (fixing || what === 'all')) return interaction.reply({ content: T(fixing ? 'alertAdminsOnly' : 'adminsOnlyAll', lang), flags: 64 });
        await interaction.deferUpdate();
        const { unblock } = require('../lib/setup-fix');

        if (what !== 'all') {
            const channel = guild.channels.cache.get(what) || await guild.channels.fetch(what).catch(() => null);
            let note = null;
            if (fixing && channel) {
                const off = missingIn(guild, channel);
                const r = off.length ? await unblock(guild, channel, off) : { ok: true, already: true };
                if (r.ok && !r.already) note = `${icon('round_ok', interaction)} ${T('fixedHere', lang, { perms: cp.localize(off.map(([name]) => name), lang).join(', ') })}`;
                else if (r.why) note = `${icon('warn', interaction)} ${whyNot(channel.id, r.why, lang)}`;
                console.log(`[POSTCHECK] fix guild=${guild.id} channel=${channel.id} by=${interaction.user.id}: ${r.ok ? 'ok' : r.why}`);
            }
            return interaction.editReply(oneChannel(guild, channel, lang, hintOf(client, guild, lang, from), interaction, from, admin, note));
        }

        let note = null;
        if (fixing) {
            let row = {};
            try { row = client.db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch { row = {}; }
            const done = [], failed = [];
            for (const [id, features] of require('../lib/health-causes').fixable(guild, require('../lib/health-route').build(guild, row, lang, client.db)).can) {
                let bad = null;
                for (const feature of features) { const r = await unblock(guild, guild.channels.cache.get(id), feature); if (!r.ok) bad = r.why || 'refused'; }
                (bad ? failed : done).push([id, bad]);
            }
            console.log(`[POSTCHECK] fix guild=${guild.id} by=${interaction.user.id}: ${done.length} ok, ${failed.length} failed`);
            const lines = failed.slice(0, 5).map(([id, why]) => `${icon('warn', interaction)} ${whyNot(id, why, lang)}`);
            if (done.length) lines.unshift(`${icon('round_ok', interaction)} ${T('fixedAll', lang, { channels: done.slice(0, 10).map(([id]) => `<#${id}>`).join(' ') + (done.length > 10 ? ` ${T('cause.more', lang, { n: done.length - 10 })}` : '') })}`);
            note = lines.join('\n') || null;
        }
        return interaction.editReply(allChannels(guild, client.db, lang, interaction, from, Number(left) || 0, note));
    },

    _oneChannel: oneChannel,
    _allChannels: allChannels,
};
