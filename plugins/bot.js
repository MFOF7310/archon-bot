'use strict';
// /bot: seven cards, each with one question (V2, no coloured line, texts in lang/<locale>/bot.json):
//   ping: how fast? · alive: is it all working? · stats: how big? · activity: what happened here? · about, invite, socials.
// The banners of stats, activity and about are drawn by lib/bot-banner.js and lib/ticket-banner.js.
// Replaces ping.js, stats.js, botstats-cmd.js, about.js and invite.js. The old prefix names (!ping, !stats, !about…) still work.
// Refresh buttons use customId "bot:<sub>" and are routed from index.js, so they keep working after a restart.
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const { performance } = require('perf_hooks');
const os = require('os');
const { t, slashLang, LANGS } = require('../lib/i18n');
const v2 = require('../lib/games/v2');
const mention = require('../lib/mentions');
const { icon } = require('../lib/ui/icons');
const BotStats = require('./bot-stats.js');

const SUPPORT_URL = 'https://discord.gg/NFSMFJajp9';
const DASHBOARD_URL = 'https://archon223.com';
const GITHUB_URL = 'https://github.com/MFOF7310';
// /bot socials: one list of links (the old socials.js wrote them twice)
const SOCIALS = {
    tiktok: 'https://www.tiktok.com/@cloudgaming223',
    instagram: 'https://www.instagram.com/mfof7310',
    facebook: 'https://www.facebook.com/share/17KysmJrtm/',
    whatsapp: 'https://wa.me/15485200518',
};
const REFRESH_PAUSE_MS = 3000;

// Prefix words for each subcommand. Words already used by other plugins (info, link, status, credits…) are left out.
const SUB_ALIASES = {
    ping: ['ping', 'pong', 'latency', 'lag', 'pongue'],
    alive: ['alive', 'status', 'health', 'uptime', 'enligne', 'etat', 'sante'],
    stats: ['stats', 'statistiques', 'sysinfo', 'systemstats', 'diagnostics'],
    activity: ['botstats', 'bs', 'bstats', 'archonstats', 'activity', 'activite'],
    about: ['about', 'apropos', 'botinfo'],
    invite: ['invite', 'inviter', 'invitelink'],
    socials: ['socials', 'social', 'links', 'connect', 'reseaux', 'sociaux'],   // the old /socials command
};

const tr = (lang) => (k, vars) => t('bot.' + k, lang, vars || {});
const LOCALE = { en: 'en-US', fr: 'fr-FR', zh: 'zh-CN', ar: 'ar-u-nu-latn' };
const locale = (lang) => LOCALE[lang] || 'en-US';
const num = (x, lang, opt) => Number(x || 0).toLocaleString(locale(lang), opt);
const inviteUrl = (client, source = 'bot') => require('../lib/invite').inviteUrl(client.user.id, { source });
const voteUrl = (client) => `https://top.gg/bot/${client.user.id}/vote`;
const face = (client, size = 256) => client.user.displayAvatarURL({ size, extension: 'png' });

function version(client) {
    if (client.version) return client.version;
    try { return require('../package.json').version; } catch (e) { return '?'; }
}

// "3 days and 4 hours", in the language of the card: the two biggest units that say something
function uptime(sec, lang = 'en') {
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    const unit = (n, u) => n > 0 && new Intl.NumberFormat(locale(lang), { style: 'unit', unit: u, unitDisplay: 'long' }).format(n);
    const parts = (d ? [unit(d, 'day'), unit(h, 'hour')] : [unit(h, 'hour'), unit(m, 'minute')]).filter(Boolean);
    return parts.length ? new Intl.ListFormat(locale(lang), { type: 'conjunction' }).format(parts) : unit(1, 'minute');
}

const row = (...buttons) => ({ row: new ActionRowBuilder().addComponents(buttons) });
const linkBtn = (label, url, kind, where) => {
    const b = new ButtonBuilder().setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Link).setURL(url);
    return kind ? b.setEmoji(icon(kind, where)) : b;
};
const actBtn = (label, id, kind, where) => new ButtonBuilder().setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Secondary).setCustomId(id).setEmoji(icon(kind, where));

// A card with a banner on top. Without the right to attach a file, or if the drawing fails, `plain` (text) takes its place
function canAttach(where) {
    if (where?.appPermissions) return where.appPermissions.has(PermissionFlagsBits.AttachFiles);
    if (!where?.guild) return true;   // a DM
    return !!(where.channel || where).permissionsFor?.(where.guild.members.me)?.has(PermissionFlagsBits.AttachFiles);
}
async function withBanner(where, name, draw, alt, plain, items) {
    let png = null;
    if (canAttach(where)) try { png = await draw(); } catch (e) { console.error(`[BOT] ${name} banner:`, e.message); }
    const card = v2.card(null, [png ? { media: [`attachment://${name}.png`, alt] } : { text: plain }, ...items]);
    return png ? { ...card, files: [{ attachment: png, name: `${name}.png` }] } : card;
}

// ─── Ping: how fast is it? ───
async function measure(client, db) {
    // a light round trip to Discord's API (GET /gateway, a few bytes). It used to time client.application.fetch(),
    // which downloads the whole app profile and often takes 300 to 600 ms on Discord's side alone
    const t0 = performance.now();
    let rest = null;   // stays null when Discord doesn't answer: a refusal comes back fast and looked like a good time
    try { await client.rest.get(require('discord.js').Routes.gateway()); rest = Math.round(performance.now() - t0); } catch (e) { console.error('[BOT] ping:', e.message); }
    return { rest, api: gateway(client), database: dbTime(db) };
}
const gateway = (client) => (client.ws?.ping > 0 ? Math.round(client.ws.ping) : null);   // -1 until the first heartbeat after a restart
function dbTime(db) {
    try { const d0 = performance.now(); db.prepare('SELECT 1').get(); return Math.round(performance.now() - d0); } catch (e) { return null; }
}

const tierOf = (ms, good, ok) => (ms == null || !(ms >= 0)) ? 'wait' : ms < good ? 'ok' : ms < ok ? 'warn' : 'bad';
// One scale for /bot ping and /bot alive. Gateway heartbeat: 100-150 ms is normal from a European server, so 200 / 400
const TIER = { reply: (ms) => tierOf(ms, 300, 700), link: (ms) => tierOf(ms, 200, 400), db: (ms) => tierOf(ms, 30, 80) };
const worst = (tiers) => ['bad', 'warn', 'ok'].find((x) => tiers.includes(x)) || 'wait';
const dot = (tier, where) => icon({ ok: 'win', warn: 'draw', bad: 'loss', wait: 'todo' }[tier], where);

async function pingCard(client, lang, db, where) {
    const _ = tr(lang), m = await measure(client, db);
    const tiers = [m.rest == null ? 'bad' : TIER.reply(m.rest), TIER.link(m.api), TIER.db(m.database)];
    const val = (ms) => ms == null ? '—' : ms < 1 ? _('ping_under') : `${num(ms, lang)} ms`;
    return v2.card(null, [
        { text: `## ${m.rest == null ? 'Pong' : _('ping_title', { ms: num(m.rest, lang) })}\n${_('ping_' + worst(tiers))}` },
        { rule: true },
        { text: [['ping_reply', m.rest], ['ping_gateway', m.api], ['ping_db', m.database]]
            .map(([k, ms], i) => `${dot(tiers[i], where)} **${_(k)}** · ${val(ms)}`).join('\n') },
        row(actBtn(_('btn_again'), 'bot:ping', 'refresh', where)),
    ]);
}

// ─── Alive: is everything working? ───
function loopLag() {
    const start = Date.now();
    return new Promise(r => setTimeout(() => r(Math.max(0, Date.now() - start - 50)), 50));
}

async function health(client, db) {
    const link = gateway(client), base = dbTime(db), lag = await loopLag();
    const room = Math.min(os.freemem() / os.totalmem(), 1 - process.memoryUsage().heapUsed / require('v8').getHeapStatistics().heap_size_limit);
    return {
        link, base, lag,
        tiers: { link: TIER.link(link), db: base == null ? 'bad' : TIER.db(base), memory: room > 0.15 ? 'ok' : room > 0.06 ? 'warn' : 'bad', lag: tierOf(lag, 50, 100) },
        ai: !!(process.env.OPENROUTER_API_KEY || process.env.GROQ_API_KEY),
    };
}

async function aliveCard(client, lang, db, where) {
    const _ = tr(lang), h = await health(client, db), s = h.tiers;
    const line = (tier, name, word) => `${dot(tier, where)} **${name}** · ${word}`;
    const fresh = process.uptime() < 600, state = worst(Object.values(s));
    // Right after a restart the Discord link isn't measured yet: don't say everything works before it is
    const waiting = fresh && state === 'ok' && s.link === 'wait';
    return v2.card(null, [
        { text: `## ${_('alive_' + (waiting ? 'wait' : state))}\n${waiting ? _('alive_soon') : fresh ? _('alive_fresh') : _('alive_since', { time: uptime(process.uptime(), lang) })}` },
        { rule: true },
        { text: [
            line(s.link, 'Discord', _('link_' + s.link)),
            line(s.db, _('ping_db'), _(h.base == null ? 'db_down' : 'db_' + s.db)),
            line(h.ai ? 'ok' : 'wait', 'ARCHON AI', _(h.ai ? 'ai_ok' : 'ai_off')),
            line(s.memory, _('memory'), _('memory_' + s.memory)),
            s.lag !== 'ok' && line(s.lag, _('svc_loop'), `${num(h.lag, lang)} ms`),   // only when it explains the title
        ].filter(Boolean).join('\n') },
        row(actBtn(_('btn_again'), 'bot:alive', 'refresh', where)),
    ]);
}

// The machine behind ARCHON, sent to the owner alone after /bot alive
function machine(client) {
    const mb = (x) => Math.round(x / 1048576).toLocaleString('en-US'), cpus = os.cpus(), mem = process.memoryUsage();
    return `-# ${(cpus[0]?.model || 'CPU').split('@')[0].trim()} (${cpus.length} cores) · ${os.platform()} ${os.arch()} · Node ${process.version}\n`
        + `-# ARCHON ${mb(mem.rss)} MB · ${mb(os.freemem())} of ${mb(os.totalmem())} MB free on the server · v${version(client)}`;
}

// ─── Stats: how big is ARCHON? ───
async function statsCard(client, lang, db, where) {
    const _ = tr(lang);
    const members = client.guilds.cache.reduce((a, g) => a + (g.memberCount || 0), 0);
    let all = {};
    try { all = db.prepare('SELECT SUM(games_played) AS games, SUM(games_won) AS wins, SUM(credits) AS credits FROM users').get() || {}; } catch (e) { /* an old database: no games line */ }
    const cells = [[client.guilds.cache.size, 'servers'], [members, 'members'], [all.games, 'games'], [client.commands?.size, 'commands']]
        .map(([x, k]) => [num(x, lang), _(k)]);
    const big = lang === 'fr' ? {} : { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 };   // French would need "millions de"
    const facts = [
        all.credits > 0 && _('stats_credits', { n: num(all.credits, lang, big) }),
        all.games > 0 && _('stats_wins', { n: Math.round((all.wins || 0) / all.games * 100) }),
    ].filter(Boolean);
    return withBanner(where, 'archon-stats', () => require('../lib/bot-banner').stats({ icon: face(client), cells }), cells.map((x) => x.join(' ')).join(', '),
        `## ARCHON\n${cells.map(([v, k]) => `**${v}** ${k}`).join(' · ')}`, [
            ...(facts.length ? [{ text: facts.join('\n') }] : []),
            row(linkBtn(_('btn_add'), inviteUrl(client), 'robot', where), linkBtn(_('btn_dashboard'), DASHBOARD_URL, 'dashboard', where)),
        ]);
}

// ─── Activity: what happened on this server? ───
// Commands used on this server between two times, with ".quiz" and "/trivia" counted as the same command
function weekUsage(client, db, gid, from, to) {
    const alias = new Map();
    for (const c of client.commands?.values?.() || []) {
        const name = String(c.name || c.data?.name || '').toLowerCase(); if (!name) continue;
        for (const a of c.aliases || []) alias.set(String(a).toLowerCase(), name);
        const slash = c.data?.name ? String(c.data.name).toLowerCase() : null;
        if (slash && slash !== name) alias.set(slash, name);
    }
    const by = new Map(); let total = 0, people = 0;
    try {
        for (const r of db.prepare('SELECT command, COUNT(*) AS n FROM command_events WHERE guild_id = ? AND ts >= ? AND ts < ? GROUP BY command').all(gid, from, to)) {
            const k = alias.get(String(r.command).toLowerCase()) || String(r.command).toLowerCase();
            by.set(k, (by.get(k) || 0) + r.n); total += r.n;
        }
        people = db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM command_events WHERE guild_id = ? AND ts >= ? AND ts < ?').get(gid, from, to)?.n || 0;
    } catch (e) { /* table created with the first command */ }
    return { total, people, top: [...by].sort((a, b) => b[1] - a[1]).slice(0, 3) };
}

// Today and the six days before, on the server's own clock: { from: when the first one began, days: [{ iso, n }] }
const QUARTER = 900000;   // every time zone starts its day on a quarter of an hour
function lastDays(db, gid, tz, now) {
    let clock;
    const make = (zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    try { clock = make(tz || 'UTC'); } catch (e) { clock = make('UTC'); }
    const iso = (ms) => clock.format(ms), today = Date.parse(iso(now) + 'T00:00:00Z');
    const days = [6, 5, 4, 3, 2, 1, 0].map((n) => ({ iso: new Date(today - n * 86400000).toISOString().slice(0, 10), n: 0 }));
    let from = Math.floor((now - 8 * 86400000) / QUARTER) * QUARTER;
    while (iso(from) < days[0].iso) from += QUARTER;
    try {
        for (const r of db.prepare('SELECT ts / ? AS q, COUNT(*) AS n FROM command_events WHERE guild_id = ? AND ts >= ? AND ts <= ? GROUP BY q').all(QUARTER, gid, from, now)) {
            const day = days.find((d) => d.iso === iso(Math.floor(r.q) * QUARTER));
            if (day) day.n += r.n;
        }
    } catch (e) { /* no command yet */ }
    return { from, days };
}

// The last seven days and how they compare with the seven before. /dashboard shows the same numbers
function weekNumbers(client, db, gid, tz, now = Date.now()) {
    const { from, days } = lastDays(db, gid, tz, now);
    const week = weekUsage(client, db, gid, from, now + 1);
    const before = weekUsage(client, db, gid, from - 7 * 86400000, now - 7 * 86400000).total;   // the same hours, one week earlier
    return { week, days, pct: before >= 10 ? Math.round((week.total - before) / before * 100) : null };   // +900 % after two commands says nothing
}

async function activityCard(client, lang, db, guild, where) {
    const _ = tr(lang);
    if (!guild) return v2.card(null, [{ text: `${icon('home', where)} ${_('activity_dm')}` }]);
    const ss = client.getServerSettings?.(guild.id) || {};
    const { week, days, pct } = weekNumbers(client, db, guild.id, ss.timezone);
    const s = BotStats.getOrCreateBotStats(db, guild.id);
    const all = (s.commands_served || 0) + (s.slash_commands_served || 0);
    const since = s.join_date ? { text: `-# ${_('act_since', { n: num(all, lang), when: `<t:${s.join_date}:R>` })}` } : null;
    const insights = row(linkBtn(_('btn_insights'), `${DASHBOARD_URL}/dashboard/${guild.id}/insights`, 'stats', where));

    if (!week.total) return v2.card(null, [
        { text: `### ${_('act_quiet')}\n${_('act_quiet_tip', { help: mention(client, 'help') })}` }, ...(since ? [since] : []), insights,
    ]);

    const trend = pct == null ? '' : `\n${_(pct > 0 ? 'act_more' : pct < 0 ? 'act_less' : 'act_same', { n: num(Math.abs(pct), lang) })}`;
    const slash = (k) => client.application?.commands?.cache?.find?.((c) => c.name === k) ? mention(client, k) : `\`${ss.prefix || process.env.PREFIX || '.'}${k}\``;
    const weekday = new Intl.DateTimeFormat(locale(lang), { weekday: 'short', timeZone: 'UTC' });
    const bars = days.map((d) => ({ n: d.n, label: num(d.n, lang), name: weekday.format(Date.parse(d.iso + 'T12:00:00Z')).replace(/\.$/, '') }));
    const total = _(week.total === 1 ? 'act_total_one' : 'act_total', { n: num(week.total, lang) });
    return withBanner(where, 'archon-week', () => require('../lib/bot-banner').week({ title: _('act_week'), total, days: bars }),
        `${total}: ${bars.map((d) => `${d.name} ${d.label}`).join(', ')}`,
        `-# ${_('act_week')} · ${total}\n${bars.map((d) => `${d.name} ${d.label}`).join(' · ')}`, [
            { text: `### ${_(week.people === 1 ? 'act_people_one' : 'act_people', { n: num(week.people, lang) })}${trend}` },
            { rule: true },
            { text: `${icon('star', where)} ${_('act_top')} ${week.top.map(([k, n]) => `${slash(k)} ${num(n, lang)}`).join(' · ')}` },
            ...(since ? [since] : []),
            insights,
        ]);
}

// ─── About: what can it do? ───
async function aboutCard(client, lang, where) {
    const _ = tr(lang);
    return withBanner(where, 'archon', () => require('../lib/ticket-banner').render({ label: _('about_version', { v: version(client) }), name: 'ARCHON', line: _('about_from'), icon: face(client) }),
        `ARCHON, ${_('about_from')}`, `## ARCHON\n-# ${_('about_version', { v: version(client) })} · ${_('about_from')}`, [
            { text: _('about_desc', { maker: `[Moussa](<${GITHUB_URL}>)` }) },
            { rule: true },
            { text: [['automod', 'about_safe'], ['ticket', 'about_tools'], ['games', 'about_fun'], ['broadcast', 'about_live'], ['brain', 'about_ai'], ['language', 'about_langs']]
                .map(([k, key]) => `${icon(k, where)} ${_(key)}`).join('\n') },
            row(linkBtn(_('btn_add'), inviteUrl(client), 'robot', where), linkBtn(_('btn_dashboard'), DASHBOARD_URL, 'dashboard', where), linkBtn(_('btn_vote'), voteUrl(client), 'votes', where)),
        ]);
}

// ─── Invite: three steps ───
// The steps are about the other server, so they never change. What changes is the server it is shown in: fully set up and
// active, it becomes the proof. Not set up, the public card says nothing; an admin is told in private (setupNote).
const DAY = 86400000;
function essentials(client, guild) {   // the same list as /setup; null outside a server ARCHON is in
    if (!guild || !client.guilds.cache.has(guild.id)) return null;
    try { return require('../lib/setup-checklist').compute(client, guild).items.filter((i) => i.level === 'core'); } catch (e) { console.error('[BOT] checklist:', e.message); return null; }
}

function proofLine(client, lang, guild) {
    const core = essentials(client, guild);
    if (!core?.length || core.some((i) => !i.done)) return null;
    const s = BotStats.getOrCreateBotStats(client.db, guild.id), n = (s.commands_served || 0) + (s.slash_commands_served || 0);
    const days = Math.floor((Date.now() / 1000 - Number(s.join_date || Infinity)) * 1000 / DAY);
    if (!(days >= 30) || n < 100) return null;   // "2 days here, 6 commands" would convince nobody
    const [x, unit] = days >= 730 ? [Math.floor(days / 365), 'year'] : [Math.max(1, Math.floor(days / 30.44)), 'month'];
    const time = new Intl.NumberFormat(locale(lang), { style: 'unit', unit, unitDisplay: 'long' }).format(x);
    const name = String(guild.name || '').replace(/[*_`~|\\<>#[\]]/g, '').trim();
    return `${icon('round_ok', guild)} **${tr(lang)('proof', { server: name })}**\n-# ${tr(lang)('proof_numbers', { time, n: num(n, lang) })}`;
}

// For an admin of a server whose essentials aren't finished: what is left. Once a week at most for each person
function setupNote(client, lang, interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return null;
    const core = essentials(client, interaction.guild), left = core?.filter((i) => !i.done);
    if (!left?.length) return null;
    const key = `invite_note:${interaction.guild.id}:${interaction.user.id}`, db = client.db;
    try {
        db.prepare('CREATE TABLE IF NOT EXISTS bot_meta (key TEXT PRIMARY KEY, value TEXT)').run();
        if (Date.now() - Number(db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(key)?.value || 0) < 7 * DAY) return null;
        db.prepare('INSERT OR REPLACE INTO bot_meta (key, value) VALUES (?, ?)').run(key, String(Date.now()));
    } catch (e) { console.error('[BOT] setup note:', e.message); return null; }
    const names = left.map((i) => i.key === 'botRole' ? tr(lang)('note_role') : t(`setup.check.item_${i.key}`, lang));
    return `${icon('tool', interaction)} **${tr(lang)('note_title', { done: core.length - left.length, total: core.length })}**\n`
        + tr(lang)('note_left', { list: names.join(' · '), setup: mention(client, 'setup') });
}

function inviteCard(client, lang, guild, where) {
    const _ = tr(lang);
    let proof = null;
    try { proof = proofLine(client, lang, guild); } catch (e) { console.error('[BOT] invite:', e.message); }
    return v2.card(null, [
        { thumbnail: [`## ${_('invite_title')}\n${_('invite_desc')}`, face(client, 128)] },
        { rule: true },
        ...(proof ? [{ text: proof }, { rule: true }] : []),
        { text: `${_('invite_steps', { setup: '`/setup`' })}\n-# ${_('invite_perms')}` },
        row(linkBtn(_('btn_add'), inviteUrl(client, guild ? 'bot' : 'dm'), 'robot', where), linkBtn(_('btn_help'), SUPPORT_URL, 'info', where)),
    ]);
}

// ─── Socials: one line and one button per link ───
// Link buttons never expire, even after a restart.
function socialsCard(client, lang, where) {
    const _ = tr(lang);
    const line = (kind, name, url, verb) => ({ section: [`${icon(kind, where)} **${name}**\n-# ${_('socials_' + kind)}`, linkBtn(_(verb), url)] });
    return v2.card(null, [
        { text: `## ${_('socials_title')}\n${_('socials_desc')}` },
        { rule: true },
        line('discord', 'Discord', SUPPORT_URL, 'go_join'),
        line('tiktok', 'TikTok', SOCIALS.tiktok, 'go_watch'),
        line('instagram', 'Instagram', SOCIALS.instagram, 'go_follow'),
        line('facebook', 'Facebook', SOCIALS.facebook, 'go_follow'),
        line('whatsapp', 'WhatsApp', SOCIALS.whatsapp, 'go_write'),
    ]);
}

// where = the interaction or message being answered: it tells which emojis and files are allowed there
async function build(sub, client, lang, db, guild, where) {
    switch (sub) {
        case 'ping': return pingCard(client, lang, db, where);
        case 'alive': return aliveCard(client, lang, db, where);
        case 'stats': return statsCard(client, lang, db, where);
        case 'activity': return activityCard(client, lang, db, guild, where);
        case 'about': return aboutCard(client, lang, where);
        case 'invite': return inviteCard(client, lang, guild, where);
        case 'socials': return socialsCard(client, lang, where);
        default: return null;
    }
}

// ─── Refresh buttons (routed from index.js) ───
const lastRun = new Map();
async function handleButton(interaction, client) {
    const sub = interaction.customId.split(':')[1];
    if (!['ping', 'stats', 'alive'].includes(sub)) return interaction.deferUpdate().catch(() => {});
    const key = interaction.message.id;
    if (Date.now() - (lastRun.get(key) || 0) < REFRESH_PAUSE_MS) return interaction.deferUpdate().catch(() => {});
    if (lastRun.size > 500) lastRun.clear();
    lastRun.set(key, Date.now());
    await interaction.deferUpdate();
    const card = await build(sub, client, slashLang(interaction), client.db, interaction.guild, interaction);
    return interaction.editReply({ ...card, attachments: [] });   // the old banner, if any, goes with the old numbers
}

const desc = (en, fr, zh) => ({ en, loc: { fr, 'zh-CN': zh } });
const SUB_DESC = {
    ping: desc('Check how fast ARCHON is answering', 'Vérifie la vitesse de réponse d’ARCHON', '查看 ARCHON 的响应速度'),
    alive: desc('Is everything working?', 'Est-ce que tout fonctionne ?', '一切都正常运行吗？'),
    stats: desc('Servers, members and games across all servers', 'Serveurs, membres et parties, tous serveurs confondus', '所有服务器的总数：服务器、成员和游戏'),
    activity: desc('The last 7 days of ARCHON on this server', 'Les 7 derniers jours d’ARCHON sur ce serveur', 'ARCHON 在本服务器的最近 7 天'),
    about: desc('What ARCHON can do and who made it', 'Ce que sait faire ARCHON et qui l’a créé', 'ARCHON 能做什么，由谁制作'),
    invite: desc('Add ARCHON to another server', 'Ajoute ARCHON à un autre serveur', '把 ARCHON 添加到其他服务器'),
    socials: desc('ARCHON’s social links and community', 'Les réseaux et la communauté d’ARCHON', 'ARCHON 的社交链接和社区'),
};

const data = new SlashCommandBuilder()
    .setName('bot')
    .setDescription('Ping, stats, activity, about, invite and socials')
    .setDescriptionLocalizations({ fr: 'Ping, stats, activité, à propos, invitation et réseaux', 'zh-CN': '延迟、统计、活跃度、关于、邀请和社交' });
for (const [name, d] of Object.entries(SUB_DESC)) {
    data.addSubcommand(s => s.setName(name).setDescription(d.en).setDescriptionLocalizations(d.loc));
}

module.exports = {
    _week: weekNumbers,
    name: 'bot',
    userApp: true,   // DMs too: /bot invite to share ARCHON in a conversation (lib/slash-payload.js)
    aliases: Object.values(SUB_ALIASES).flat(),
    description: 'Ping, stats, activity, about, invite and socials',
    category: 'SYSTEM',
    cooldown: 3000,
    usage: '.bot <ping|alive|stats|activity|about|invite|socials>',
    examples: ['.bot ping', '.ping', '.about'],
    data,

    run: async (client, message, args, db, serverSettings, usedCommand, lang) => {
        const L = LANGS.includes(lang) ? lang : 'en';
        const used = String(usedCommand || '').toLowerCase();
        const first = String(args[0] || '').toLowerCase();
        const sub = Object.keys(SUB_ALIASES).find(k => SUB_ALIASES[k].includes(used))
            || Object.keys(SUB_ALIASES).find(k => k === first || SUB_ALIASES[k].includes(first));
        if (!sub) {
            const prefix = serverSettings?.prefix || process.env.PREFIX || '.';
            return message.reply(v2.card(null, [{ text: tr(L)('prefix_usage', { prefix }) }])).catch(() => {});
        }
        const card = await build(sub, client, L, db, message.guild, message);
        return message.reply(card).catch(e => console.error('[BOT]', sub, e.message));
    },

    execute: async (interaction, client) => {
        const sub = interaction.options.getSubcommand();
        // these three draw a banner, which can take longer than the 3 seconds Discord waits
        const slow = ['stats', 'activity', 'about'].includes(sub);
        if (slow) await interaction.deferReply();
        const card = await build(sub, client, slashLang(interaction), client.db, interaction.guild, interaction);
        try { await (slow ? interaction.editReply(card) : interaction.reply(card)); } catch (e) { return console.error('[BOT]', sub, e.message); }
        if (sub === 'alive' && interaction.user.id === process.env.OWNER_ID) await interaction.followUp({ content: machine(client), flags: 64 }).catch(() => {});
        const note = sub === 'invite' ? setupNote(client, slashLang(interaction), interaction) : null;
        if (note) await interaction.followUp({ content: note, flags: 64 }).catch(() => {});
    },

    handleButton,
    _internal: { measure, tierOf, uptime, SUB_ALIASES },
};
