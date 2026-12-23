'use strict';
// /rules — the server's rules as one card.
//   show      the rules, privately, for whoever asks (accept and translate buttons included)
//   settings  the admins' card: write them (alone or with ARCHON AI), post them, their look, the role given on accept
//   edit      the form alone, filled with the current rules or what the rules channel already says
//   panel     posts the rules in the rules channel (/channels), or updates the ones already there
// Any way of writing rules is understood (lib/rules-format.js). lib/rules-card.js draws the cards, lib/rules-ai.js talks to
// the AI: it only ever makes a draft, shown privately, and nothing is posted before an admin presses the button.
// Saving updates the posted rules in place and keeps the ten previous texts, so a change can always be undone.
// "Read in my language" translates them privately, once per language and version.
// Buttons, menus and forms use rules:… ids routed from index.js; old panels (rules_accept_<id>) still work.
// Words: lang/<locale>/rules.json.
const {
    SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
    StringSelectMenuBuilder, LabelBuilder, RadioGroupBuilder, RadioGroupOptionBuilder, CheckboxGroupBuilder, CheckboxGroupOptionBuilder,
    PermissionFlagsBits: P,
} = require('discord.js');
const card = require('../lib/rules-card');
const ai = require('../lib/rules-ai');
const F = require('../lib/rules-format');
const v2 = require('../lib/games/v2');
const { icon } = require('../lib/ui/icons');
const { t } = require('../lib/i18n');
const { pickLang } = require('../lib/pick-lang');

const V2 = MessageFlags.IsComponentsV2;
const EPH = MessageFlags.Ephemeral;
const QUIET = { parse: [] };
const { words } = card;
const langOf = (client, gid, ix, uid) => pickLang(client, gid, ix || null, uid) || 'en';
const now = () => Math.floor(Date.now() / 1000);

// ─── storage ───
let ready = false;
function ensure(db) {
    if (ready) return;
    db.prepare('CREATE TABLE IF NOT EXISTS server_rules (guild_id TEXT PRIMARY KEY, rules_text TEXT, updated_at INTEGER)').run();
    const cols = db.prepare('PRAGMA table_info(server_rules)').all().map((c) => c.name);
    // panel_message_id holds several ids, separated by commas, when the rules take more than one message
    for (const [c, type] of [['color', 'TEXT'], ['title', 'TEXT'], ['welcome_on', 'INTEGER DEFAULT 1'], ['accept_role_id', 'TEXT'], ['panel_channel_id', 'TEXT'], ['panel_message_id', 'TEXT'], ['ai_brief', 'TEXT']]) {
        if (!cols.includes(c)) db.prepare(`ALTER TABLE server_rules ADD COLUMN ${c} ${type}`).run();
    }
    db.prepare('CREATE TABLE IF NOT EXISTS rules_acceptance (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, accepted_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id))').run();
    db.prepare('CREATE TABLE IF NOT EXISTS rules_translations (guild_id TEXT NOT NULL, lang TEXT NOT NULL, hash TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (guild_id, lang))').run();
    db.prepare('CREATE TABLE IF NOT EXISTS rules_ai_usage (guild_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (guild_id, day))').run();
    db.prepare('CREATE TABLE IF NOT EXISTS rules_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, title TEXT, rules_text TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0)').run();
    db.prepare('CREATE TABLE IF NOT EXISTS rules_drafts (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, text TEXT NOT NULL, brief TEXT, made_at INTEGER NOT NULL)').run();
    ready = true;
}
function getRow(db, gid) { ensure(db); return db.prepare('SELECT * FROM server_rules WHERE guild_id = ?').get(gid) || {}; }
function save(db, gid, patch) {
    ensure(db);
    const keys = Object.keys(patch);
    db.prepare(`INSERT INTO server_rules (guild_id, ${keys.join(', ')}) VALUES (?, ${keys.map(() => '?').join(', ')})
        ON CONFLICT(guild_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}`).run(gid, ...keys.map((k) => patch[k]));
}

// The text is the only thing "updated …" speaks about: a new colour or a new role is not a change of the rules
function setText(db, gid, rules_text, title) {
    save(db, gid, { rules_text, title, updated_at: now() });
    try { require('../lib/rules-text').forget(gid); } catch { /* ARCHON AI reads it later */ }
}
const versions = {
    // → the number of the version kept, null when there was no text yet
    keep: (db, gid, r, undone) => (String(r.rules_text || '').trim() ? Number(db.prepare('INSERT INTO rules_versions (guild_id, title, rules_text, undone) VALUES (?, ?, ?, ?)').run(gid, r.title || null, r.rules_text, undone).lastInsertRowid) : null),
    last: (db, gid, undone) => { ensure(db); return db.prepare('SELECT * FROM rules_versions WHERE guild_id = ? AND undone = ? ORDER BY id DESC LIMIT 1').get(gid, undone); },
};
// → the version that undoes this change, null when nothing changed or nothing was there before
function saveText(db, gid, text, title) {
    const cur = getRow(db, gid);
    if (cur.rules_text === text && (cur.title || null) === (title || null)) return null;
    return db.transaction(() => {
        const before = versions.keep(db, gid, cur, 0);
        db.prepare('DELETE FROM rules_versions WHERE guild_id = ? AND (undone = 1 OR id NOT IN (SELECT id FROM rules_versions WHERE guild_id = ? AND undone = 0 ORDER BY id DESC LIMIT 10))').run(gid, gid);
        setText(db, gid, text, title || null);
        return before;
    })();
}
// back: to the version before, else forward to the one that was undone. id: the version the button was made for, so that a second
// click, or a card opened before someone else's change, never undoes more than what it says
// → { other: the version that takes this step back } or { why: 'nothingUndo' (nowhere to go) | 'undoLate' (the text changed since) }
const steps = new Map();   // for a second click: the version a step used, or "draft <id>" for a draft that was posted → the version that takes it back
function step(db, gid, back, id) {
    const to = versions.last(db, gid, back ? 0 : 1);
    if (id && String(to?.id) !== id) {
        // this very step was just made (a double click): the same answer again. Else the text changed since
        const other = steps.get(id);
        return other && versions.last(db, gid, back ? 1 : 0)?.id === other ? { other } : { why: 'undoLate' };
    }
    if (!to) return { why: 'nothingUndo' };
    return db.transaction(() => {
        const other = versions.keep(db, gid, getRow(db, gid), back ? 1 : 0);
        db.prepare('DELETE FROM rules_versions WHERE id = ?').run(to.id);
        setText(db, gid, to.rules_text, to.title);
        if (steps.size > 500) steps.clear();
        steps.set(String(to.id), other);
        return { other };
    })();
}
const canStep = (db, gid) => ({ undo: versions.last(db, gid, 0)?.id || null, redo: versions.last(db, gid, 1)?.id || null });

const acceptedCount = (db, gid) => { try { return db.prepare('SELECT COUNT(*) AS n FROM rules_acceptance WHERE guild_id = ?').get(gid).n; } catch { return 0; } };
const hasAccepted = (db, gid, uid) => { try { return !!db.prepare('SELECT 1 FROM rules_acceptance WHERE guild_id = ? AND user_id = ?').get(gid, uid); } catch { return false; } };
// someone who leaves is no longer one of the members who accepted; back on the server, they accept again and get the role again
function onMemberLeave(member) {
    const db = member.client?.db;
    if (db) { ensure(db); db.prepare('DELETE FROM rules_acceptance WHERE guild_id = ? AND user_id = ?').run(member.guild.id, member.id); }
}

function rulesChannel(client, guild) {
    const s = client.getServerSettings?.(guild.id) || {};
    const id = s.rulesChannel || s.rules_channel || (guild.id === process.env.GUILD_ID ? process.env.RULES_CHANNEL_ID : null) || guild.rulesChannelId;
    return id ? guild.channels.cache.get(String(id)) || null : null;
}

// ─── the posted rules ───
const idsOf = (row) => String(row.panel_message_id || '').split(',').filter(Boolean);
const panelChannel = (guild, row) => (row.panel_channel_id ? guild.channels.cache.get(String(row.panel_channel_id)) || null : null);
const linkTo = (guild, ch, id) => `https://discord.com/channels/${guild.id}/${ch.id}/${id}`;
const isGone = (e) => e?.code === 10008 || e?.code === 10003;   // unknown message, unknown channel

// Where the rules are now: { kind: posted | none | gone | moved | closed, channel, old, url }
async function panelState(client, guild, row) {
    const channel = rulesChannel(client, guild), old = panelChannel(guild, row), [first] = idsOf(row);
    if (!first) return { kind: 'none', channel };
    if (!old) return { kind: 'gone', channel };
    const url = linkTo(guild, old, first);
    if (channel && channel.id !== old.id && !await isThere(old, [first])) return { kind: 'gone', channel };
    if (channel && channel.id !== old.id) return { kind: 'moved', channel, old, url };
    const canPost = require('../lib/canPost');   // closed: posted, but ARCHON can't see that channel any more
    if (!canPost.diagnose(guild, old, guild.members.me, [canPost.PERMS.view]).ok) return { kind: 'closed', channel: old };
    return await isThere(old, [first]) ? { kind: 'posted', channel: old, url } : { kind: 'gone', channel: old };
}
// Is one of these messages still there? An error that isn't "unknown message" doesn't mean it was deleted
async function isThere(ch, ids) {
    for (const id of ids) if (await ch.messages.fetch(id).then(() => true, (e) => !isGone(e))) return true;
    return false;
}

// Puts the current rules where members read them: the posted message is edited in place. post: also when nothing is posted yet,
// or when the rules channel is another one now (they move there). quiet: nobody asked, so it only edits, it never posts.
// One change at a time per server.
// → { kind: posted | updated | none | missing | blocked | failed, channel, url, d, left: the channel an old message stays in }
const turns = new Map();
function publish(client, guild, { post = false, quiet = false } = {}) {
    const go = () => publishNow(client, guild, post, quiet), mine = (turns.get(guild.id) || Promise.resolve()).then(go, go);
    turns.set(guild.id, mine);
    const done = () => { if (turns.get(guild.id) === mine) turns.delete(guild.id); };
    mine.then(done, done);
    return mine;
}
async function publishNow(client, guild, post, quiet) {
    const db = client.db, row = getRow(db, guild.id), lang = langOf(client, guild.id);
    if (!String(row.rules_text || '').trim()) return { kind: 'none' };
    const target = rulesChannel(client, guild), old = panelChannel(guild, row), ids = idsOf(row);
    const make = (where) => card.posted(guild, row, lang, { where, accepted: acceptedCount(db, guild.id) }).map((p) => ({ ...p, flags: V2, allowedMentions: QUIET }));
    const move = post && !!old && !!target && target.id !== old.id, canPost = require('../lib/canPost');
    const closed = (ch) => { const d = canPost.diagnose(guild, ch, guild.members.me, canPost.NEEDED); return d.ok ? null : { kind: 'blocked', channel: ch, d }; };
    let there = !!old && ids.length > 0;
    if (there && !move) {
        const all = make(old);
        try {
            // the same number of messages: edited in place. Another one: taken down and posted again below, in the right order
            if (all.length === ids.length) {
                for (let i = 0; i < all.length; i++) await old.messages.edit(ids[i], all[i]);
                return { kind: 'updated', channel: old, url: linkTo(guild, old, ids[0]) };
            }
        } catch (e) {
            if (!isGone(e)) { console.error(`[RULES] edit guild=${guild.id}:`, e.message); return closed(old) || { kind: 'failed', channel: old }; }
        }
        if (quiet) return { kind: 'none' };
        if (!post) there = await isThere(old, ids);   // all deleted by hand: the team took them down, a change doesn't bring them back
    }
    if (quiet || (!there && !post)) return { kind: 'none' };
    const ch = move || !old ? target : (post && target) || old;
    if (!ch) return { kind: 'missing' };
    // the channel is set but ARCHON may not be allowed to write there: say exactly what to fix
    const no = closed(ch);
    if (no) return no;
    const sent = [];
    try { for (const p of make(ch)) sent.push((await ch.send(p)).id); } catch (e) {
        console.error(`[RULES] post guild=${guild.id}:`, e.message);
        for (const id of sent) await ch.messages.delete(id).catch(() => {});
        return { kind: 'failed', channel: ch };
    }
    save(db, guild.id, { panel_channel_id: ch.id, panel_message_id: sent.join(',') });
    let left = null;
    if (old) for (const id of ids) await old.messages.delete(id).catch((e) => { if (!isGone(e)) left = old; });
    return { kind: 'posted', channel: ch, url: linkTo(guild, ch, sent[0]), left };
}

// Why it couldn't be posted, in words an admin can act on
function problemOf(T, guild, r, lang) {
    if (r?.kind === 'missing') return null;   // the card then asks for the channel
    if (r?.kind === 'blocked') {
        const d = r.d, key = ['cantPostPrivate', 'cantPostRoleBlock', 'cantPostMissingPerm', 'cantPostGone', 'cantPostWrongType', 'cantPostThreadLocked', 'cantPostTimeout'].includes(d.key) ? d.key : 'cantPost';
        return T(key, { ch: `<#${r.channel.id}>`, role: d.role || '', perms: require('../lib/canPost').localize(d.missing || [], lang).join(', '),
            bot: guild.members.me?.roles?.botRole?.name || guild.members.me?.displayName || 'ARCHON', cmd: '/rules panel' });
    }
    return r?.kind === 'failed' || !r ? T('postFailed') : null;
}
// The card after the rules were saved, posted or put back. line: what was done, when it isn't about posting
// undo / redo: the version that takes this change of the text back (only then: after a post, "Undo" would promise something else)
function doneCard(client, guild, lang, where, r, { line = null, undo = null, redo = null } = {}) {
    const T = words(lang, where), ch = r?.channel ? `<#${r.channel.id}>` : '';
    const text = line || (r?.kind === 'posted' ? T('donePosted', { channel: ch }) : r?.kind === 'updated' ? T('doneUpdated', { channel: ch }) : T('doneSaved'));
    const ok = r?.kind === 'posted' || r?.kind === 'updated', target = rulesChannel(client, guild);
    return card.done(lang, { where, line: text, problem: r?.kind === 'none' ? null : problemOf(T, guild, r, lang), note: r?.left ? T('oldStays', { channel: `<#${r.left.id}>` }) : null,
        url: ok ? r.url : null, undo, redo, pick: !ok && !target, post: !ok && target ? target : null });
}

// the number of members who accepted, on the posted rules: refreshed at most once a minute, not on every click, and never posted again
const pending = new Map();
function refreshSoon(client, guild) {
    if (pending.has(guild.id)) return;
    pending.set(guild.id, setTimeout(() => { pending.delete(guild.id); publish(client, guild, { quiet: true }).catch(() => {}); }, 60 * 1000));
}

// ─── private cards ───
// A card takes the place of the private message its button is on; from anywhere else it is a new private reply.
const inPlace = (ix) => !!ix.message?.flags?.has?.(EPH);
const ack = (ix) => (inPlace(ix) ? ix.deferUpdate() : ix.deferReply({ flags: EPH }));
async function put(ix, one) {
    if (ix.deferred || ix.replied) return ix.editReply({ ...one, flags: V2 });
    return inPlace(ix) ? ix.update({ ...one, flags: V2 }) : ix.reply({ ...one, flags: V2 | EPH });
}
// long rules take more than one message
async function putAll(ix, list) {
    await put(ix, list[0]);
    for (const p of list.slice(1)) await ix.followUp({ ...p, flags: V2 | EPH });
}
const say = (ix, content) => { const p = { content, flags: EPH, allowedMentions: QUIET }; return ix.deferred || ix.replied ? ix.followUp(p) : ix.reply(p); };

async function homeCard(client, guild, lang, where) {
    const row = getRow(client.db, guild.id), state = await panelState(client, guild, row);
    let found = false;
    if (!String(row.rules_text || '').trim()) found = !!(await readChannel(client, guild)).trim();
    return card.home(guild, row, lang, { where, state, accepted: acceptedCount(client.db, guild.id), found });
}
const optionsCard = (client, guild, lang, where) => card.options(guild, getRow(client.db, guild.id), lang, { where, ...canStep(client.db, guild.id) });

// What the rules channel says when nothing is saved here yet. A form must open within 3 seconds: a slow channel is not waited for
async function readChannel(client, guild) {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), 1800); });
    try { return String((await Promise.race([require('../lib/rules-text').get(client, guild), late]))?.text || ''); } catch { return ''; } finally { clearTimeout(timer); }
}
// The rules as they are today → { text, short }. short: the channel says more than a form can hold (4000 characters), the end is missing
async function current(client, guild) {
    const saved = String(getRow(client.db, guild.id).rules_text || '').trim();
    if (saved) return { text: saved, short: false };
    const s = (await readChannel(client, guild)).trim(), short = s.endsWith('\n[…]');   // lib/rules-text marks a text it had to cut
    return { text: short ? s.slice(0, -4).trimEnd() : s, short };
}

// ─── forms ───
const label = (text, hint) => { const l = new LabelBuilder().setLabel(String(text).slice(0, 45)); return hint ? l.setDescription(String(hint).slice(0, 100)) : l; };
const input = (id, style, max, placeholder, value) => {
    const x = new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(false);
    if (placeholder) x.setPlaceholder(String(placeholder).slice(0, 100));
    return value ? x.setValue(String(value).slice(0, max)) : x;   // a pre-filled value can't be empty
};
const radio = (id, options, on) => new RadioGroupBuilder().setCustomId(id).setRequired(true)
    .addOptions(options.map(([value, name]) => new RadioGroupOptionBuilder().setLabel(name.slice(0, 100)).setValue(value).setDefault(value === on)));

function editForm(T, id, { text, short = false }, title) {
    const body = input('text', TextInputStyle.Paragraph, 4000, T('modalPlaceholder'), text).setRequired(true);
    return new ModalBuilder().setCustomId(id).setTitle(T('modalTitle').slice(0, 45)).addComponents(
        ...(title === undefined ? [] : [label(T('modalName')).setTextInputComponent(input('title', TextInputStyle.Short, 100, T('title'), title))]),
        label(T('modalRules'), T(short ? 'modalCut' : 'modalHint')).setTextInputComponent(body));
}
// The four questions, filled with the last answers or with what fits the server
function aiForm(T, b) {
    const kind = new StringSelectMenuBuilder().setCustomId('kind').setRequired(true).addOptions(Object.keys(ai.KINDS).map((k) => ({ label: T(`k_${k}`), value: k, default: k === b.kind })));
    const boxes = new CheckboxGroupBuilder().setCustomId('topics').setRequired(false).setMinValues(0).setMaxValues(Object.keys(ai.TOPICS).length)
        .addOptions(Object.keys(ai.TOPICS).map((k) => new CheckboxGroupOptionBuilder().setLabel(T(`t_${k}`).slice(0, 100)).setValue(k).setDefault(b.topics.includes(k))));
    return new ModalBuilder().setCustomId('rules:aiform').setTitle(T('aiTitle').slice(0, 45)).addComponents(
        label(T('aiKind')).setStringSelectMenuComponent(kind),
        label(T('aiTone')).setRadioGroupComponent(radio('tone', Object.keys(ai.TONES).map((k) => [k, T(`tone_${k}`)]), b.tone)),
        label(T('aiTopics'), T('aiAlways')).setCheckboxGroupComponent(boxes),
        label(T('aiExtra')).setTextInputComponent(input('extra', TextInputStyle.Paragraph, 1000, T('aiExtraPh'), b.extra)));
}
// from: '' for the saved rules, else the id of the draft to change
const askForm = (T, from) => new ModalBuilder().setCustomId(`rules:askgo${from ? `:${from}` : ''}`).setTitle(T('btnImprove').slice(0, 45)).addComponents(
    ...(from ? [] : [label(T('askWhat')).setRadioGroupComponent(radio('how', ['polish', 'shorter', 'friendlier', 'stricter'].map((k) => [k, T(`c_${k}`)]), 'polish'))]),
    label(T('askMore')).setTextInputComponent(input('wish', TextInputStyle.Paragraph, 500, T('askPh')).setRequired(!!from)));

// the answers of a form: text, one choice, or several
const field = (ix, id) => { try { return ix.fields.getField(id); } catch { return null; } };
const textIn = (ix, id) => String(field(ix, id)?.value ?? '').trim();
const listIn = (ix, id) => { const f = field(ix, id); return Array.isArray(f?.values) ? f.values.map(String) : f?.value ? [String(f.value)] : []; };

// ─── ARCHON AI's drafts ───
// Each draft has its own id, carried by its buttons: an older card posts what it shows, never another draft
const drafts = {
    add(db, gid, text, brief) {
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        db.prepare('DELETE FROM rules_drafts WHERE made_at < ?').run(now() - 86400);
        db.prepare('INSERT INTO rules_drafts (id, guild_id, text, brief, made_at) VALUES (?, ?, ?, ?, ?)').run(id, gid, text, brief ? JSON.stringify(brief) : null, now());
        return id;
    },
    get(db, gid, id) { const d = id && db.prepare('SELECT * FROM rules_drafts WHERE id = ? AND guild_id = ?').get(id, gid); return d ? { ...d, brief: d.brief ? JSON.parse(d.brief) : null } : null; },
};
async function draftCards(client, guild, lang, where, id, { base = false, left = null, short = false } = {}) {
    const d = drafts.get(client.db, guild.id, id), { text } = await current(client, guild), mine = F.count(text), lines = (s) => s.split('\n').filter((l) => l.trim()).length;
    // rules that aren't numbered are only counted as missing when there are fewer lines too
    const fewer = mine && (F.hasNumbers(text) || lines(d.text) < lines(text)) ? mine - F.count(d.text) : 0;
    return card.draft(lang, { where, id, text: d.text, channel: rulesChannel(client, guild), fewer, left, base, short, again: !!d.brief });
}

// Runs one AI request: the card says ARCHON is writing, then becomes the draft. work → { text, base, brief, short } or { problem }
// One at a time per server, and only a draft the AI really wrote is counted in the day's allowance.
const writing = new Set();
async function withAi(ix, client, lang, T, before, work) {
    const db = client.db, guild = ix.guild, q = ai.quota(db, guild.id);
    if (writing.has(guild.id)) return say(ix, T('aiBusy'));
    if (!q.left()) return say(ix, T(q.premium ? 'aiQuotaPremium' : 'aiQuotaFree', { n: q.max, premium: ai.PER_DAY.premium }));
    writing.add(guild.id);
    try {
        await put(ix, v2.card(null, [{ text: `${icon('sparkle', ix)} **${T('aiWriting')}**\n-# ${T('aiWait')}` }]));
        const r = await work().catch((e) => { console.error('[RULES] ai:', e.message); return null; });
        if (!r?.text) {
            await put(ix, await before());
            return say(ix, T(r?.problem || 'aiFailed'));
        }
        if (!r.base) q.take();
        const id = drafts.add(db, guild.id, r.text, r.brief);
        return await putAll(ix, await draftCards(client, guild, lang, ix, id, { base: r.base, left: q.left(), short: r.short }));
    } finally { writing.delete(guild.id); }
}

// ─── members ───
async function accept(interaction, client) {
    const db = client.db;
    const guild = interaction.guild;
    const T = words(langOf(client, guild.id, interaction, interaction.user.id));
    const row = getRow(db, guild.id);
    const role = row.accept_role_id ? guild.roles.cache.get(String(row.accept_role_id)) : null;
    await interaction.deferReply({ flags: EPH });   // when many members accept at once, giving the role can take more than 3 s
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    // Accepted before: someone who left and came back, or who accepted before the role was changed, still gets the role
    if (hasAccepted(db, guild.id, interaction.user.id) && (!role || member?.roles.cache.has(role.id))) return interaction.editReply({ content: T('alreadyAccepted') });
    if (role) {
        if (!role.editable) return interaction.editReply({ content: T('roleTooHigh') });
        // A role with real power, picked before the check below existed or changed since, is not handed out by a button.
        // "Mention Everyone" alone is let through: many member roles carry it, and their servers must keep working
        const check = require('../lib/role-rules').checkRole(guild, role, 'grant', null);
        const bad = check && (check.code !== 'dangerous' || check.perms.some((p) => p !== 'Mention Everyone'));
        if (bad) console.warn(`[RULES] accept role not given guild=${guild.id} role=${role.id}: ${check.code} ${(check.perms || []).join(', ')}`);
        const ok = member && !bad ? await member.roles.add(role, 'Accepted the server rules').then(() => true).catch(() => false) : false;
        if (!ok) return interaction.editReply({ content: T('acceptFailed') });
    }
    db.prepare('INSERT OR IGNORE INTO rules_acceptance (guild_id, user_id, accepted_at) VALUES (?, ?, ?)').run(guild.id, interaction.user.id, now());
    refreshSoon(client, guild);
    return interaction.editReply({ content: `${icon('ok', interaction)} ${T('acceptDone')}`, allowedMentions: QUIET });
}

// The reader's own language: the one picked with /mylang, else the one of their Discord app. langOf() puts the server's
// language first, so a French member of an English server was given English
const asked = new Map();   // `${guild}:${user}` → when they last pressed the button
async function readInMyLanguage(ix, client, T) {
    const db = client.db, guild = ix.guild, row = getRow(db, guild.id), key = `${guild.id}:${ix.user.id}`;
    if (!row.rules_text) return say(ix, T('notConfigured'));
    if (Date.now() - (asked.get(key) || 0) < 15000) return say(ix, T('trWait'));
    if (asked.size > 500) for (const [k, at] of asked) if (Date.now() - at > 15000) asked.delete(k);
    asked.set(key, Date.now());
    await ix.deferReply({ flags: EPH });
    let mine = null;
    try { mine = require('../lib/member-lang').get(ix.user.id, guild.id); } catch { /* none picked */ }
    const to = mine || ix.locale || 'en', ui = ['en', 'fr', 'zh', 'ar', 'bm'].find((l) => l === String(to).split('-')[0]) || 'en';
    const r = await ai.translate(db, guild.id, row.rules_text, to).catch((e) => { console.error('[RULES] translate:', e.message); return null; });
    if (!r) return ix.editReply({ content: T('trFailed') });
    if (r.same) return ix.editReply({ content: t('rules.sameLanguage', ui) });
    return putAll(ix, card.posted(guild, row, ui, { where: ix, text: r.text, translatedTo: ai.nameOf(to, ui) }));
}

// ─── buttons, menus, forms ───
const POWERS = [[P.ManageMessages, 'Manage Messages'], [P.ManageThreads, 'Manage Threads'], [P.ManageNicknames, 'Manage Nicknames'],
    [P.MuteMembers, 'Mute Members'], [P.DeafenMembers, 'Deafen Members'], [P.MoveMembers, 'Move Members']];
async function handleComponent(interaction, client) {
    const db = client.db, guild = interaction.guild, ix = interaction;
    if (!guild) return;
    ensure(db);
    const lang = langOf(client, guild.id, ix, ix.user.id), T = words(lang, ix);
    if (ix.customId.startsWith('rules_accept_')) return accept(ix, client);
    const [, id, ref] = ix.customId.split(':');
    if (id === 'accept') return accept(ix, client);
    if (id === 'tr') return readInMyLanguage(ix, client, T);

    const no = require('../lib/access').deny(ix.member, 'settings', lang);
    if (no) return say(ix, no);
    const home = () => homeCard(client, guild, lang, ix);
    const row = getRow(db, guild.id);

    // ── the text ──
    if (id === 'edit') return ix.showModal(editForm(T, 'rules:save', await current(client, guild), row.title || ''));
    if (id === 'save') {
        const text = textIn(ix, 'text');
        await ack(ix);
        if (!text) return put(ix, await home());
        const undo = saveText(db, guild.id, text, textIn(ix, 'title') || null);
        return put(ix, doneCard(client, guild, lang, ix, await publish(client, guild).catch(() => null), { undo }));
    }
    if (id === 'undo' || id === 'redo') {
        const back = id === 'undo';
        await ack(ix);
        const { other, why } = step(db, guild.id, back, ref);
        if (why) { await put(ix, await home()); return say(ix, T(why)); }
        return put(ix, doneCard(client, guild, lang, ix, await publish(client, guild).catch(() => null), { line: T(back ? 'doneUndo' : 'doneRedo'), [back ? 'redo' : 'undo']: other }));
    }
    if (id === 'postnow' || id === 'channel') {
        await ack(ix);
        if (id === 'channel' && ix.values?.[0]) client.updateServerSetting?.(guild.id, 'rules', ix.values[0]);
        return put(ix, doneCard(client, guild, lang, ix, await publish(client, guild, { post: true }).catch(() => null)));
    }

    // ── ARCHON AI ──
    // what members read is written in the server's language, whatever the admin's own is
    const write = async (brief, previous = '') => {
        const { text, short } = await current(client, guild);
        return { ...await ai.create(client, guild, langOf(client, guild.id), brief, { row, current: text, previous }), brief, short };
    };
    if (id === 'ai') return ix.showModal(aiForm(T, ai.guess(client, guild, row)));
    if (id === 'aiform' || id === 'aigen') {
        // aigen: the form from before the four questions, three texts
        const kind = listIn(ix, 'kind')[0], tone = listIn(ix, 'tone')[0], known = !!ai.KINDS[kind];
        const brief = { kind: known ? kind : 'other', tone: ai.TONES[tone] ? tone : 'neutral', topics: listIn(ix, 'topics').filter((k) => ai.TOPICS[k]), extra: [known ? '' : kind, textIn(ix, 'extra')].filter(Boolean).join('. ').slice(0, 1200) };
        save(db, guild.id, { ai_brief: JSON.stringify(brief) });
        return withAi(ix, client, lang, T, home, () => write(brief));
    }
    if (id === 'polish') return row.rules_text ? ix.showModal(askForm(T, '')) : ix.showModal(aiForm(T, ai.guess(client, guild, row)));
    if (id === 'askgo' || id === 'polishgo') {
        const d = ref ? drafts.get(db, guild.id, ref) : null;
        if (ref && !d) return expired(ix, T, home);
        const text = d ? d.text : String(row.rules_text || '').trim();
        if (!text) { await ack(ix); return put(ix, await home()); }
        return withAi(ix, client, lang, T, d ? async () => (await draftCards(client, guild, lang, ix, ref)).at(-1) : home,
            async () => ({ ...await ai.improve(guild, text, listIn(ix, 'how')[0] || (d ? '' : 'polish'), textIn(ix, 'wish') || textIn(ix, 'ask')), brief: d?.brief }));
    }
    if (['change', 'ask', 'restart', 'aisave', 'aiedit', 'aikeep'].includes(id)) {
        const d = drafts.get(db, guild.id, ref);
        if (!d) return expired(ix, T, home);
        if (id === 'aiedit') return ix.showModal(editForm(T, `rules:aikeep:${ref}`, d));
        if (id === 'ask') return ix.showModal(askForm(T, ref));
        if (id === 'restart') return ix.showModal(aiForm(T, d.brief || ai.guess(client, guild, row)));
        if (id === 'aikeep') {   // the draft, changed by hand: still a draft
            const text = textIn(ix, 'text');
            await ack(ix);
            return putAll(ix, await draftCards(client, guild, lang, ix, text ? drafts.add(db, guild.id, text, d.brief) : ref));
        }
        if (id === 'aisave') {
            await ack(ix);
            // pressed twice, the second one changes nothing: it still offers to undo the first
            const undo = saveText(db, guild.id, d.text, row.title) || (steps.get(`draft ${ref}`) === versions.last(db, guild.id, 0)?.id ? steps.get(`draft ${ref}`) : null);
            steps.set(`draft ${ref}`, undo);
            return put(ix, doneCard(client, guild, lang, ix, await publish(client, guild, { post: true }).catch(() => null), { undo }));
        }
        const how = ix.values?.[0], back = async () => (await draftCards(client, guild, lang, ix, ref)).at(-1);
        if (how === 'another' && d.brief) return withAi(ix, client, lang, T, back, () => write(d.brief, d.text));
        return withAi(ix, client, lang, T, back, async () => ({ ...await ai.improve(guild, d.text, how), brief: d.brief }));
    }

    // ── the look and the role ──
    if (id === 'role' || id === 'norole') {
        const roleId = id === 'role' ? ix.values?.[0] || null : null;
        const role = roleId ? guild.roles.cache.get(roleId) : null;
        // the same limits as /roles: Manage Roles is needed, and a role with real power is never given by a button.
        // Without them, Manage Server alone was enough to pick an administrator role and accept the rules to get it
        const RR = require('../lib/role-rules');
        // everyone gets this one by pressing a button: the powers of a moderator are refused too, even the small ones
        const power = role ? POWERS.filter(([p]) => role.permissions.has(p)).map(([, name]) => name) : [];
        const deny = role && require('../lib/access').deny(ix.member, 'roles', lang), bad = role && (RR.checkRole(guild, role, 'grant', ix.member) || (power.length ? { code: 'dangerous', perms: power } : null));
        const why = deny || (bad && `<@&${role.id}> · ${t('roles.status_unsafe_line', lang, { reason: RR.reasonText(bad, lang) })}`);
        if (why) { await put(ix, optionsCard(client, guild, lang, ix)); return say(ix, why); }
        save(db, guild.id, { accept_role_id: role ? role.id : null });
        publish(client, guild).catch(() => {});
        return put(ix, optionsCard(client, guild, lang, ix));
    }
    if (id === 'color') {
        save(db, guild.id, { color: card.COLORS[ix.values?.[0]] || null });
        publish(client, guild).catch(() => {});
        return put(ix, optionsCard(client, guild, lang, ix));
    }
    if (id === 'options') return put(ix, optionsCard(client, guild, lang, ix));
    if (id === 'who') {
        const list = db.prepare('SELECT user_id, accepted_at FROM rules_acceptance WHERE guild_id = ? ORDER BY accepted_at DESC LIMIT 20').all(guild.id);
        return put(ix, card.who(lang, { where: ix, list, accepted: acceptedCount(db, guild.id) }));
    }
    if (id === 'view') {
        const all = card.posted(guild, row, lang, { where: ix, accepted: acceptedCount(db, guild.id), viewer: hasAccepted(db, guild.id, ix.user.id) });
        await ix.reply({ ...all[0], flags: V2 | EPH });
        for (const p of all.slice(1)) await ix.followUp({ ...p, flags: V2 | EPH });
        return;
    }
    // home, open, and the buttons of older cards
    await ack(ix);
    return put(ix, await home());
}
async function expired(ix, T, home) { await ack(ix); await put(ix, await home()); return say(ix, T('aiExpired')); }

// ─── command ───
module.exports = {
    name: 'rules',
    aliases: ['regles', 'règles', 'qawanin'],
    description: '📜 The server rules: show, post, edit',
    category: 'CONFIG',
    usage: '/rules show | panel | edit | settings',
    data: new SlashCommandBuilder().setName('rules').setDescription('📜 The server rules')
        .addSubcommand((s) => s.setName('show').setDescription('Show the rules (only you see them)'))
        .addSubcommand((s) => s.setName('panel').setDescription('Post or update the rules in the rules channel (admin)'))
        .addSubcommand((s) => s.setName('edit').setDescription('Write or change the rules (admin)'))
        .addSubcommand((s) => s.setName('settings').setDescription('Write the rules with AI, post them, choose their look (admin)')),

    execute: async (interaction, client) => {
        const db = client.db, guild = interaction.guild, ix = interaction;
        ensure(db);
        const lang = langOf(client, guild.id, ix, ix.user.id), T = words(lang, ix), sub = ix.options.getSubcommand();
        if (sub === 'show') return putAll(ix, card.posted(guild, getRow(db, guild.id), lang, { where: ix, accepted: acceptedCount(db, guild.id), viewer: hasAccepted(db, guild.id, ix.user.id) }));

        const no = require('../lib/access').deny(ix.member, 'settings', lang);
        if (no) return say(ix, no);
        const row = getRow(db, guild.id);
        if (sub === 'edit') return ix.showModal(editForm(T, 'rules:save', await current(client, guild), row.title || ''));
        await ix.deferReply({ flags: EPH });
        // nothing written yet: the card that helps to write them
        if (sub === 'panel' && row.rules_text) return put(ix, doneCard(client, guild, lang, ix, await publish(client, guild, { post: true }).catch(() => null)));
        return put(ix, await homeCard(client, guild, lang, ix));
    },

    // .rules shows the rules in the channel; .rules panel posts or updates them; .rules settings (or edit) opens the private card
    run: async (client, message, args) => {
        const guild = message.guild;
        if (!guild) return;
        const db = client.db, lang = langOf(client, guild.id, null, message.author.id), T = words(lang), sub = (args[0] || '').toLowerCase();
        ensure(db);
        const reply = (p) => message.reply({ allowedMentions: QUIET, ...p }).catch((e) => console.error('[RULES] .rules:', e.message));
        if (['settings', 'edit', 'panel'].includes(sub)) {
            const no = require('../lib/access').deny(message.member, 'settings', lang);
            if (no) return reply({ content: no });
            if (sub === 'panel' && getRow(db, guild.id).rules_text) {
                const r = await publish(client, guild, { post: true }).catch(() => null), ch = r?.channel ? `<#${r.channel.id}>` : '';
                const text = r?.kind === 'posted' ? T('donePosted', { channel: ch }) : r?.kind === 'updated' ? T('doneUpdated', { channel: ch }) : null;
                if (text) return reply({ content: `${icon('ok', message)} ${text}${r.left ? `\n${icon('warn', message)} ${T('oldStays', { channel: `<#${r.left.id}>` })}` : ''}` });
                if (r?.kind !== 'missing') return reply({ content: problemOf(T, guild, r, lang) });   // no channel yet: the card asks for it
            }
            const open = new ButtonBuilder().setCustomId('rules:open').setStyle(ButtonStyle.Secondary).setLabel(T('btnOpen')).setEmoji(icon('ch_rules', message));
            return reply({ content: T('privateCard'), components: [new ActionRowBuilder().addComponents(open)] });
        }
        for (const p of card.posted(guild, getRow(db, guild.id), lang, { where: message, accepted: acceptedCount(db, guild.id) })) await message.channel.send({ ...p, allowedMentions: QUIET }).catch(() => {});
    },

    handleComponent,
    onMemberLeave,
};
