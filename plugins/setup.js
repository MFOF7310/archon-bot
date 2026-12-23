// ═══════════════════════════════════════════════════════
// ARCHON CG-223 — SETUP: the first-run wizard
// Four short questions (rules channel, welcome channel, member role, log channel), then a summary.
//   - every sentence lives in lang/<locale>/setup.json (English and French are written; the other languages fall back to English)
//   - native channel and role pickers: they list EVERY channel and role, with search (the old menus stopped at 25)
//   - the member role is checked before it is saved: not @everyone or an integration role, not above ARCHON's own role,
//     and not a role with powerful permissions (every new member would get those)
//   - the summary says whether ARCHON can really post in the welcome and log channels (the same check as /postcheck)
//   - what you pick is saved right away, so cancelling or timing out never loses it
//   - the wizard's state is a stored session (lib/components.js): its buttons keep working after a restart, and once it has
//     ended (15 minutes without a click) a click greys them out and says to run /setup again
// ═══════════════════════════════════════════════════════
const {
    EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ChannelSelectMenuBuilder, RoleSelectMenuBuilder, ChannelType
} = require('discord.js');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const { toV2 } = require('../lib/v2convert');   // classic embeds -> Components V2 cards
const { icon } = require('../lib/ui/icons');
const i18n = require('../lib/i18n');
const canPost = require('../lib/canPost');
const components = require('../lib/components');
const confirm = require('../lib/confirm');

const LANGS = ['en', 'fr', 'zh', 'ar', 'bm'];
const IDLE_MS = 15 * 60 * 1000;                           // 15 minutes without a click ends the setup (the session is stored: a restart doesn't)
const cid = (sid, action, ...args) => components.id('setup', sid, action, ...args);
// fancy fonts (𝐠𝐞𝐧𝐞𝐫𝐚𝐥, ɢᴇɴᴇʀᴀʟ, 🅶🅴🅽…) read as plain letters before the name hints are checked
const readable = (name) => require('../lib/server-audit').readableName(name);
const GOLD = 0xfcd116, GREEN = 0x14b53a, AMBER = 0xf59e0b, GREY = 0x8d897f;   // the colours of Mali, plus two quiet ones

// The questions, in order. `setting` is the name client.updateServerSetting already knows; `needsPost` marks the channels ARCHON writes in.
const STEPS = [
    { key: 'rules',   kind: 'channel', setting: 'rules', needsPost: 'rules' },   // /rules panel posts there
    { key: 'welcome', kind: 'channel', setting: 'welcome', extra: [['welcome_enabled', '1']], needsPost: 'welcome' },
    { key: 'member',  kind: 'role',    setting: 'member' },
    { key: 'log',     kind: 'channel', setting: 'log', needsPost: 'serverlog' },
];

// A role with any of these must not be handed to every new member.
const POWERFUL = [
    ['Administrator', PermissionFlagsBits.Administrator], ['Manage Server', PermissionFlagsBits.ManageGuild], ['Manage Roles', PermissionFlagsBits.ManageRoles],
    ['Manage Channels', PermissionFlagsBits.ManageChannels], ['Ban Members', PermissionFlagsBits.BanMembers], ['Kick Members', PermissionFlagsBits.KickMembers],
    ['Timeout Members', PermissionFlagsBits.ModerateMembers], ['Manage Messages', PermissionFlagsBits.ManageMessages], ['Mention Everyone', PermissionFlagsBits.MentionEveryone],
];

const T = (lang, key, vars) => i18n.t('setup.' + key, lang, vars);

// What each wizard step holds now (a channel or role that still exists), so the wizard only asks what's missing
const STEP_COL = { rules: 'rules_channel', welcome: 'welcome_channel', member: 'member_role', log: 'log_channel' };
function currentOf(client, guild) {
    let row = {};
    try { row = client.db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch { row = {}; }
    const out = {};
    for (const st of STEPS) {
        const id = row[STEP_COL[st.key]] || (st.key === 'rules' ? guild.rulesChannelId : null);
        if (id && (st.kind === 'role' ? guild.roles.cache.has(String(id)) : guild.channels.cache.has(String(id)))) out[st.key] = String(id);
    }
    return out;
}
const missingSteps = (client, guild) => { const cur = currentOf(client, guild); return STEPS.map((st, n) => (cur[st.key] ? -1 : n)).filter((n) => n >= 0); };
const safeName = (s) => String(s || '').replace(/[*_~`|>\\]/g, '').slice(0, 80);

// The language: the server's own (or the slash command's), and always one we have; anything else is English.
function pickLang(client, guildId, interaction) {
    let raw = null;
    if (interaction && typeof i18n.slashLang === 'function') { try { raw = i18n.slashLang(interaction, LANGS); } catch { raw = null; } }
    if (!LANGS.includes(raw)) { try { raw = client.detectLanguage ? client.detectLanguage('setup', guildId) : null; } catch { raw = null; } }
    return LANGS.includes(raw) ? raw : 'en';
}

// ── suggestions: a channel or role whose name already fits the question, offered as a one-tap button ──
const NAME_HINTS = {
    rules: /rule|r[eè]gle|regl|info|规则|قوانين|قواعد/i,
    welcome: /welcome|bienvenue|accueil|arriv|hello|欢迎|ترحيب/i,
    log: /(^|[^a-z])(mod-?)?logs?([^a-z]|$)|journal|audit|日志|سجل/i,   // "logs", "mod-log", not "blog" or "catalog"
    member: /member|membre|verified|v[ée]rifi|citizen|成员|عضو/i,
};
function suggestFor(guild, step) {
    const hint = NAME_HINTS[step.key];
    if (!hint) return null;
    const me = guild.members?.me;
    if (step.kind === 'role') {
        const top = me?.roles?.highest?.position ?? 0;
        const r = [...(guild.roles?.cache?.values?.() || [])]
            .filter((x) => x.id !== guild.id && !x.managed && x.position < top && hint.test(readable(x.name)) && !POWERFUL.some(([, bit]) => x.permissions?.has(bit)))
            .sort((a, b) => b.position - a.position)[0];
        return r ? { id: r.id, label: `@${safeName(r.name)}` } : null;
    }
    const ok = (c) => !step.needsPost || !me || canPost.diagnose(guild, c, me, canPost.neededFor(step.needsPost)).ok;
    const list = [...(guild.channels?.cache?.values?.() || [])].filter((c) => (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) && hint.test(readable(c.name)))
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
    // only a channel that really fits: ARCHON can write there, and a log channel is hidden from @everyone
    const fits = (c) => ok(c) && (step.key !== 'log' || !canPost.isPublic(guild, c));
    const c = list.find(fits);
    return c ? { id: c.id, label: `#${safeName(c.name)}` } : null;
}

// ── the screens ──────────────────────────────────────
// The first screen: where this server stands (lib/setup-checklist.js, the same list Lydia reads), the wizard's
// Start button, and shortcuts to the panels that fix the rest. Opener id in the shortcuts: only they can drive them.
// EXPRESS: the checklist items lib/express-setup.js can fill in one tap
const EXPRESS = new Set(['modlog', 'rules', 'general', 'welcome', 'goodbye', 'levelup', 'automod', 'raid']);

// The questions the express setup leaves to the admin (lib/express-setup.js, asks), worded for what ARCHON can do there
function askKey(a) {
    const key = a.key === 'logs' ? 'express_askLogs' : 'express_askWelcome';
    if (!a.channel) return `${key}Unknown`;
    if (a.reach === 'blocked') return `${key}Blocked`;
    return a.reach === 'hidden' ? key + ({ first: 'Guide', again: 'Still' }[a.tried] || 'Hidden') : key;
}
function askRows(lang, guild, sid, a) {
    const C = (k, v) => T(lang, `check.${k}`, v);
    const act = a.key === 'logs' ? 'xlogs' : 'xwel';
    const btn = (label, ...args) => new ButtonBuilder().setCustomId(cid(sid, act, ...args)).setLabel(label.slice(0, 80));
    const ch = a.channel && guild.channels.cache.get(a.channel);
    const outside = a.reach === 'hidden';   // ARCHON isn't in that channel yet
    const btns = [];
    if (ch) btns.push(outside && a.tried ? btn(C('express_useDone'), 'use', ch.id, 'again')
        : btn(require('../lib/server-audit').nameKnown(ch) ? C('express_useLogs', { name: safeName(ch.name) }) : C('express_useStaff'), 'use', ch.id));
    if (a.create) btns.push(btn(C(a.key === 'logs' ? 'express_newLogs' : 'express_newWelcome'), 'new'));
    // the coloured button comes first and works right now: a channel ARCHON isn't in needs the admin's hand before it can
    if (outside && !a.tried) btns.reverse();
    const rows = btns.length ? [new ActionRowBuilder().addComponents(...btns.map((b, n) => b.setStyle(n ? ButtonStyle.Secondary : ButtonStyle.Primary)))] : [];
    if (a.menu) rows.push(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(cid(sid, act, 'pick')).setPlaceholder(T(lang, 'placeholderChannel'))
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1)));
    return rows;
}

// more: the admin asked to see the rare buttons (a copy of the settings, and the reset). They stay off the first
// screen — an owner opening /setup has something to set up, not to export or erase.
function welcomeScreen(lang, guild, client, userId = '0', sid = 'preview', pub = false, note = null, asks = null, more = false) {
    const { card } = require('../lib/games/v2');
    const { progressBar } = require('../lib/games/ui');
    const C = (k, v) => T(lang, `check.${k}`, v);
    // While ARCHON is asking, the one-tap button would only ask the same thing again and the rare buttons can wait.
    // It also keeps the card under the 40 components Discord accepts: one more and it refuses the whole card.
    const asking = !!asks?.length;
    if (asking) more = false;
    let res = { items: [], doneCount: 0, total: 0, coreLeft: 0 };
    try { res = require('../lib/setup-checklist').compute(client, guild); } catch (e) { console.error('[SETUP] checklist:', e.message); }
    const cmd = (name) => { try { return require('../lib/cmd').slash(client, name, { guild }); } catch { return `/${name}`; } };
    const fixLabel = (panel) => panel === 'language' ? cmd('setlang') : panel === 'verify' ? cmd('verify') : panel === 'automod' ? cmd('automod') : C(`panel_${panel}`);
    // The "fix it in <panel>" line is worth its own line only where the admin has to act now: the essentials, and
    // anywhere ARCHON already found the channel. Elsewhere it repeated "Fix it: Channels" down the whole card.
    const line = (i) => {
        if (i.done) return `${icon('ok', guild)} ${C(`item_${i.key}`)}`;
        const why = i.problem ? C(`problem_${i.problem}`) : C('notSet');
        const head = `${i.problem && i.problem !== 'notOn' && i.problem !== 'byTeam' ? icon('warn', guild) : i.level === 'core' ? icon('off', guild) : icon('unset', guild)} ${C(`item_${i.key}`)} · ${why}`;
        if (i.found) return `${head}\n-# ${C('found', { channel: `<#${i.found}>`, where: fixLabel(i.panel) })}`;
        return i.level === 'core' ? `${head}\n-# ${C('fixIn', { where: fixLabel(i.panel) })}` : head;
    };
    const items = [{ text: `-# ARCHON · ${T(lang, 'title')}\n## ${icon('ch_title', guild)} ${C('heading', { server: safeName(guild.name) })}\n${C('progress', { done: res.doneCount, total: res.total })}${res.coreLeft ? ` · ${C(res.coreLeft === 1 ? 'coreLeftOne' : 'coreLeft', { n: res.coreLeft })}` : ` · ${C('coreDone')}`}\n${progressBar(res.doneCount, res.total, 8)}` }];
    // what the express setup just did (or why it couldn't), right under the progress
    if (note) items.push({ rule: true }, { text: note });
    if (asking) items.push({ rule: true }, ...asks);   // the questions the express setup left to the admin, each above its own buttons
    // ── one clic: everything ARCHON can do by itself, in one block ──────────────────────────────
    // express: fill in the essentials that are missing (lib/express-setup.js)
    // access:  unblock ARCHON in a channel that is set but closed to it (lib/setup-fix.js); the permission
    //          names ARCHON and no role, so nothing changes for the members
    // One line each and the buttons side by side: an owner reads where the server stands before reading an offer.
    const canExpress = !asking && res.items.some((it) => !it.done && EXPRESS.has(it.key) && it.problem !== 'off' && it.problem !== 'byTeam');
    // 'private' is left out: Discord refuses every edit to a channel ARCHON can't see, so there is no button for it
    const blocked = res.items.filter((it) => it.problem === 'perm' && it.detail && it.feature);
    if (canExpress || blocked.length) {
        const lines = [];
        const notes = [];
        const btns = [];
        if (canExpress) {
            lines.push(`${icon('sparkle', guild)} ${C('oneTap_express')}`);
            notes.push(C('oneTap_noteExpress'));
            btns.push(new ButtonBuilder().setCustomId(cid(sid, 'express')).setLabel(C('express_btn')).setStyle(ButtonStyle.Success).setEmoji(icon('sparkle', guild)));
        }
        if (blocked.length) {
            lines.push(`${icon('warn', guild)} ${C('oneTap_access', { list: blocked.map((it) => `<#${it.detail}>`).join(', ') })}`);
            notes.push(C('oneTap_noteAccess'));
            btns.push(new ButtonBuilder().setCustomId(cid(sid, 'fixaccess')).setLabel(C('fix_access_btn')).setStyle(ButtonStyle.Primary).setEmoji(icon('refresh', guild)));
        }
        items.push({ rule: true }, { text: `### ${icon('sparkle', guild)} ${C('oneTap_title')}\n${lines.join('\n')}` },
            { row: new ActionRowBuilder().addComponents(...btns) },
            { text: `-# ${notes.join(' ')}` });
    }
    for (const level of ['core', 'recommended', 'optional']) {
        const list = res.items.filter((i) => i.level === level);
        if (!list.length) continue;
        // what's left is shown in full; what's done fits in one line (a long list of ticks is skipped, not read)
        let todo = list.filter((i) => !i.done);
        const done = list.filter((i) => i.done);
        // Optional ones nobody has set yet take one shared line: a whole block for things the server can live
        // without buried the essentials under it. One that is set but broken keeps its own line.
        const unset = level === 'optional' ? todo.filter((i) => !i.problem && !i.found) : [];
        if (unset.length) todo = todo.filter((i) => !unset.includes(i));
        const rows = [...todo.map(line)];
        if (unset.length) rows.push(`${icon('unset', guild)} ${C('optionalUnset', { list: unset.map((i) => C(`item_${i.key}`)).join(', ') })}`);
        if (done.length) rows.push(`-# ${icon('ok', guild)} ${C('alsoDone', { list: done.map((i) => C(`item_${i.key}`)).join(', ') })}`);
        const body = !todo.length && !unset.length
            ? `${icon('ok', guild)} ${C(done.length === 1 ? 'levelAllDoneOne' : 'levelAllDone', { n: done.length })}`
            : rows.join('\n');
        items.push({ rule: true }, { text: `### ${C(`level_${level}`)}\n${body}` });
    }
    // the roles ARCHON noticed on its own (lib/server-audit.js): who has real power, what @everyone may do,
    // moderators who can't see the moderation log. Read only: it says, the admin decides.
    const ra = res.roleAudit;
    if (ra) {
        // Only what is wrong: "no risky permission on @everyone" told the admin nothing and cost a line every time.
        // When the three checks pass, one quiet line still says ARCHON looked.
        const rl = [];
        const mentionList = (list, max) => list.slice(0, max).map((r) => `<@&${r.id}>`).join(', ') + (list.length > max ? ` +${list.length - max}` : '');
        if (!ra.staff.length) rl.push(`${icon('warn', guild)} ${C('roles_noStaff')}`);
        if (ra.everyoneRisks.length) rl.push(`${icon('warn', guild)} ${C('roles_everyone', { perms: canPost.localize(ra.everyoneRisks, lang).join(', ') })}`);
        if (ra.blindLog.length && ra.logId) rl.push(`${icon('warn', guild)} ${C('roles_blindLog', { roles: mentionList(ra.blindLog, 4), channel: `<#${ra.logId}>` })}`);
        items.push({ rule: true }, rl.length
            ? { text: `### ${C('roles_title')}\n${rl.join('\n')}` }
            : { text: `-# ${icon('ok', guild)} ${C('roles_allOk', { list: mentionList(ra.staff, 6) })}` });
        // moderators who can't open the moderation log: one tap lets those roles read it (they still don't write there)
        if (ra.blindLog.length && ra.logId) items.push({ row: new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(cid(sid, 'fixlog')).setLabel(C('fix_log_btn')).setStyle(ButtonStyle.Primary).setEmoji(icon('refresh', guild))) });
    }
    // the wizard asks only what's still missing; when its questions are all answered it's offered to change them
    let left = STEPS.length;
    try { left = missingSteps(client, guild).length; } catch { /* ask everything */ }
    const hint = left === STEPS.length ? C('wizardHint', { total: STEPS.length, start: T(lang, 'start') })
        : left ? C(left === 1 ? 'wizardHintLeftOne' : 'wizardHintLeft', { n: left, start: T(lang, 'start') })
        : C('wizardAllSet', { total: STEPS.length, redo: T(lang, 'redo') });
    items.push({ rule: true }, { text: hint });
    items.push({ row: new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(cid(sid, 'start')).setLabel(T(lang, left ? 'start' : 'redo')).setStyle(left ? ButtonStyle.Success : ButtonStyle.Secondary).setEmoji(icon(left ? 'next' : 'refresh', guild)),
        // the prefix command's card is public and stays in the channel: it can be closed (/setup's is private: Discord's Dismiss)
        ...(pub ? [new ButtonBuilder().setCustomId(cid(sid, 'cancel')).setLabel(T(lang, 'close')).setStyle(ButtonStyle.Secondary)] : [])) });
    // the panels stay one tap away; the ones with something left to fix are blue, so the eye goes there first
    const toFix = new Set(res.items.filter((it) => !it.done).map((it) => it.panel));
    const style = (panel) => (toFix.has(panel) ? ButtonStyle.Primary : ButtonStyle.Secondary);
    items.push({ row: new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`chan:back:${userId}`).setLabel(C('panel_channels')).setStyle(style('channels')).setEmoji(icon('ch_title', guild)),
        new ButtonBuilder().setCustomId(`roles:back:${userId}`).setLabel(C('panel_roles')).setStyle(style('roles')).setEmoji(icon('member', guild)),
        new ButtonBuilder().setCustomId(`wel:open:welcome:${userId}`).setLabel(C('panel_welcome')).setStyle(style('welcome')).setEmoji(icon('ch_welcome', guild)),
        // the rare ones ride in the same row until they are asked for, which saves a row of its own
        ...(more ? [] : [new ButtonBuilder().setCustomId(cid(sid, 'more')).setLabel(C('btn_more')).setStyle(ButtonStyle.Secondary)])) });
    // a copy of the settings, and a way back to zero (it asks first)
    const canReset = more && hasSettings(client, guild);
    if (more) items.push({ row: new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(cid(sid, 'export')).setLabel(C('btn_export')).setStyle(ButtonStyle.Secondary).setEmoji(icon('file', guild)),
        // nothing saved, nothing to erase: greyed out until the first setting
        canReset ? new ButtonBuilder().setCustomId(cid(sid, 'reset')).setLabel(C('btn_reset')).setStyle(ButtonStyle.Danger).setEmoji(icon('refresh', guild))
            : new ButtonBuilder().setCustomId(cid(sid, 'reset')).setLabel(C('btn_resetEmpty')).setStyle(ButtonStyle.Secondary).setDisabled(true)) });
    return card(res.coreLeft ? AMBER : GREEN, items);
}

// The settings row as it is saved, plus the commands turned off: what a server would need to be set up again
function exportFile(client, guild) {
    const db = client.db;
    let settings = {}, commands = [];
    try { settings = db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch { /* nothing saved */ }
    try { commands = db.prepare('SELECT * FROM server_command_settings WHERE guild_id = ?').all(guild.id); } catch { /* no table */ }
    const clean = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== null && v !== ''));
    const body = { server: { id: guild.id, name: guild.name }, exportedAt: new Date().toISOString(), settings: clean, commands };
    return { attachment: Buffer.from(JSON.stringify(body, null, 2), 'utf-8'), name: `archon-settings-${guild.id}.json` };
}

// Is there anything to erase? A setting counts when it isn't empty and isn't what a brand new row holds: that row
// appears by itself as soon as ARCHON reads a server's settings. SQLite writes the new row itself, then takes it back:
// reading the defaults from the table's description missed the ones older versions of the table wrote differently.
const OWN_MARKS = ['guild_id', 'updated_at', 'log_msgs_asked', 'log_msgs_cleared'];   // ARCHON's own notes, not an admin's choice
function freshRow(db) {
    db.exec('SAVEPOINT fresh_row');
    try {
        db.prepare("INSERT INTO server_settings (guild_id) VALUES ('fresh')").run();
        return db.prepare("SELECT * FROM server_settings WHERE guild_id = 'fresh'").get();
    } finally { db.exec('ROLLBACK TO fresh_row; RELEASE fresh_row'); }
}
function hasSettings(client, guild) {
    const db = client.db;
    try {
        const row = db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id);
        if (row) {
            const fresh = freshRow(db);
            const changed = Object.keys(row).find((k) => !OWN_MARKS.includes(k) && row[k] !== null && row[k] !== '' && row[k] !== fresh[k]
                && !(k === 'prefix' && row.prefix === (process.env.PREFIX || '.')));
            if (changed) return true;
        }
    } catch (e) { console.error('[SETUP] anything to reset:', e.message); return true; }   // unsure: the button stays
    try { return !!db.prepare('SELECT 1 FROM server_command_settings WHERE guild_id = ? LIMIT 1').get(guild.id); } catch { return false; }
}

// ── restore: put back a copy made with Export, on the same server only ──
// Guard rails: the file must come from this server; only columns that exist are written (never guild_id);
// a channel or role that no longer exists is left out and named; nothing is written before the admin confirms.
const SNOW = /^\d{17,20}$/;
function settingName(col, lang) {
    const key = 'postcheck.settings.' + col;
    const s = i18n.t(key, lang);
    if (s && s !== key) return s;
    const plain = String(col).replace(/_(id|channel)$/, '').replace(/_/g, ' ');
    return plain.charAt(0).toUpperCase() + plain.slice(1);
}

// The two actions that can't be undone go through lib/confirm: one "are you sure?" card, checked again at the
// click (Administrator or owner, lib/access 'reset'), written in the moderation log
function backToOverview(client, guild, userId, lang, pub, note = null) {
    const sid = components.create(client.db, { kind: 'setup', userId, guildId: guild.id, idleMs: IDLE_MS, data: { lang, idx: -1, state: {}, pub } });
    return welcomeScreen(lang, guild, client, userId, sid, pub, note);
}
confirm.define('setup.reset', {
    access: 'reset',
    run: async (ix, client, data, lang) => {
        const guild = ix.guild;
        const back = (note) => backToOverview(client, guild, ix.user.id, lang, !!data.pub, note);
        if (!hasSettings(client, guild)) return { payload: back(null), skipped: true };   // already erased from another card
        // The copy goes out first, to this admin only. If it can't be sent this throws, and nothing is erased.
        await ix.deferUpdate();
        await ix.followUp({ content: T(lang, 'check.reset_copy'), files: [exportFile(client, guild)], flags: 1 << 6 });
        client.db.prepare('DELETE FROM server_settings WHERE guild_id = ?').run(guild.id);
        require('../lib/native-automod').remove(guild).catch(() => {});   // the rules ARCHON wrote in Discord's own AutoMod go too
        try { client.db.prepare('DELETE FROM server_command_settings WHERE guild_id = ?').run(guild.id); } catch { /* no table */ }
        try { client.settings?.delete?.(guild.id); client.invalidateGuildCache?.(guild.id); } catch { /* reloads on next read */ }
        return { payload: back(`${icon('ok', guild)} ${T(lang, 'check.reset_done')}`) };
    },
    log: (lang) => T(lang, 'check.log_reset'),
});
confirm.define('setup.restore', {
    access: 'reset',
    run: async (ix, client, data, lang) => {
        const guild = ix.guild;
        client.db.prepare('INSERT OR IGNORE INTO server_settings (guild_id) VALUES (?)').run(guild.id);
        const cols = client.db.prepare('PRAGMA table_info(server_settings)').all().map((c) => c.name);
        let done = 0;
        for (const [k, v] of Object.entries(data.apply || {})) {
            if (!cols.includes(k) || k === 'guild_id') continue;
            client.db.prepare(`UPDATE server_settings SET ${k} = ? WHERE guild_id = ?`).run(v, guild.id);
            done++;
        }
        // the commands in the copy take back their settings; commands the copy doesn't name stay as they are
        const put = client.db.prepare(`INSERT OR REPLACE INTO server_command_settings (guild_id, command_name, enabled, allowed_roles, allowed_channels, cooldown_seconds)
            VALUES (?, ?, ?, ?, ?, ?)`);
        for (const c of data.commands || []) {
            try { put.run(guild.id, c.command_name, c.enabled, c.allowed_roles, c.allowed_channels, c.cooldown_seconds); done++; }
            catch (e) { console.error('[SETUP] restore command:', e.message); }
        }
        try { client.settings?.delete?.(guild.id); client.invalidateGuildCache?.(guild.id); } catch { /* reloads on next read */ }
        return { done, payload: backToOverview(client, guild, ix.user.id, lang, !!data.pub), notice: T(lang, 'check.restore_done', { n: done }) };
    },
    log: (lang, data, res) => T(lang, 'check.log_restore', { n: res.done || 0, when: data.when || '?' }),
});
async function readRestore(client, guild, attachment) {
    if (!attachment) return { error: 'restore_noFile' };
    if (attachment.size > 200_000 || !/\.json$/i.test(attachment.name || '')) return { error: 'restore_badFile' };
    let body;
    try { const res = await fetch(attachment.url); body = JSON.parse(await res.text()); } catch { return { error: 'restore_badFile' }; }
    if (!body || typeof body.settings !== 'object' || !body.server) return { error: 'restore_badFile' };
    if (String(body.server.id) !== guild.id) return { error: 'restore_otherServer', vars: { name: safeName(body.server.name || '?') } };
    let cols = [];
    try { cols = client.db.prepare('PRAGMA table_info(server_settings)').all().map((c) => c.name); } catch { return { error: 'restore_failed' }; }
    const apply = {}, gone = [];
    for (const [k, v] of Object.entries(body.settings)) {
        if (!cols.includes(k) || ['guild_id', 'updated_at'].includes(k)) continue;
        if (v !== null && !['string', 'number'].includes(typeof v)) continue;
        if (typeof v === 'string' && SNOW.test(v) && /(channel|role|category)/i.test(k) && !guild.channels.cache.has(v) && !guild.roles.cache.has(v)) { gone.push(k); continue; }
        apply[k] = v;
    }
    // per-command settings (turned off, allowed roles and channels, cooldown), saved by Export beside the settings
    const text = (x) => (x === null || x === undefined ? null : typeof x === 'string' ? x.slice(0, 4000) : null);
    const commands = (Array.isArray(body.commands) ? body.commands : [])
        .filter((c) => c && typeof c.command_name === 'string' && /^[\w-]{1,64}$/.test(c.command_name))
        .slice(0, 500)
        .map((c) => ({
            command_name: c.command_name, enabled: Number(c.enabled) === 0 ? 0 : 1,
            allowed_roles: text(c.allowed_roles), allowed_channels: text(c.allowed_channels),
            cooldown_seconds: Math.max(0, Math.min(86400, parseInt(c.cooldown_seconds, 10) || 0)),
        }));
    if (!Object.keys(apply).length && !commands.length) return { error: 'restore_empty' };
    return { apply, commands, gone, exportedAt: body.exportedAt || null };
}

function questionScreen(lang, guild, idx, notice, suggestion = suggestFor(guild, STEPS[idx]), sid = 'preview', n = idx + 1, total = STEPS.length) {
    const step = STEPS[idx];
    const embed = new EmbedBuilder().setColor(GOLD)
        .setTitle(T(lang, `q.${step.key}.title`))
        .setDescription(T(lang, `q.${step.key}.text`) + (notice ? `\n\n⚠️ ${notice}` : ''))
        .setFooter({ text: T(lang, 'footer', { server: safeName(guild.name), n, total }) });
    const picker = step.kind === 'role' ? new RoleSelectMenuBuilder() : new ChannelSelectMenuBuilder().setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
    picker.setCustomId(cid(sid, 'pick')).setPlaceholder(T(lang, step.kind === 'role' ? 'placeholderRole' : 'placeholderChannel')).setMinValues(1).setMaxValues(1);
    const buttons = new ActionRowBuilder();
    if (suggestion) buttons.addComponents(new ButtonBuilder().setCustomId(cid(sid, 'use', suggestion.id)).setLabel(T(lang, 'useSuggestion', { name: suggestion.label }).slice(0, 80)).setStyle(ButtonStyle.Success));
    buttons.addComponents(
        new ButtonBuilder().setCustomId(cid(sid, 'skip')).setLabel(T(lang, 'skip')).setStyle(ButtonStyle.Secondary).setEmoji(icon('skip', guild)),
        new ButtonBuilder().setCustomId(cid(sid, 'cancel')).setLabel(T(lang, 'cancel')).setStyle(ButtonStyle.Secondary));
    return toV2({ embeds: [embed], components: [new ActionRowBuilder().addComponents(picker), buttons] });
}

function summaryScreen(lang, guild, state, warnings, prefix) {
    const lines = STEPS.map((s) => {
        const label = T(lang, `line.${s.key}`);
        return state[s.key] ? `${icon('ok', guild)} ${label}: ${s.kind === 'role' ? `<@&${state[s.key]}>` : `<#${state[s.key]}>`}` : `${icon('skip', guild)} ${label}: ${T(lang, 'skipped')}`;
    });
    let text = `${T(lang, 'doneText')}\n\n${lines.join('\n')}`;
    if (warnings.length) text += `\n\n**${icon('warn', guild)} ${T(lang, 'attention')}**\n${warnings.join('\n\n')}`;
    text += `\n\n${T(lang, 'next')}\n${T(lang, 'prefixLine', { prefix })}`;
    const embed = new EmbedBuilder().setColor(warnings.length ? AMBER : GREEN).setTitle(T(lang, 'doneTitle')).setDescription(text)
        .setFooter({ text: safeName(guild.name) }).setTimestamp();
    return toV2({ embeds: [embed], components: [] });
}

function plainScreen(lang, key) {
    return toV2({ embeds: [new EmbedBuilder().setColor(GREY).setDescription(T(lang, key))], components: [] });
}

// ── the checks ───────────────────────────────────────
// Returns a sentence when ARCHON cannot give this role to new members, otherwise null.
function roleProblem(lang, guild, role) {
    if (!role) return null;
    if (role.id === guild.id || role.managed) return T(lang, 'roleManaged');
    const me = guild.members?.me;
    if (me && role.position >= (me.roles?.highest?.position ?? 0)) return T(lang, 'roleAbove', { role: safeName(role.name) });
    const names = role.permissions?.has(PermissionFlagsBits.Administrator) /* access-ok: a role, not a person */ ? ['Administrator'] : POWERFUL.filter(([, bit]) => role.permissions?.has(bit)).map(([n]) => n);
    if (names.length) return T(lang, 'roleDangerous', { role: safeName(role.name), perms: canPost.localize(names, lang).join(', ') });
    return null;
}

// Returns a sentence when ARCHON cannot post in a channel it was just given, otherwise null.
function channelWarning(lang, guild, step, id) {
    const me = guild.members?.me;
    const ch = guild.channels?.cache?.get(id);
    if (!me || !ch || !step.needsPost || typeof ch.permissionsFor !== 'function') return null;
    const d = canPost.diagnose(guild, ch, me, canPost.neededFor(step.needsPost));
    if (d.ok && step.key === 'log' && canPost.isPublic(guild, ch)) return `**<#${id}>**\n${T(lang, 'logPublic')}`;
    if (d.ok) return null;
    const vars = { channel: `<#${id}>`, bot: me.roles?.botRole?.name || me.displayName, perms: canPost.localize(d.missing || [], lang).join(', '), role: d.role || '' };
    return `**<#${id}>**\n${i18n.t('postcheck.' + canPost.keyFor('why', d.reason), lang, vars)}\n${T(lang, 'postcheckHint', { cmd: require('../lib/cmd').slash(guild.client, 'postcheck', { guild }) })}`;
}

module.exports = {
    name: 'setup',
    category: 'CONFIG',
    aliases: ['wizard', 'config', 'configure', 'serversettings', 'ss', 'serverconfig', 'guildsettings', 'gs', 'settings'],   // the old /serversettings names open this checklist
    description: '🧙‍♂️ Interactive setup wizard for new servers',
    usage: '.setup',
    permissions: ['ManageGuild', 'ManageRoles'],

    data: new SlashCommandBuilder()
        .setName('setup')
        .setDescription('🧙‍♂️ Launch the interactive server setup wizard')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles)
        .setDescriptionLocalizations({ fr: '🧙‍♂️ Lancer l\'assistant de configuration interactif' })
        .addAttachmentOption((o) => o.setName('restore').setDescription('A settings file made with Export, to put this server\'s settings back').setRequired(false)
            .setDescriptionLocalizations({ fr: 'Un fichier fait avec Exporter, pour remettre les réglages de ce serveur' })),

    // ── slash command ──
    async execute(interaction, client) {
        const lang = pickLang(client, interaction.guild?.id, interaction);
        if (!interaction.guild) return interaction.reply({ content: T(lang, 'guildOnly'), flags: 1 << 6 }).catch(() => {});
        // the wizard picks channels and the member role: Manage Server + Manage Roles (lib/access), like /roles
        { const _no = require('../lib/access').deny(interaction.member, 'roles', lang); if (_no) return interaction.reply({ content: _no, flags: 1 << 6, allowedMentions: { parse: [] } }).catch(() => {}); }
        const file = interaction.options.getAttachment?.('restore');
        if (file) return module.exports.startRestore(interaction, client, lang, file, true);
        await module.exports.startWizard(interaction, client, lang, true);
    },

    // ── prefix command ──
    async run(client, message, args, db, serverSettings) {
        const lang = pickLang(client, message.guild?.id, null);
        if (!message.guild) return message.reply(T(lang, 'guildOnly')).catch(() => {});
        { const _no = require('../lib/access').deny(message.member, 'roles', lang); if (_no) return message.reply({ content: _no, allowedMentions: { parse: [] } }).catch(() => {}); }
        if (String(args?.[0] || '').toLowerCase() === 'restore') return module.exports.startRestore(message, client, lang, message.attachments?.first?.(), false);
        await module.exports.startWizard(message, client, lang, false);
    },

    // Restore: Administrator (or the owner) only, like Reset; checks the file, then asks before writing anything
    async startRestore(context, client, lang, file, isSlash) {
        const guild = context.guild;
        const member = context.member;
        const answer = (content) => (isSlash ? context.reply({ content, flags: 1 << 6, allowedMentions: { parse: [] } }) : context.reply({ content, allowedMentions: { parse: [] } })).catch(() => {});
        const _no = require('../lib/access').deny(member, 'reset', lang);
        if (_no) return answer(_no);
        if (isSlash) await context.deferReply({ flags: 1 << 6 }).catch(() => {});
        const r = await readRestore(client, guild, file);
        const send = (p) => (isSlash ? context.editReply(p) : context.reply(p)).catch(() => {});
        if (r.error) return send({ content: T(lang, `check.${r.error}`, r.vars || {}), allowedMentions: { parse: [] } });
        const userId = isSlash ? context.user.id : context.author.id;
        const C = (k, v) => T(lang, `check.${k}`, v);
        const when = r.exportedAt ? `<t:${Math.floor(new Date(r.exportedAt).getTime() / 1000)}:f>` : '?';
        const names = r.gone.map((k) => settingName(k, lang));
        return send(confirm.card(client, {
            action: 'setup.restore', userId, guild, lang, where: guild,
            title: C('restore_title', { server: safeName(guild.name) }),
            body: `${C('restore_body', { n: Object.keys(r.apply).length, when })}${r.commands.length ? `\n${C('restore_commands', { n: r.commands.length })}` : ''}\n-# ${C('restore_note')}`,
            warn: names.length ? C('restore_gone', { n: names.length, list: names.slice(0, 8).join(', ') + (names.length > 8 ? '…' : '') }) : null,
            yes: C('restore_yes'), data: { apply: r.apply, commands: r.commands, pub: !isSlash, when },
        }));
    },

    // ── the wizard: its state lives in a stored session (lib/components.js), so a restart doesn't kill the buttons ──
    async startWizard(context, client, lang, isSlash) {
        const guild = context.guild;
        const userId = isSlash ? context.user.id : context.author.id;
        const sid = components.create(client.db, { kind: 'setup', userId, guildId: guild.id, idleMs: IDLE_MS, data: { lang, idx: -1, state: {}, pub: !isSlash } });
        try {
            const first = welcomeScreen(lang, guild, client, userId, sid, !isSlash);
            if (isSlash) await context.reply({ ...first, flags: first.flags | (1 << 6) }); else await context.reply(first);
        } catch (e) { console.error('[SETUP] could not open the wizard:', e.message); }
    },

    // Every click on the wizard: c:setup:<sid>:<action>[:<id>]
    async onComponent(i, client, { sid, action, args, session, save, end }) {
        const guild = i.guild;
        if (!guild) return;
        const { lang, state } = session.data;
        let { idx } = session.data;
        let ask = session.data.ask || STEPS.map((_, n) => n);   // the steps this run asks, in order
        let pos = session.data.pos ?? ask.indexOf(idx);
        const at = () => [pos + 1, ask.length];
        const userId = session.userId;
        const savedCount = () => Object.keys(state).length;

        const advance = () => {
            pos += 1;
            if (pos < ask.length) { idx = ask[pos]; save({ lang, idx, pos, ask, state }); return i.update(questionScreen(lang, guild, idx, null, undefined, sid, ...at())).catch(() => {}); }
            end();
            // the summary shows every essential: what was answered now, and what was already set
            let current = {};
            try { current = currentOf(client, guild); } catch { /* answered ones only */ }
            for (const [k, v] of Object.entries(current)) if (!(k in state)) state[k] = v;
            const warnings = STEPS.filter((s) => s.needsPost && state[s.key]).map((s) => channelWarning(lang, guild, s, state[s.key])).filter(Boolean);
            const low = require('../lib/role-check').lowRoleText(guild, lang);
            if (low) warnings.push(low);
            let prefix = '.';
            try { prefix = client.getServerSettings(guild.id)?.prefix || '.'; } catch { /* the default prefix */ }
            return i.update(summaryScreen(lang, guild, state, warnings, prefix)).catch(() => {});
        };

        if (action === 'cancel') { end(); return i.update(plainScreen(lang, savedCount() ? 'cancelledSaved' : 'cancelled')).catch(() => {}); }
        if (action === 'start' && idx === -1) {
            try { const miss = missingSteps(client, guild); if (miss.length) ask = miss; } catch { /* ask everything */ }
            pos = -1;
            return advance();
        }
        // The two one-tap repairs (lib/setup-fix.js), both of which only add permissions:
        //   fixaccess  ARCHON's own access in the channels the checklist marks as blocked
        //   fixlog     the moderators the audit found blind to the moderation log
        if ((action === 'fixaccess' || action === 'fixlog') && idx === -1) {
            const C = (k, v) => T(lang, `check.${k}`, v);
            await i.deferUpdate().catch(() => {});
            const lines = [];
            try {
                const fix = require('../lib/setup-fix');
                if (action === 'fixaccess') {
                    const r = await fix.access(client, guild);
                    for (const f of r.fixed) lines.push(`${icon('ok', guild)} ${C('fix_access_done', { channel: `<#${f.channel}>` })}`);
                    for (const f of r.failed) lines.push(`${icon('warn', guild)} ${C('fix_failed', { channel: `<#${f.channel}>`, why: C(`fix_why_${f.why}`) })}`);
                    if (r.missing.length) lines.push(`${icon('warn', guild)} ${C('express_missing', { perms: canPost.localize(r.missing, lang).join(', ') })}`);
                } else {
                    const r = await fix.modLog(client, guild);
                    if (r.fixed.length) lines.push(`${icon('ok', guild)} ${C('fix_log_done', { roles: r.fixed.map((x) => `<@&${x.id}>`).join(', '), channel: `<#${r.channel}>` })}`);
                    for (const f of r.failed) lines.push(`${icon('warn', guild)} ${f.id ? C('fix_log_failed', { role: `<@&${f.id}>`, why: C(`fix_why_${f.why}`) }) : C(`fix_why_${f.why}`)}`);
                }
            } catch (e) { console.error('[SETUP] fix:', e.message); }
            if (!lines.length) lines.push(C('fix_nothing'));
            return i.editReply(welcomeScreen(lang, guild, client, userId, sid, !!session.data.pub, `### ${C('fix_doneTitle')}\n${lines.join('\n')}`, null, !!session.data.more))
                .catch((e) => console.error('[SETUP] fix card:', e.message));
        }
        // "Set up the essentials for me" (lib/express-setup.js): fills what's missing, then the checklist again with what it did.
        // xlogs / xwel: the admin's answer when ARCHON asked where the logs or the welcome cards go (use that channel, pick one, or create one)
        if ((action === 'express' || action === 'xlogs' || action === 'xwel') && idx === -1) {
            const C = (k, v) => T(lang, `check.${k}`, v);
            await i.deferUpdate().catch(() => {});
            const pick = args[0] === 'use' ? { use: args[1], again: args[2] === 'again' } : args[0] === 'pick' ? { use: i.values?.[0] } : { create: true };
            const opts = action === 'xlogs' ? { logs: pick } : action === 'xwel' ? { welcome: pick } : {};
            let r = { done: [], missing: [] };
            try { r = await require('../lib/express-setup').run(client, guild, opts); } catch (e) { console.error('[SETUP] express:', e.message); }
            const lines = r.done.map((d) => `${icon('ok', guild)} ${C(`express_${d.key}`, d.vars?.level ? { level: i18n.t(`automod_cards.${d.vars.level}`, lang) } : d.vars || {})}`);
            for (const w of r.warn || []) lines.push(`${icon('warn', guild)} ${w.why ? C('fix_failed', { ...w.vars, why: C(`fix_why_${w.why}`) }) : w.key === 'logsPublic' ? T(lang, 'logPublic') : C(`express_${w.key}`, w.vars || {})}`);
            const perm = canPost.localize([canPost.PERMS.view[0]], lang)[0];   // named as /postcheck names it: what the admin reads in Discord
            const asks = (r.asks || []).flatMap((a) => [{ text: `${icon('warn', guild)} ${C(askKey(a), { channel: `<#${a.channel}>`, perm })}` }, ...askRows(lang, guild, sid, a).map((row) => ({ row }))]);
            if (r.missing.length) lines.push(`${icon('warn', guild)} ${C('express_missing', { perms: canPost.localize(r.missing, lang).join(', ') })}`);
            if (!lines.length && !asks.length) lines.push(C('express_nothing'));
            if (!asks.length) lines.push(`-# ${C('express_next')}`);
            return i.editReply(welcomeScreen(lang, guild, client, userId, sid, !!session.data.pub, lines.length ? `### ${C('express_doneTitle')}\n${lines.join('\n')}` : null, asks, !!session.data.more)).catch((e) => console.error('[SETUP] express card:', e.message));
        }
        // "More": the same card with the rare buttons shown. Kept in the session so every later redraw keeps them.
        if (action === 'more' && idx === -1) {
            session.data.more = true;
            save(session.data);
            return i.update(welcomeScreen(lang, guild, client, userId, sid, !!session.data.pub, null, null, true)).catch(() => {});
        }
        if (action === 'export') {
            return i.reply({ content: T(lang, 'check.export_done'), files: [exportFile(client, guild)], flags: 1 << 6 }).catch((e) => console.error('[SETUP] export:', e.message));
        }
        // erasing everything at once is the one step that needs Administrator (or the owner)
        if (action === 'reset') {
            const _no = require('../lib/access').deny(i.member, 'reset', lang);
            if (_no) return i.reply({ content: _no, flags: 1 << 6, allowedMentions: { parse: [] } }).catch(() => {});
        }
        if (action === 'reset' && idx === -1) {
            const C = (k, v) => T(lang, `check.${k}`, v);
            if (!hasSettings(client, guild)) return i.update(welcomeScreen(lang, guild, client, userId, sid, !!session.data.pub, null, null, true)).catch(() => {});
            return i.update(confirm.card(client, {
                action: 'setup.reset', userId, guild, lang, where: guild, danger: true,
                title: C('reset_title', { server: safeName(guild.name) }), body: `${C('reset_gone')}\n-# ${C('reset_kept')}`, warn: C('reset_tip'),
                yes: C('reset_yes'), data: { pub: !!session.data.pub },
                extra: [new ButtonBuilder().setCustomId(cid(sid, 'export')).setLabel(C('btn_export')).setStyle(ButtonStyle.Secondary).setEmoji(icon('file', guild))],
            })).catch(() => {});
        }
        if (action === 'skip' && idx >= 0) return advance();
        if ((action === 'pick' || action === 'use') && idx >= 0) {
            const step = STEPS[idx];
            const id = action === 'pick' ? i.values?.[0] : args[0];
            if (!id) return;
            if (step.kind === 'role') {
                const problem = roleProblem(lang, guild, guild.roles.cache.get(id));
                if (problem) return i.update(questionScreen(lang, guild, idx, problem, null, sid, ...at())).catch(() => {});   // stay on this question
            }
            client.updateServerSetting(guild.id, step.setting, id);
            for (const [k, v] of step.extra || []) client.updateServerSetting(guild.id, k, v);
            state[step.key] = id;
            return advance();
        }
        // a click that doesn't fit the current screen (an old copy of the card): show where the wizard is now
        if (idx === -1) return i.update(welcomeScreen(lang, guild, client, userId, sid, !!session.data.pub, null, null, !!session.data.more)).catch(() => {});
        return i.update(questionScreen(lang, guild, idx, null, undefined, sid, ...at())).catch(() => {});
    },

    // Used by the installer's self-test.
    _warning: (lang, guild, step, id) => channelWarning(lang, guild, step, id),
    _exportFile: exportFile,

    // Used by the installer's self-test: builds every screen in one language with the real discord.js builders.
    _preview(lang) {
        const guild = { name: 'Test Server', channels: { cache: new Map() }, members: { me: null } };
        const state = { rules: '111111111111111111', welcome: '222222222222222222', member: '333333333333333333' };
        const shots = [ ...STEPS.map((_, n) => questionScreen(lang, guild, n)), questionScreen(lang, guild, 2, T(lang, 'roleManaged')),
            summaryScreen(lang, guild, state, ['example warning'], '.'), plainScreen(lang, 'cancelled'), plainScreen(lang, 'timeoutSaved')];
        return shots.map((s) => JSON.stringify({ flags: s.flags, components: s.components.map((c) => c.toJSON()) }));
    }
};

// The wizard's buttons and menus (c:setup:…) come back here, even after a restart
components.register('setup', (ix, client, ctx) => module.exports.onComponent(ix, client, ctx), { command: 'setup' });
