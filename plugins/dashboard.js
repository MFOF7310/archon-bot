'use strict';
// ═══════════════════════════════════════════════════════
// ARCHON CG-223 — /dashboard and .dashboard
// One card, three states (V2, no coloured line):
//   - someone with Manage Server, and something needs them: what it is, the most urgent first, each with its button
//   - someone with Manage Server, and all is well: this week's numbers and the running giveaway
//   - anyone else: a small card. No problem of the server is shown, and no button to a page they can't open
// .dashboard is public, so it never shows a problem: /dashboard, which only the person sees, does.
// The website asks people to sign in with Discord (that cannot be skipped from a bot).
// Texts: lang/<locale>/dashboard.json. The "Fix" button (pp:check) is answered by lib/postProblems.js, also after a restart.
// ═══════════════════════════════════════════════════════
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const i18n = require('../lib/i18n');
const v2 = require('../lib/games/v2');
const mention = require('../lib/mentions');
const { pickLang } = require('../lib/pick-lang');
const { icon } = require('../lib/ui/icons');

const T = (lang, key, vars) => i18n.t('dashboard.' + key, lang, vars || {});
const LOCALE = { en: 'en-US', fr: 'fr-FR', zh: 'zh-CN', ar: 'ar-u-nu-latn' };
const num = (n, lang) => Number(n || 0).toLocaleString(LOCALE[lang] || 'en-US');
const plain = (s, max = 80) => String(s || '').replace(/https?:\/\/\S*/g, '').replace(/[*_~`|<>\\#[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const ago = (ms) => `<t:${Math.floor(Number(ms) / 1000)}:R>`;

// The website address: DASHBOARD_URL in .env if set, otherwise the current domain. A move to another domain is one line.
const siteBase = () => (process.env.DASHBOARD_URL || 'https://archon223.com').replace(/\/+$/, '');
const guildUrl = (guildId, page = '') => (/^\d{15,25}$/.test(String(guildId || '')) ? `${siteBase()}/dashboard/${guildId}${page ? '/' + page : ''}` : siteBase());
// The page of the website where each essential is set
const PAGE = { botRole: 'roles', rules: 'general', welcome: 'welcome', memberRole: 'roles', modlog: 'general' };

const row = (...buttons) => ({ row: new ActionRowBuilder().addComponents(buttons) });
const link = (label, url, kind, where) => {
    const b = new ButtonBuilder().setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Link).setURL(url);
    return kind ? b.setEmoji(icon(kind, where)) : b;
};
// Each part of the card is read on its own: one that fails is left out instead of breaking the card
const safe = (what, fn, otherwise = null) => { try { return fn(); } catch (e) { console.error(`[DASHBOARD] ${what}:`, e.message); return otherwise; } };

// ─── What needs an admin ───
// What is blocked right now, one entry per channel, role or permission: the same check as /postcheck all and the website.
// The journal of failed posts adds what really failed: "12 failed attempts" says more than "can't post". An entry of the
// journal that works again is left out.
function blocked(guild, db, lang) {
    const canPost = require('../lib/canPost'), pp = require('../lib/postProblems'), me = guild.members.me;
    const settings = db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {};
    const h = require('../lib/health-route').build(guild, settings, lang, db), out = new Map();
    const label = (setting) => i18n.t('postcheck.settings.' + setting, lang);
    for (const p of pp.list(db, guild.id)) {
        const needed = canPost.neededFor(p.feature), ch = p.channelId && guild.channels.cache.get(String(p.channelId));
        if (p.channelId && !ch) continue;   // deleted: if a setting still points at it, the check below says so
        const d = ch ? canPost.diagnose(guild, ch, me, needed) : { ok: needed.every(([, bit]) => me?.permissions?.has?.(bit)) };
        if (d.ok && p.reason !== 'refused') continue;   // 'refused': Discord said no although the permissions look right
        const id = String(p.channelId || p.feature);
        if (!out.has(id)) out.set(id, { id, name: pp.label(p.feature, lang), failed: p });
    }
    for (const c of h.channels) if (c.status !== 'ok' && !out.has(c.channelId)) out.set(c.channelId, { id: c.channelId, name: label(c.setting) });
    for (const p of h.permissions) if (!p.ok && !out.has(p.feature)) out.set(p.feature, { id: p.feature, name: i18n.t('postcheck.features.' + p.feature, lang) });
    // ARCHON's role under all the others blocks every role at once: the essentials already say it
    if (!h.hierarchy?.lowest) for (const r of h.roles) if (r.status !== 'ok' && !out.has(String(r.roleId))) out.set(String(r.roleId), { id: String(r.roleId), name: label(r.setting) });
    return [...out.values()];
}

// Open tickets nobody has claimed, the oldest first. A ticket whose channel was deleted by hand isn't waiting any more
function waiting(guild, db) {
    return db.prepare("SELECT channel_id, created_at FROM tickets WHERE guild_id = ? AND (status IS NULL OR status = 'open') AND (claimed_by IS NULL OR claimed_by = '') ORDER BY created_at").all(guild.id)
        .filter((x) => guild.channels.cache.has(x.channel_id));
}

// → { lines: one per thing to do, sure: false when a check failed (then the card doesn't say that all is well) }
function needs(client, db, guild, member, lang, where) {
    const pp = require('../lib/postProblems'), lines = [];
    const add = (kind, title, sub, button) => lines.push({ section: [`${icon(kind, where)} **${title}**\n-# ${sub}`, button] });

    const bad = safe('problems', () => blocked(guild, db, lang));
    if (bad?.length === 1 && bad[0].failed) {
        const p = bad[0].failed, channel = p.channelId ? `<#${p.channelId}>` : i18n.t('postcheck.alertNoChannel', lang);
        add('warn', pp.titleOf(p.feature, lang), p.count > 1 ? T(lang, 'missed', { channel, n: num(p.count, lang) }) : channel,
            new ButtonBuilder().setCustomId(`pp:check:${guild.id}:${p.feature}`).setLabel(T(lang, 'btn_fix')).setStyle(ButtonStyle.Secondary));
    } else if (bad?.length) {
        const names = [...new Set(bad.map((p) => plain(p.name)))];
        add('warn', T(lang, bad.length === 1 ? 'blockedOne' : 'blocked', { n: num(bad.length, lang) }), names.slice(0, 3).join(' · ') + (names.length > 3 ? ' …' : ''), link(T(lang, 'btn_see'), guildUrl(guild.id, 'overview')));
    }

    const tickets = safe('tickets', () => waiting(guild, db), []);   // no table yet: no ticket was ever opened
    if (tickets.length) {
        const mine = tickets.find((x) => guild.channels.cache.get(x.channel_id).permissionsFor?.(member)?.has(PermissionFlagsBits.ViewChannel));
        add('ticket', T(lang, tickets.length === 1 ? 'ticketsOne' : 'tickets', { n: num(tickets.length, lang) }),
            T(lang, tickets.length === 1 ? 'ticketsOneSub' : 'ticketsSub', { when: ago(tickets[0].created_at) }),
            link(T(lang, 'btn_open'), mine ? `https://discord.com/channels/${guild.id}/${mine.channel_id}` : guildUrl(guild.id, 'tickets')));
    }

    const core = safe('checklist', () => require('../lib/setup-checklist').compute(client, guild).items.filter((i) => i.level === 'core'));
    // a channel or a role already counted above isn't counted twice
    const left = (core || []).filter((i) => !i.done && !(i.detail && bad?.some((p) => p.id === String(i.detail))));
    if (left.length) {
        add('tool', T(lang, left.length === 1 ? 'essentialsOne' : 'essentials', { n: num(left.length, lang) }),
            left.map((i) => (i.key === 'botRole' ? i18n.t('bot.note_role', lang) : i18n.t(`setup.check.item_${i.key}`, lang))).join(' · '),
            link(T(lang, 'btn_set'), guildUrl(guild.id, PAGE[left[0].key])));
    }
    return { lines, sure: !!bad && !!core };
}

// ─── How the server is doing ───
function active(db, guild) {
    return db.prepare('SELECT COUNT(*) AS c FROM users WHERE guild_id = ? AND last_xp_gain > ?').get(guild.id, Date.now() - 7 * 86400000)?.c ?? 0;
}

function commandsLine(client, db, guild, lang, where) {
    const { week, pct } = require('./bot')._week(client, db, guild.id, client.getServerSettings?.(guild.id)?.timezone);
    if (!week.total) return null;
    const trend = T(lang, pct == null ? 'thisWeek' : pct > 0 ? 'more' : pct < 0 ? 'less' : 'same', { n: num(Math.abs(pct), lang) });
    return `${icon('stats', where)} ${T(lang, week.total === 1 ? 'commandsOne' : 'commands', { n: num(week.total, lang) })}${trend}`;
}

// The running giveaway that ends first, if this person can see its channel
function giveawayLine(db, guild, member, lang, where) {
    let all;
    try { all = db.prepare("SELECT * FROM giveaways WHERE guild_id = ? AND status = 'active' AND end_timestamp > ? ORDER BY end_timestamp").all(guild.id, Date.now()); } catch { return null; }   // no giveaway was ever made
    const seen = all.filter((g) => guild.channels.cache.get(g.channel_id)?.permissionsFor?.(member)?.has(PermissionFlagsBits.ViewChannel));
    const g = seen[0];
    if (!g) return null;
    const prize = g.amount > 0 ? i18n.t('giveaway.gxCreditsPrize', lang, { n: num(g.amount, lang) }) : plain(g.prize, 60);
    const name = g.message_id ? `[${prize}](https://discord.com/channels/${guild.id}/${g.channel_id}/${g.message_id})` : prize;
    const n = db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM giveaway_entries WHERE giveaway_id = ?').get(g.id).c;
    return `${icon('gift', where)} ${T(lang, n === 1 ? 'giveawayOne' : 'giveaway', { prize: name, n: num(n, lang), when: ago(g.end_timestamp) })}`
        + (seen.length > 1 ? ` ${T(lang, 'giveawayMore', { n: num(seen.length - 1, lang) })}` : '');
}

// where: the message or interaction it is shown in. alone: only this person sees the card
function card(client, db, guild, member, manages, alone, lang, where) {
    const face = guild.iconURL?.({ size: 128 }), name = plain(guild.name) || 'ARCHON';
    const head = (line) => (face ? { thumbnail: [`## ${name}\n${line}`, face] } : { text: `## ${name}\n${line}` });
    const total = guild.memberCount ?? 0, now = safe('active members', () => active(db, guild));
    const people = (bold) => {
        const text = T(lang, now == null ? 'members' : now === 0 ? 'activeNone' : now === 1 ? 'activeOne' : 'active', { members: num(total, lang), n: num(now, lang) });
        return bold ? text : text.replace(/\*\*/g, '');
    };
    const giveaway = safe('giveaway', () => giveawayLine(db, guild, member, lang, where));
    const open = () => link(T(lang, 'button'), guildUrl(guild.id), 'dashboard', where);

    if (!manages || !alone) return v2.card(null, [
        head(people(false)),
        { rule: true },
        ...(giveaway ? [{ text: giveaway }] : []),
        { text: `-# ${manages ? T(lang, 'private', { cmd: mention(client, 'dashboard') }) : T(lang, 'locked')}` },
        ...(manages ? [row(open())] : []),
    ]);

    const todo = needs(client, db, guild, member, lang, where);
    if (todo.lines.length) return v2.card(null, [
        head(T(lang, todo.lines.length === 1 ? 'needsOne' : 'needs', { n: num(todo.lines.length, lang) })),
        { rule: true }, ...todo.lines, { rule: true }, row(open()),
    ]);
    const facts = [`${icon('users', where)} ${people(true)}`, safe('commands', () => commandsLine(client, db, guild, lang, where)), giveaway].filter(Boolean);
    return v2.card(null, [
        head(T(lang, todo.sure ? 'fine' : 'intro')),
        { rule: true }, { text: facts.join('\n') }, { rule: true },
        row(open(), link(T(lang, 'btn_insights'), guildUrl(guild.id, 'insights'), 'stats', where)),
    ]);
}

const inDm = (lang) => ({ content: T(lang, 'dmText'), components: [new ActionRowBuilder().addComponents(link(T(lang, 'dmButton'), siteBase(), 'dashboard', null))] });
const EPHEMERAL = 1 << 6;

module.exports = {
    name: 'dashboard',
    aliases: ['db', 'dash'],
    description: '🌐 See what needs you on this server, and open its dashboard.',
    category: 'CONFIG',
    cooldown: 5000,
    usage: '.dashboard',
    examples: ['.dashboard', '.dash'],

    data: new SlashCommandBuilder()
        .setName('dashboard')
        .setDescription('🌐 See what needs you on this server, and open its dashboard')
        .setDescriptionLocalizations({ fr: '🌐 Voir ce qui t’attend sur ce serveur, et ouvrir son tableau de bord' }),

    // ── slash command (private to whoever asked) ──
    async execute(interaction, client) {
        const lang = pickLang(client, interaction.guild?.id, interaction);
        try {
            if (!interaction.guild) return await interaction.reply({ ...inDm(lang), flags: EPHEMERAL });
            const manages = !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
            const c = card(client, client.db, interaction.guild, interaction.member, manages, true, lang, interaction);
            await interaction.reply({ ...c, flags: c.flags | EPHEMERAL });
        } catch (e) {
            console.error('[DASHBOARD] failed:', e.message);
            if (!interaction.replied && !interaction.deferred) interaction.reply({ content: T(lang, 'error'), flags: EPHEMERAL }).catch(() => {});
        }
    },

    // ── prefix command: everyone in the channel reads the answer ──
    async run(client, message, args, db) {
        const lang = pickLang(client, message.guild?.id, message);
        try {
            if (!message.guild) return await message.reply(inDm(lang));
            const manages = !!message.member?.permissions?.has(PermissionFlagsBits.ManageGuild);
            await message.reply(card(client, db || client.db, message.guild, message.member, manages, false, lang, message));
        } catch (e) {
            console.error('[DASHBOARD] failed:', e.message);
            message.reply(T(lang, 'error')).catch(() => {});
        }
    },
};
