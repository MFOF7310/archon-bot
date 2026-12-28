'use strict';
// ═══ THE /automod CARDS ═══
//   main     how strict AutoMod is and what a fault costs; everything else is one tap away. Off: what it does, one button
//   rules    every rule, on or off, and its limits
//   except   who, where and which sites it leaves alone, and where it reports
// No coloured line on the left: the title says on or off. The staff log keeps its line, there the colour is the news.
// A phone shows about 35 characters a line: the texts stay short (lang/<l>/automod_cards.json).
// Buttons and menus carry no state (automod_status_*, automod_select_*): a card still works after a restart.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
    ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, MessageFlags } = require('discord.js');
const { card } = require('./games/v2');
const { icon, iconObj } = require('./ui/icons');
const levels = require('./automod-levels');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const ENGLISH = ['hate', 'swear'];   // these use Discord's lists, which only know English
const langOf = (client, guild) => require('./botPerms').langOf({ guild, client });
const texts = (ns, L) => (k, v) => require('./i18n').t(`${ns}.${k}`, L, v);
const row = (...c) => ({ row: new ActionRowBuilder().addComponents(...c) });
const btn = (id, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
const view = (items) => ({ ...card(null, items), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
const premium = (client, guild) => { try { return !!require('../plugins/premium').isPremium(client.db, guild.id); } catch { return false; } };
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const comma = (L) => ({ zh: '、', ar: '، ' }[L] || ', ');
const levelIcon = (k, guild) => (k === 'custom' ? iconObj('ic_settings', guild, '🔧') : icon({ essential: 'shield', community: 'users', strict: 'ch_modlog' }[k], guild));

// "a warning, then timed out 10 min, 1 h, 24 h" · "timed out 1 h, then banned"
function punishment(steps, T, L) {
    const times = steps.filter((s) => s > 0).map((s) => levels.short(s, T)).join(comma(L));
    let out = T('out', { list: times });
    if (steps.includes(levels.BAN)) out = T('thenBan', { rest: out });
    return steps[0] === 0 ? T('warnThen', { rest: out }) : out;
}

// How many times AutoMod stepped in over 7 days, Discord's own rules included
function thisWeek(client, guild) {
    try {
        return client.db.prepare("SELECT COUNT(*) AS n FROM moderation_logs WHERE guild_id = ? AND moderator_id = ? AND timestamp >= ? AND (reason LIKE 'AutoMod:%' OR reason LIKE 'Discord AutoMod:%')")
            .get(guild.id, client.user.id, Math.floor(Date.now() / 1000) - 7 * 86400).n;
    } catch { return 0; }
}

// Discord's own rules (lib/native-automod.js) are only mentioned when one of them can't do its work
function trouble(native, A) {
    if (!native) return null;
    if (!native.canManage) return A('native_statusNoPerm');
    if (native.updating) return null;   // on its way to Discord: not a problem
    const n = (...s) => native.rules.filter((r) => s.includes(r.state)).length;
    const fix = n(...require('./native-automod').FIXABLE);
    const parts = [n('full') && A('native_statusFull', { n: n('full') }), fix && A('native_statusFix', { n: fix })].filter(Boolean);
    return parts.length ? `${A('native_statusLabel')} · ${parts.join(' · ')}` : null;
}

const logSelect = (id, guild, A, current) => {
    const s = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(A('card_logPick')).setChannelTypes(TEXT).setMinValues(0).setMaxValues(1);
    return current && guild.channels.cache.has(String(current)) ? s.setDefaultChannels(String(current)) : s;
};

// ss: the server's settings · native: Discord's rules now · pending: appeals waiting · logId: where it reports
// notice: tell once that the list of channels changed meaning
function main(client, guild, { ss, native = null, pending = 0, logId = null, notice = false }) {
    const L = langOf(client, guild), T = texts('automod_cards', L), A = texts('automod', L);
    const dash = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(A('card_btnDashboard')).setURL(`https://archon223.com/dashboard/${guild.id}`);
    const appeals = pending ? [btn('automod_status_appeals', A('admin_btnAppeals'), iconObj('staff', guild, '📬'))] : [];
    const waiting = pending ? [{ text: `${icon('warn', guild)} ${A(pending === 1 ? 'card_appealsOne' : 'card_appeals', { n: pending })}` }] : [];
    const steps = levels.stepsOf(ss?.automodLevel);

    if (!ss?.autoModEnabled) return view([
        { text: `## ${icon('off', guild)} ${T('offTitle')}\n${T('offBody')}${steps[0] === 0 ? ` ${T('offSoft')}` : ''}${ss?.raidEnabled ? `\n-# ${T('raidStill')}` : ''}` },
        ...waiting,
        row(btn('automod_status_enable', T('btnOn'), icon('check', guild), ButtonStyle.Success), ...appeals, dash,
            ...(ss?.raidEnabled ? [btn('automod_raid_disable', T('btnRaidOff'), icon('bellOff', guild))] : [])),
    ]);

    const pro = premium(client, guild), on = ss.automodRules || [], name = levels.nameOf(ss.automodLevel, on, pro), week = thisWeek(client, guild);
    const known = levels.RULES.filter((r) => pro || r !== 'ai');
    const names = (yes) => known.filter((r) => on.includes(r) === yes).map((r) => T(`s_${r}`)).join(comma(L));
    const menu = new StringSelectMenuBuilder().setCustomId('automod_select_level').setPlaceholder(T('level'))
        .addOptions([...Object.keys(levels.LEVELS), ...(name === 'custom' ? ['custom'] : [])].map((k) => ({
            label: T(k), description: T(`${k}Desc`).slice(0, 100), value: k, default: k === name, emoji: levelIcon(k, guild) })));
    const problem = trouble(native, A);
    const reports = logId && guild.channels.cache.has(String(logId));
    return view([
        { text: `## ${icon('automod', guild)} AutoMod\n-# ${T(week ? week === 1 ? 'active1' : 'activeN' : 'active0', { n: week })}` },
        ...(notice ? [{ text: `> ${A('admin_channelsChanged')}` }] : []),
        ...waiting,
        { rule: true },
        { text: `### ${T('level')}` }, row(menu),
        { text: `**${T('stopped')}** · ${names(true)}${names(false) ? `\n**${T('left')}** · ${names(false)}` : ''}` },
        { rule: true },
        { text: `### ${T('sanctions')}\n**${T('fault')}** · ${punishment(steps, T, L)}${on.includes('scam') ? `\n**${T('scam')}** · ${punishment(levels.SCAM, T, L)}` : ''}` },
        { rule: true },
        ...(problem ? [{ text: `${icon('warn', guild)} ${problem}` }] : []),
        ...(reports ? [{ text: `-# ${T('reports', { channel: `<#${logId}>` })}` }]
            : [{ text: `${icon('warn', guild)} ${T('noReports')}` }, row(logSelect('automod_select_logmain', guild, A, null))]),
        row(btn('automod_status_rules', T('btnRules'), icon('ch_rules', guild)), btn('automod_status_except', T('btnExcept'), icon('users', guild)),
            ...appeals, dash, btn('automod_status_disable', T('btnOff'), icon('off', guild))),
    ]);
}

const back = (T, A, guild) => btn('automod_status_back', A('admin_btnBack'), icon('page_prev', guild));

function rules(client, guild, { ss }) {
    const L = langOf(client, guild), T = texts('automod_cards', L), A = texts('automod', L);
    const on = ss.automodRules || [], known = levels.RULES.filter((r) => premium(client, guild) || r !== 'ai');
    const limit = { flood: { n: ss.spamThreshold }, mentions: { n: ss.mentionLimit }, raid: { n: ss.raidThreshold, s: ss.raidWindow } };
    const line = (r) => `${icon(on.includes(r) ? 'ok' : 'unset', guild)} ${T(`r_${r}`)}${limit[r] && on.includes(r) ? ` · ${T(`d_${r}`, limit[r])}` : ''}${ENGLISH.includes(r) ? ' \\*' : ''}`;
    // Each choice switches a rule, and says which way ("swear:off"): two admins on two cards can't undo each other. Nothing is ticked
    // beforehand, since Discord shows every ticked choice in the closed menu and the whole list was there twice. A new name each
    // time: under the same one, Discord keeps what was picked last
    const menu = new StringSelectMenuBuilder().setCustomId(`automod_select_switch:${Date.now().toString(36)}`).setPlaceholder(T('rulesPick')).setMinValues(1).setMaxValues(known.length)
        .addOptions(known.map((r) => ({ label: T(`r_${r}`).slice(0, 100), value: `${r}:${on.includes(r) ? 'off' : 'on'}`, description: T(on.includes(r) ? 'isOn' : 'isOff'), emoji: icon(on.includes(r) ? 'ok' : 'unset', guild) })));
    return view([
        { text: `## ${icon('ch_rules', guild)} ${T('btnRules')}\n-# ${T('rulesHint')}` }, { rule: true },
        row(menu), { text: `${known.map(line).join('\n')}\n-# \\* ${T('english')}` }, { rule: true },
        row(back(T, A, guild), btn('automod_status_limits', T('btnLimits'), iconObj('ic_settings', guild, '🔧'))),
    ]);
}

function except(client, guild, { ss, logId = null }) {
    const L = langOf(client, guild), T = texts('automod_cards', L), A = texts('automod', L);
    const roleIds = list(ss.autoModWhitelist).filter((r) => guild.roles.cache.has(r)).slice(0, 20);
    const channelIds = list(ss.automodChannels).filter((c) => guild.channels.cache.has(c)).slice(0, 25);
    const sites = list(ss.autoModDomains);
    const roleSel = new RoleSelectMenuBuilder().setCustomId('automod_select_exempt').setPlaceholder(T('rolesPick')).setMinValues(0).setMaxValues(20);
    if (roleIds.length) roleSel.setDefaultRoles(...roleIds);
    const channelSel = new ChannelSelectMenuBuilder().setCustomId('automod_select_ignore').setPlaceholder(T('channelsPick'))
        .setChannelTypes([...TEXT, ChannelType.GuildForum, ChannelType.GuildVoice]).setMinValues(0).setMaxValues(25);
    if (channelIds.length) channelSel.setDefaultChannels(...channelIds);
    return view([
        { text: `## ${icon('users', guild)} ${T('btnExcept')}\n-# ${T('exceptHint')}` }, { rule: true },
        { text: `### ${T('roles')}` }, row(roleSel),
        { text: `### ${T('channels')}` }, row(channelSel),
        { text: `### ${T('reportsTitle')}` }, row(logSelect('automod_select_logch', guild, A, logId)),
        { text: `### ${T('sites')}\n-# ${sites.length ? sites.join(', ').slice(0, 1500) : T('sitesNone')}` },
        row(btn('automod_domains_add', T('addSite'), icon('globe', guild)), ...(sites.length ? [btn('automod_domains_remove', T('removeSite'), iconObj('ic_remove', guild, '➖'))] : [])),
        { rule: true }, row(back(T, A, guild)),
    ]);
}

// The five limits in one form. An answer out of range is brought back into it; one that isn't a number changes nothing
const LIMITS = [
    ['m_spam', 'spam_threshold', 3, 15, 'spamThreshold'], ['m_mentions', 'mention_limit', 3, 20, 'mentionLimit'], ['m_joins', 'raid_threshold', 2, 50, 'raidThreshold'],
    ['m_window', 'raid_window', 5, 300, 'raidWindow'], ['m_age', 'raid_min_age_days', 0, 365, 'raidMinAgeDays'],
];
function limitsForm(client, guild, ss) {
    const T = texts('automod_cards', langOf(client, guild));
    return new ModalBuilder().setCustomId('automod_modal_limits').setTitle(T('btnLimits').slice(0, 45)).addComponents(...LIMITS.map(([k, , min, max, key]) =>
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(k).setLabel(T(k, { min, max }).slice(0, 45)).setStyle(TextInputStyle.Short)
            .setValue(String(Math.min(max, ss[key] ?? min))).setRequired(true).setMaxLength(3))));
}
function saveLimits(db, guild, read) {
    for (const [k, col, min, max] of LIMITS) {
        const n = parseInt(read(k), 10);
        if (Number.isFinite(n)) db.prepare(`UPDATE server_settings SET ${col} = ? WHERE guild_id = ?`).run(Math.min(max, Math.max(min, n)), guild.id);
    }
}

module.exports = { main, rules, except, limitsForm, saveLimits };
