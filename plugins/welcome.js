// ╔══════════════════════════════════════════════════════════════════════╗
// ║  🦅 ARCHON CG-223 — WELCOME/GOODBYE PLUGIN v4.3                    ║
// ║  FIX: Single render path — removed duplicate canvas call           ║
// ║  FIX: index.js fallbackWelcome/fallbackGoodbye now DISABLED        ║
// ║       when this plugin is loaded (client.welcome is set)           ║
// ╚══════════════════════════════════════════════════════════════════════╝

const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    EmbedBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    PermissionFlagsBits,
    SectionBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    SlashCommandBuilder,
    TextDisplayBuilder,
    ThumbnailBuilder,
} = require('discord.js');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const { t } = require('../lib/i18n');
const { toV2 } = require('../lib/v2convert');   // classic embeds -> Components V2 cards
const Style = require('./welcome-style.js');

// Card sends upload a file — the check must mirror the send (View/Send/Embed + Attach Files)
// What the welcome/goodbye card needs (a Components V2 message with an image): the same rule as .postcheck and the dashboard.
const _CARD_NEEDED = require('../lib/canPost').neededFor('welcome');
const { safeSend, canSend } = require('../lib/safeSend');

// ================= JOIN-DATE PERSISTENCE =================
// guildMemberRemove carries no join date: members not in cache (e.g. bot
// restarted since they joined) arrive with joinedTimestamp = null, and the
// goodbye card fell back to '< 1 min'. Persist join dates in SQLite so
// "Stayed:" is always exact.
let _joinTableReady = false;
const _joinBackfilled = new Set();
function ensureJoinTable(db) {
    if (_joinTableReady || !db) return;
    try {
        db.prepare('CREATE TABLE IF NOT EXISTS member_joins (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id))').run();
        _joinTableReady = true;
    } catch (e) { console.error('[WELCOME] member_joins init failed:', e.message); }
}
function recordJoin(db, guildId, userId, ts) {
    if (!db || !ts) return;
    try { db.prepare('INSERT OR REPLACE INTO member_joins (guild_id, user_id, joined_at) VALUES (?, ?, ?)').run(String(guildId), String(userId), ts); } catch (e) {}
}
function lookupJoin(db, guildId, userId) {
    if (!db) return null;
    try { const r = db.prepare('SELECT joined_at FROM member_joins WHERE guild_id = ? AND user_id = ?').get(String(guildId), String(userId)); return r ? r.joined_at : null; } catch (e) { return null; }
}
async function backfillJoins(db, guild) {
    if (!db || !guild || _joinBackfilled.has(guild.id)) return;
    _joinBackfilled.add(guild.id);
    try {
        const all = await guild.members.fetch();
        const stmt = db.prepare('INSERT OR IGNORE INTO member_joins (guild_id, user_id, joined_at) VALUES (?, ?, ?)');
        for (const m of all.values()) if (m.joinedTimestamp) stmt.run(String(guild.id), String(m.id), m.joinedTimestamp);
    } catch (e) { console.error('[WELCOME] join backfill failed:', e.message); }
}

// ================= MEMBER NUMBER =================
// The number on the welcome card counts arrivals, not the members present: when someone left, the next newcomer used
// to get the same number again. It starts from everyone ARCHON has seen on the server (member_joins).
//   memberNumber(db, guild)        → the last number given
//   memberNumber(db, guild, true)  → the next one, for a newcomer
function memberNumber(db, guild, next = false) {
    const gid = String(guild.id);
    try {
        db.prepare('CREATE TABLE IF NOT EXISTS member_numbers (guild_id TEXT PRIMARY KEY, last INTEGER NOT NULL)').run();
        ensureJoinTable(db);
        const last = db.prepare('SELECT last FROM member_numbers WHERE guild_id = ?').get(gid)?.last || 0;
        const seen = db.prepare('SELECT COUNT(*) AS n FROM member_joins WHERE guild_id = ?').get(gid)?.n || 0;
        const n = Math.max(last + (next ? 1 : 0), seen, guild.memberCount || 0);
        if (next) db.prepare('INSERT OR REPLACE INTO member_numbers (guild_id, last) VALUES (?, ?)').run(gid, n);
        return n;
    } catch (e) { console.error('[WELCOME] member number:', e.message); return guild.memberCount; }
}

// ================= HELPERS =================
function applyOwnerEnvFallback(cfg, guildId) {
    if (guildId === process.env.GUILD_ID) {
        cfg.welcomeChannel = cfg.welcomeChannel || process.env.WELCOME_CHANNEL_ID;
        cfg.goodbyeChannel = cfg.goodbyeChannel || process.env.GOODBYE_CHANNEL_ID;
    }
    return cfg;
}

// Ensures canvas renderer always gets a full GuildMember object
// (slash interactions give InteractionGuildMember which lacks displayAvatarURL)
function createMemberProxy(member) {
    if (member && typeof member.displayAvatarURL === 'function') return member;
    if (member && member.user) {
        return new Proxy(member, {
            get(target, prop) {
                if (prop === 'displayAvatarURL') return target.user.displayAvatarURL.bind(target.user);
                if (prop === 'displayName')      return target.user.displayName || target.user.username;
                return target[prop];
            }
        });
    }
    return member;
}

// The accent picked in /leveling config > Banner colours (leveling_themes.welcome_accent), or null
function savedAccent(db, gid) {
    try { const h = db?.prepare('SELECT welcome_accent FROM leveling_themes WHERE guild_id = ?').get(gid)?.welcome_accent; return /^#[0-9a-f]{6}$/i.test(String(h || '')) ? h : null; }
    catch { return null; }   // the table doesn't exist until leveling has run once
}

// ================= WELCOME AFTER VERIFICATION =================
// With the verification gate on (Premium), a newcomer only sees the verification channel. A card sent when they
// join would sit unseen in the welcome channel, with an "[Unverified]" badge, and accounts that never verify
// (bots, raids) would get one too. So on gated servers the card waits: the inviter is noted at join time (it can't
// be found later), and the card is sent the moment verification passes (plugins/verify.js calls afterVerify).
const PENDING_DAYS = 14;
function ensurePending(db) {
    try { db.prepare('CREATE TABLE IF NOT EXISTS welcome_pending (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, inviter TEXT, code TEXT, at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id))').run(); return true; }
    catch (e) { console.error('[WELCOME] welcome_pending init failed:', e.message); return false; }
}
function gateActive(member, db) {
    try { return require('./verify.js').gateActive(member.guild, db); } catch { return false; }
}
// takes the waiting row away (so a member can never get two cards) and returns it, or null
function takePending(db, gid, uid) {
    if (!ensurePending(db)) return null;
    try {
        const row = db.prepare('SELECT inviter, code, at FROM welcome_pending WHERE guild_id = ? AND user_id = ?').get(String(gid), String(uid));
        if (!row) return null;
        const gone = db.prepare('DELETE FROM welcome_pending WHERE guild_id = ? AND user_id = ?').run(String(gid), String(uid));
        if (!gone.changes) return null;   // another verification path took it first
        db.prepare('DELETE FROM welcome_pending WHERE at < ?').run(Date.now() - PENDING_DAYS * 86400000);
        return row.at >= Date.now() - PENDING_DAYS * 86400000 ? row : null;
    } catch (e) { console.error('[WELCOME] pending read:', e.message); return null; }
}
async function afterVerify(member, client, db) {
    db = db || client?.db;
    if (!member?.guild || !db) return;
    const row = takePending(db, member.guild.id, member.id);
    if (!row) return;   // welcomed at join (before this existed), or already welcomed
    const inviter = row.inviter || row.code ? { inviter: row.inviter ? { username: row.inviter } : null, code: row.code } : null;
    await handleWelcome(member, client, db, { verified: true, inviter }).catch((e) => console.error('[WELCOME] after verify:', e.message));
}

// The steps of the welcome card: only for channels that exist on this server
function stepsOf(guild, cfg) {
    const exists = (id) => id && guild.channels.cache.has(String(id));
    const rules = exists(cfg.rulesChannel) ? cfg.rulesChannel : exists(guild.rulesChannelId) ? guild.rulesChannelId : null;
    const steps = [];
    if (rules) steps.push({ id: rules, emoji: em('ic_book', '📖'), text: 'card_do_rules', button: 'btn_open' });
    if (exists(cfg.generalChannel)) steps.push({ id: cfg.generalChannel, emoji: em('ic_chat', '💬'), text: 'card_do_general', button: 'btn_chat' });
    return steps;
}

// What the dashboard needs to draw both cards as this server really gets them: its language, colour, channels and
// buttons. {user} and {server} stay as they are: the dashboard fills them with its example member.
function previewData(client, gid) {
    const guild = client.guilds.cache.get(String(gid));
    if (!guild) return null;
    const ss = client.getServerSettings?.(guild.id) || {};
    const cfg = applyOwnerEnvFallback(Style.normalizeWelcomeConfig(ss), guild.id);
    const lang = cfg.lang = (ss.language && ss.language !== 'auto') ? ss.language : (client.detectLanguage ? client.detectLanguage('welcome', guild.id) : 'en');
    const steps = stepsOf(guild, cfg);
    const buttons = Style.getWelcomeButtons(cfg, { guild, client, user: { id: '0' } }).filter((d) => d.customId)
        .map((d) => ({ id: d.customId.startsWith('welcome_profile') ? 'profile' : 'ai', label: d.label }));
    if (!buttons.some((b) => b.id === 'ai')) buttons.push({ id: 'help', label: t('welcome.btn_help', lang) });
    const number = memberNumber(client.db, guild) + 1, away = Style.fmtDur(98 * 86400000, lang);
    const words = require('../lib/welcome-banner').wordsOf(lang);
    return {
        accent: savedAccent(client.db, guild.id), number, members: guild.memberCount,
        title: words.hello, badge: words.member.replace('{n}', String(number)),
        hello: t('welcome.card_hello', lang, { user: '{user}', guild: '{server}' }) + (steps.length === 2 ? ' ' + t('welcome.card_two_steps', lang) : ''),
        intro: steps.length ? null : t('welcome.card_intro', lang),
        steps: steps.map((s) => ({ kind: s.text === 'card_do_rules' ? 'rules' : 'chat', title: t('welcome.' + s.text, lang), channel: guild.channels.cache.get(String(s.id)).name, button: t('welcome.' + s.button, lang) })),
        buttons,
        bye: {
            title: words.bye, line: Style.cardText(lang, 'bye'), left: Style.cardText(lang, 'left', { name: '{username}' }),
            away: Style.cardText(lang, 'with', { dur: away }), joined: Style.cardText(lang, 'joined', { when: '{date}' }), members: Style.cardText(lang, 'members', { n: guild.memberCount }),
        },
    };
}

// ================= CORE SEND: WELCOME =================
// ── THIS IS THE ONLY PLACE a welcome card is rendered and sent ──
// index.js fallbackWelcome() is bypassed because client.welcome is set.
async function handleWelcome(member, client, db, opts = {}) {
    ensureJoinTable(db);
    await backfillJoins(db, member.guild);
    if (!opts.verified) recordJoin(db, member.guild.id, member.id, member.joinedTimestamp || Date.now());
    const ssRaw = client.getServerSettings?.(member.guild.id) || {};
    let cfg = Style.normalizeWelcomeConfig(ssRaw);
    cfg = applyOwnerEnvFallback(cfg, member.guild.id);
    cfg.welcomeAccent = savedAccent(db || client.db, member.guild.id) || cfg.welcomeAccent;

    if (!cfg.welcomeEnabled || !cfg.welcomeChannel) return;

    // Gated server: note who invited them now (the invite counts move on), send the card when they pass verification
    if (!opts.verified && !member.user?.bot && gateActive(member, db || client.db) && ensurePending(db || client.db)) {
        let inv = null;
        try { inv = await require('../lib/invite-tracker').detect(member.guild); } catch {}
        const invName = inv?.inviter?.username || (inv?.inviter?.tag || '').split('#')[0] || null;
        try {
            (db || client.db).prepare('INSERT OR REPLACE INTO welcome_pending (guild_id, user_id, inviter, code, at) VALUES (?, ?, ?, ?, ?)')
                .run(member.guild.id, member.id, invName, inv?.code || null, Date.now());
            return;
        } catch (e) { console.error('[WELCOME] pending save:', e.message); }   // couldn't hold it: welcome now, as before
    }

    const ch = member.guild.channels.cache.get(cfg.welcomeChannel);
    if (!canSend('welcome', ch, _CARD_NEEDED, { guild: member.guild, channelId: cfg.welcomeChannel })) return;

    const count = memberNumber(db || client.db, member.guild, !opts.test);   // a test uses no number
    const lang = (ssRaw.language && ssRaw.language !== 'auto') ? ssRaw.language : (client.detectLanguage ? client.detectLanguage('welcome', member.guild.id) : 'en');

    // Proxy ensures avatar URL works in all contexts
    const safeMember = createMemberProxy(member);

    // ── Banner drawn for this member. If that fails: the fixed gold one, with their picture beside the text ──
    let banner = null, drawn = true;
    try {
        banner = await require('../lib/welcome-banner').render({ user: member.user, count, lang, accent: cfg.welcomeAccent });
    } catch (e) {
        drawn = false;
        console.error('[WELCOME] banner:', e.message);
        try { banner = require('fs').readFileSync(require('path').join(__dirname, '..', 'assets', 'welcome-banners', 'welcome-gold.png')); } catch { /* a card without a banner */ }
    }

    // ── Steps: only for channels that exist on this server, each with its own button ──
    const steps = stepsOf(member.guild, cfg);

    // ── Greeting: the server's own message, else ARCHON's ──
    let hello = cfg.welcomeMessage
        ? Style.formatTemplate(cfg.welcomeMessage.replaceAll('{membercount}', member.guild.memberCount), member, count)
        : t('welcome.card_hello', lang, { user: member.toString(), guild: member.guild.name });
    if (!cfg.welcomeMessage && steps.length === 2) hello += ' ' + t('welcome.card_two_steps', lang);
    if (!steps.length) hello += '\n' + t('welcome.card_intro', lang);

    // ── Buttons: ARCHON AI and Profile. Help only when the AI answers nowhere on this server ──
    cfg.lang = lang;
    const actions = Style.getWelcomeButtons(cfg, safeMember).filter((d) => d.customId);
    if (!actions.some((d) => d.customId === 'welcome_ai_assistant')) {
        actions.push({ label: t('welcome.btn_help', lang), emoji: em('ic_info', 'ℹ️'), customId: 'welcome_help' });
    }
    const row = new ActionRowBuilder().addComponents(actions.map((d) => new ButtonBuilder()
        .setCustomId(d.customId).setLabel(d.label)
        .setEmoji(d.emoji === '👤' ? em('myprofile', '👤') : d.emoji)
        .setStyle(d.customId === 'welcome_ai_assistant' ? ButtonStyle.Primary : ButtonStyle.Secondary)));

    // ── Last lines: who invited them, and the account's age only when it is under 30 days old ──
    let _inviter = opts.inviter || null;   // noted at join time when the card waited for verification
    if (!opts.verified) try { _inviter = await require('../lib/invite-tracker').detect(member.guild); } catch {}
    const esc = (x) => String(x || '').replace(/([*_`~|\\])/g, '\\$1');
    const info = [];
    const invName = _inviter?.inviter?.username || (_inviter?.inviter?.tag || '').split('#')[0];
    if (invName) info.push(Style.cardText(lang, 'invited', { name: esc(invName) }));
    else if (_inviter?.code) info.push(Style.cardText(lang, 'viaCode', { code: esc(_inviter.code) }));
    const born = member.user.createdTimestamp;
    if (Date.now() - born < 30 * 86400000) {
        info.push(`${em('ic_calendar', '📅')} ${t('welcome.card_new_account', lang, { when: `<t:${Math.floor(born / 1000)}:R>` })}`);
    }

    // ── The card itself, with no coloured side bar ──
    const say = (text) => new TextDisplayBuilder().setContent(text);
    const card = new ContainerBuilder();
    if (banner) card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://welcome.png')));
    if (drawn) card.addTextDisplayComponents(say(hello));
    else card.addSectionComponents(new SectionBuilder().addTextDisplayComponents(say(hello))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(member.user.displayAvatarURL({ size: 256, extension: 'png' }))));
    for (const s of steps) {
        card.addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(say(`${s.emoji} **${t('welcome.' + s.text, lang)}**\n-# <#${s.id}>`))
            .setButtonAccessory(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t('welcome.' + s.button, lang))
                .setURL(`https://discord.com/channels/${member.guild.id}/${s.id}`)));
    }
    card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
        .addActionRowComponents(row);
    if (info.length) card.addTextDisplayComponents(say(info.map((x) => `-# ${x}`).join('\n')));

    await safeSend('welcome', ch, {
        components: [card],
        files: banner ? [new AttachmentBuilder(banner, { name: 'welcome.png' })] : [],
        flags: MessageFlags.IsComponentsV2,
    });
}

// ================= CORE SEND: GOODBYE =================
// ── ONLY place a goodbye card is rendered and sent ──
async function handleGoodbye(member, client, db, opts = {}) {
    // left before passing verification: nobody saw them arrive, so no goodbye card either
    if (!opts.test && member?.guild && takePending(db || client.db, member.guild.id, member.id)) return;
    const ssRaw = client.getServerSettings?.(member.guild.id) || {};
    let cfg = Style.normalizeWelcomeConfig(ssRaw);
    cfg = applyOwnerEnvFallback(cfg, member.guild.id);

    if (!cfg.goodbyeEnabled || !cfg.goodbyeChannel) return;

    const ch = member.guild.channels.cache.get(cfg.goodbyeChannel);
    if (!canSend('goodbye', ch, require('../lib/canPost').neededFor('goodbye'), { guild: member.guild, channelId: cfg.goodbyeChannel })) return;

    ensureJoinTable(db);
    await backfillJoins(db, member.guild);
    const ssRawGoodbye = client.getServerSettings?.(member.guild.id) || {};
    const goodbyeLang = (ssRawGoodbye.language && ssRawGoodbye.language !== 'auto') ? ssRawGoodbye.language : (client.detectLanguage ? client.detectLanguage('welcome', member.guild.id) : 'en');
    // Unknown join date: no duration at all (it used to say "< 1 min" for members who stayed for years)
    const joinedAt  = member.joinedTimestamp || lookupJoin(db, member.guild.id, member.id);
    const stayedMs  = joinedAt ? Date.now() - joinedAt : null;
    const away = (l) => (stayedMs == null ? null : Style.cardText(l, 'with', { dur: Style.fmtDur(stayedMs, l) }));
    const safeMember = createMemberProxy(member);
    const user = member.user || member;

    const name = String(member.displayName || user.globalName || user.username || '?').replace(/([*_`~|\\])/g, '\\$1');
    const left = Style.cardText(goodbyeLang, 'left', { name });
    const line = cfg.goodbyeMessage
        ? Style.formatTemplate(cfg.goodbyeMessage, safeMember, member.guild.memberCount)
        : Style.cardText(goodbyeLang, 'bye');

    // The banner, unless the server prefers the compact card. If the drawing fails, the compact card goes out
    let banner = null;
    if (readCfg(db || client.db, member.guild.id).goodbye_style !== 'compact') {
        try { banner = await require('../lib/welcome-banner').renderBye({ user, lang: goodbyeLang, accent: savedAccent(db || client.db, member.guild.id), away }); }
        catch (e) { console.error('[WELCOME] goodbye banner:', e.message); }
    }

    const info = [];
    if (!banner && stayedMs != null) info.push(away(goodbyeLang));   // the banner already shows it
    if (joinedAt) info.push(Style.cardText(goodbyeLang, 'joined', { when: `<t:${Math.floor(joinedAt / 1000)}:d>` }));
    info.push(Style.cardText(goodbyeLang, 'members', { n: member.guild.memberCount.toLocaleString(goodbyeLang === 'fr' ? 'fr-FR' : 'en-US') }));
    info[0] = info[0].charAt(0).toUpperCase() + info[0].slice(1);

    const say = (text) => new TextDisplayBuilder().setContent(text);
    const card = new ContainerBuilder();
    if (banner) {
        card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://goodbye.png')))
            .addTextDisplayComponents(say(line));
    } else {
        const head = say(`### ${left}\n${line}`);
        let avatar = null;
        try { avatar = user.displayAvatarURL({ size: 256, extension: 'png' }); } catch {}
        if (avatar) card.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head).setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)));
        else card.addTextDisplayComponents(head);
    }
    card.addTextDisplayComponents(say(`-# ${info.join(' · ')}`));

    await safeSend('goodbye', ch, {
        components: [card],
        files: banner ? [new AttachmentBuilder(banner, { name: 'goodbye.png' })] : [],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    });
}


// ================= /welcome PANEL =================
// One card, like /channels and /roles: each card's real state, on/off, the message (written in a window, with a
// preview), back to the default text, and a real test that says why when it can't post. The opener's id is in every
// customId, so nobody else can drive it.
const WL = (k, lang, v) => t(`welcome.${k}`, lang, v || {});
const LANGS4 = ['en', 'fr', 'zh', 'ar'];
const langOf = (client, gid, where, uid) => { const l = require('../lib/pick-lang').pickLang(client, gid, where, uid); return LANGS4.includes(l) ? l : 'en'; };
const canManage = (member) => !!member?.permissions?.has(PermissionFlagsBits.ManageGuild);
const KIND = {
    welcome: { channel: 'welcome_channel', message: 'welcome_message', enabled: 'welcome_enabled', need: 'welcome' },
    goodbye: { channel: 'goodbye_channel', message: 'goodbye_message', enabled: 'goodbye_enabled', need: 'goodbye' },
};
const MAX_MSG = 1000;
const KEEP = { user: '{user}', server: '{server}', count: '{count}', age: '{age}' };   // shown as they are, for admins to copy

function readCfg(db, gid) {
    try { return db.prepare('SELECT welcome_channel, goodbye_channel, welcome_message, goodbye_message, welcome_enabled, goodbye_enabled, goodbye_style FROM server_settings WHERE guild_id = ?').get(gid) || {}; }
    catch { return {}; }
}
function writeCol(client, gid, col, value) {
    try {
        client.db.prepare('INSERT OR IGNORE INTO server_settings (guild_id) VALUES (?)').run(gid);
        client.db.prepare(`UPDATE server_settings SET ${col} = ? WHERE guild_id = ?`).run(value, gid);
    } catch (e) { console.error('[WELCOME] save:', e.message); return false; }
    try { client.settings?.delete?.(gid); } catch { /* reloads on next read */ }
    return true;
}
// why a card of this kind can't go out right now (null when it can)
function blocker(guild, row, kind, lang) {
    const k = KIND[kind];
    if (row[k.enabled] === 0) return WL('why_off', lang);
    const id = row[k.channel];
    if (!id) return WL('why_nochannel', lang);
    const ch = guild.channels.cache.get(String(id));
    if (!ch) return WL('why_gone', lang);
    const canPost = require('../lib/canPost');
    const d = canPost.diagnose(guild, ch, guild.members.me, canPost.neededFor(k.need));
    if (d.ok) return null;
    return d.reason === 'private' ? WL('why_private', lang) : WL('why_perms', lang, { perms: canPost.localize(d.missing || [], lang).join(', ') });
}

// Who changed a message last, and from where (the panel or the dashboard), so the panel can say it.
function editsTable(db) {
    try { db.prepare('CREATE TABLE IF NOT EXISTS welcome_edits (guild_id TEXT, kind TEXT, source TEXT, user_id TEXT, at INTEGER, PRIMARY KEY (guild_id, kind))').run(); return true; }
    catch { return false; }
}
function noteEdit(db, gid, kind, source, userId) {
    if (!KIND[kind] || !editsTable(db)) return;
    try { db.prepare('INSERT OR REPLACE INTO welcome_edits (guild_id, kind, source, user_id, at) VALUES (?, ?, ?, ?, ?)').run(String(gid), kind, source, userId ? String(userId) : null, Date.now()); }
    catch (e) { console.error('[WELCOME] edit log:', e.message); }
}
function lastEdit(db, gid, kind) {
    if (!editsTable(db)) return null;
    try { return db.prepare('SELECT source, user_id, at FROM welcome_edits WHERE guild_id = ? AND kind = ?').get(String(gid), kind) || null; }
    catch { return null; }
}

// Panels still open, so a change made on the dashboard shows up in them by itself.
// A prefix panel is a normal message (edited for 30 min); a slash or /setup panel is edited through its
// interaction, which Discord allows for 15 min.
const LIVE = new Map();   // guildId -> [{ msg?, ix?, ownerId, lang, until }]
function track(gid, handle) {
    const now = Date.now();
    const id = (h) => h.msg?.id || h.ix?.message?.id || h.ix?.id;
    const list = (LIVE.get(gid) || []).filter((h) => h.until > now && id(h) !== id(handle));
    list.push(handle);
    LIVE.set(gid, list.slice(-5));
}
async function refreshPanels(client, gid, notice) {
    const list = (LIVE.get(String(gid)) || []).filter((h) => h.until > Date.now());
    LIVE.set(String(gid), list);
    const guild = client.guilds.cache.get(String(gid));
    if (!guild || !list.length) return;
    for (const h of list) {
        const view = panel(guild, client, h.lang, h.ownerId, notice ? `> ${WL(notice, h.lang)}` : null);
        try {
            if (h.msg) await h.msg.edit({ components: view.components, allowedMentions: view.allowedMentions });
            else await h.ix.editReply({ components: view.components, allowedMentions: view.allowedMentions });
        } catch { h.until = 0; }   // deleted or too old: stop trying
    }
}
// Called by the dashboard API after it saved settings: note who changed a message and redraw open panels.
function dashboardSaved(client, gid, keys) {
    const touched = (re) => keys.some((k) => re.test(String(k).toLowerCase().replace(/_/g, '')));
    let any = false;
    if (touched(/^welcomemessage$|^message$/)) { noteEdit(client.db, gid, 'welcome', 'dashboard'); any = true; }
    if (touched(/^goodbyemessage$|^goodbyemsg$/)) { noteEdit(client.db, gid, 'goodbye', 'dashboard'); any = true; }
    if (any || touched(/^(welcome|goodbye)(enabled|channel|style)$/)) refreshPanels(client, gid, 'panel_live_dashboard').catch(() => {});
}

function panel(guild, client, lang, ownerId, notice) {
    const { icon } = require('../lib/ui/icons');
    const row = readCfg(client.db, guild.id);
    const quote = (txt) => `> ${String(txt).replace(/\n/g, '\n> ').slice(0, 300)}`;
    const c = new ContainerBuilder().setAccentColor(0x39FF14);
    let gated = false;
    try { gated = require('./verify.js').gateActive(guild, client.db); } catch { /* no verification module */ }
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `-# ARCHON · ${WL('panel_title', lang)}\n## ${icon('ch_welcome', guild)} ${WL('panel_heading', lang, { guild: guild.name })}${gated ? `\n-# ${WL('panel_gated', lang)}` : ''}`));
    if (notice) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(notice));

    for (const kind of ['welcome', 'goodbye']) {
        const k = KIND[kind];
        const on = row[k.enabled] !== 0;
        const why = blocker(guild, row, kind, lang);
        const chText = row[k.channel] ? (guild.channels.cache.has(String(row[k.channel])) ? `<#${row[k.channel]}>` : WL('why_gone', lang)) : WL('panel_nochannel', lang);
        const mark = !on ? '–' : why ? '!' : '✓';
        let msg = `-# ${WL(kind === 'welcome' ? 'panel_default_welcome' : 'panel_default_goodbye', lang)}`;
        if (row[k.message]) {
            // shown the way members will see it, with the person who opened the panel as the sample member
            let shown = row[k.message];
            try { shown = Style.formatTemplate(shown, guild.members.cache.get(String(ownerId)) || guild.members.me, kind === 'welcome' ? memberNumber(client.db, guild) : guild.memberCount); } catch { /* raw text */ }
            const ed = lastEdit(client.db, guild.id, kind);
            const when = ed?.at ? ` <t:${Math.floor(ed.at / 1000)}:R>` : '';
            const who = !ed ? WL('panel_custom', lang)
                : ed.source === 'dashboard' ? WL('panel_custom_dashboard', lang, { when })
                : WL('panel_custom_discord', lang, { user: ed.user_id ? `<@${ed.user_id}>` : '?', when });
            msg = `-# ${icon('file', guild)} ${who}\n${quote(shown)}`;
        }
        let text = `\`${mark}\` **${WL(kind === 'welcome' ? 'panel_welcome' : 'panel_goodbye', lang)}** · ${chText}\n${msg}`;
        if (on && why) text += `\n-# ${icon('warn', guild)} ${why}`;
        if (kind === 'welcome') {
            const accent = savedAccent(client.db, guild.id);
            text += `\n-# ${WL('panel_colour', lang, { colour: accent ? require('../lib/colors').nameOf(accent, lang) : WL('panel_colour_default', lang) })}`;
        }
        c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
        const buttons = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`wel:toggle:${kind}:${ownerId}`).setLabel(WL(on ? 'btn_on' : 'btn_off', lang)).setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary).setEmoji(icon(on ? 'on' : 'off', guild)),
            new ButtonBuilder().setCustomId(`wel:msg:${kind}:${ownerId}`).setLabel(WL(row[k.message] ? 'btn_edit' : 'btn_customize', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('file', guild)),
            new ButtonBuilder().setCustomId(`wel:test:${kind}:${ownerId}`).setLabel(WL('btn_test', lang)).setStyle(ButtonStyle.Primary).setEmoji(icon('next', guild)));
        if (row[k.message]) buttons.addComponents(new ButtonBuilder().setCustomId(`wel:reset:${kind}:${ownerId}`).setLabel(WL('btn_reset', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('refresh', guild)));
        if (kind === 'goodbye') buttons.addComponents(new ButtonBuilder().setCustomId(`wel:style:goodbye:${ownerId}`).setStyle(ButtonStyle.Secondary)
            .setLabel(WL(row.goodbye_style === 'compact' ? 'btn_look_compact' : 'btn_look_banner', lang)).setEmoji(em('ic_photo', '🖼️')));
        c.addActionRowComponents(buttons);
    }
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    // these open the /channels panel and the banner colours card in place (their own handlers take over)
    c.addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`chan:back:${ownerId}`).setLabel(WL('btn_channels', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('ch_title', guild)),
        new ButtonBuilder().setCustomId('lvl:tm:welcome').setLabel(WL('btn_colours', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('palette', guild))));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${WL('panel_vars', lang, KEEP)}`));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function handleComponent(ix, client) {
    const guild = ix.guild;
    if (!guild) return;
    const lang = langOf(client, guild.id, ix, ix.user.id);
    const [, action, kind, ownerId] = ix.customId.split(':');
    const say = (content) => ix.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
    if (!/^\d{17,20}$/.test(String(ownerId || ''))) return say(WL('panel_expired', lang));
    if (ix.user.id !== ownerId) return say(WL('panel_not_yours', lang));
    if (!canManage(ix.member)) return say(WL('admin_only', lang));
    const k = KIND[kind];
    if (!k) return say(WL('panel_expired', lang));
    track(guild.id, { ix, ownerId, lang, until: Date.now() + 14 * 60000 });   // this interaction can edit the panel for 15 min
    const redraw = (notice) => (ix.isModalSubmit?.() && !ix.isFromMessage?.() ? say(notice) : ix.update(panel(guild, client, lang, ownerId, notice)).catch((e) => console.error('[WELCOME] panel:', e.message)));

    // from /setup, or back from the colour page (its banner preview is dropped)
    if (action === 'open') return ix.update({ ...panel(guild, client, lang, ownerId), attachments: [] }).catch((e) => console.error('[WELCOME] panel:', e.message));
    if (action === 'toggle') {
        const on = readCfg(client.db, guild.id)[k.enabled] !== 0;
        writeCol(client, guild.id, k.enabled, on ? 0 : 1);
        return redraw();
    }
    if (action === 'style') {
        const compact = readCfg(client.db, guild.id).goodbye_style === 'compact';
        writeCol(client, guild.id, 'goodbye_style', compact ? null : 'compact');
        return redraw();
    }
    if (action === 'reset') {
        writeCol(client, guild.id, k.message, null);
        noteEdit(client.db, guild.id, kind, 'discord', ix.user.id);
        return redraw(`> ${WL('panel_reset_done', lang)}`);
    }
    if (action === 'msg') {
        const { ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
        const current = readCfg(client.db, guild.id)[k.message] || '';
        const input = new TextInputBuilder().setCustomId('text').setLabel(WL('modal_label', lang).slice(0, 45)).setStyle(TextInputStyle.Paragraph)
            .setMaxLength(MAX_MSG).setRequired(true).setPlaceholder(WL(kind === 'welcome' ? 'modal_ph_welcome' : 'modal_ph_goodbye', lang, KEEP).slice(0, 100));
        if (current) input.setValue(current.slice(0, MAX_MSG));
        return ix.showModal(new ModalBuilder().setCustomId(`wel:save:${kind}:${ownerId}`).setTitle(WL(kind === 'welcome' ? 'modal_title_welcome' : 'modal_title_goodbye', lang).slice(0, 45))
            .addComponents(new ActionRowBuilder().addComponents(input))).catch((e) => console.error('[WELCOME] modal:', e.message));
    }
    if (action === 'save') {
        const text = String(ix.fields.getTextInputValue('text') || '').trim().slice(0, MAX_MSG);
        if (!text) return say(WL('panel_empty', lang));
        writeCol(client, guild.id, k.message, text);
        noteEdit(client.db, guild.id, kind, 'discord', ix.user.id);
        const member = await guild.members.fetch(ix.user.id).catch(() => ix.member);
        let preview = text;
        try { preview = Style.formatTemplate(text, member, kind === 'welcome' ? memberNumber(client.db, guild) : guild.memberCount); } catch { /* the raw text is preview enough */ }
        return redraw(`> ${WL('panel_saved', lang)}\n${preview.split('\n').map((x) => `-# ${x}`).join('\n').slice(0, 900)}`);
    }
    if (action === 'test') {
        const row = readCfg(client.db, guild.id);
        const why = blocker(guild, row, kind, lang);
        if (why) return say(`${WL('test_blocked', lang)} ${why}`);
        await ix.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
        const member = await guild.members.fetch(ix.user.id).catch(() => null);
        if (!member) return ix.editReply({ content: WL('test_failed', lang) }).catch(() => {});
        try {
            if (kind === 'welcome') await handleWelcome(member, client, client.db, { verified: true, test: true });
            else await handleGoodbye(member, client, client.db, { test: true });
            return ix.editReply({ content: WL('test_sent', lang, { channel: `<#${row[k.channel]}>` }) }).catch(() => {});
        } catch (e) {
            console.error('[WELCOME] test:', e.message);
            return ix.editReply({ content: WL('test_failed', lang) }).catch(() => {});
        }
    }
    return say(WL('panel_expired', lang));
}

// ================= MODULE =================
module.exports = {
    afterVerify,
    name: 'welcome',
    category: 'CONFIG',
    aliases: ['goodbye', 'leave', 'join', 'welcomecard'],
    description: 'Welcome and goodbye cards with warm greetings, character art and real account age.',
    usage: '.welcome config | .welcome test | .welcome message <text> | .welcome goodbyemsg <text>',
    cooldown: 1000,

    // ── These two hooks are called by index.js GuildMemberAdd/Remove ──
    // index.js checks: if (client.welcome?.onMemberAdd) → calls this
    // This means index.js fallbackWelcome() is SKIPPED automatically ✅
    async onMemberAdd(member, client, db) {
        await handleWelcome(member, client, db);
    },

    async onMemberRemove(member, client, db) {
        await handleGoodbye(member, client, db);
    },

    handleComponent,
    panel,
    dashboardSaved,
    previewData,

    // ================= PREFIX COMMAND: .welcome opens the panel =================
    run: async (client, message) => {
        if (!message.guild) return;
        const lang = langOf(client, message.guild.id, message, message.author.id);
        if (!canManage(message.member)) return message.reply(WL('admin_only', lang)).catch(() => {});
        const sent = await message.reply(panel(message.guild, client, lang, message.author.id)).catch((e) => { console.error('[WELCOME] panel:', e.message); return null; });
        if (sent) track(message.guild.id, { msg: sent, ownerId: message.author.id, lang, until: Date.now() + 30 * 60000 });
        return sent;
    },

    // ================= SLASH COMMAND: /welcome opens the panel =================
    data: new SlashCommandBuilder()
        .setName('welcome')
        .setDescription('Welcome and goodbye cards: channels, messages, on/off and a test')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    execute: async (ix, client) => {
        if (!ix.guild) return;
        const lang = langOf(client, ix.guild.id, ix, ix.user.id);
        if (!canManage(ix.member)) return ix.reply({ content: WL('admin_only', lang), flags: MessageFlags.Ephemeral });
        const view = panel(ix.guild, client, lang, ix.user.id);
        await ix.reply({ ...view, flags: view.flags | MessageFlags.Ephemeral });
        track(ix.guild.id, { ix, ownerId: ix.user.id, lang, until: Date.now() + 14 * 60000 });
    }
};
