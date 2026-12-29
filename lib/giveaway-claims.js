'use strict';
// CLAIMING A GIVEAWAY PRIZE (custom prizes only: credits are paid right away)
//   Each winner has a row in giveaway_claims, written in the same step as the draw, BEFORE anything is sent. What is
//   still to do is read from that table every 15 seconds, never from memory, so a restart at any moment loses nothing:
//     message_id empty            → the winner isn't announced yet
//     waiting + deadline passed   → no answer in 48 hours: somebody else is drawn
//     claimed + host_told = 0     → the host doesn't know yet
//   state: waiting · claimed · late (no answer in time) · replaced (the host asked for a new draw)
//   deadline empty on an announced row: no limit any more, because nobody else is left to draw
const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const i18n = require('./i18n');
const { pickLang } = require('./pick-lang');

const LIMIT = 48 * 3600e3;          // to press the button
const GRACE = 6 * 3600e3;           // more time for a deadline that passed while ARCHON was off: the button didn't work
const RETRY = 10 * 60e3;            // between two tries when the channel refuses the message

let hooks = { showEnded: async () => {}, select: () => [] };   // given by plugins/giveaway.js (setup)
const setup = (h) => { hooks = h; };

function ensure(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS giveaway_claims (
        giveaway_id TEXT NOT NULL, user_id TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', replaces TEXT,
        message_id TEXT, deadline INTEGER, host_told INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (giveaway_id, user_id))`);
}

// One thing at a time per giveaway: a press, a new draw and the 15-second check never cross each other
const busy = new Set();
async function alone(id, job) {
    if (busy.has(id)) return null;
    busy.add(id);
    try { return await job(); } finally { busy.delete(id); }
}

const words = (client, gw) => { const lang = pickLang(client, gw.guild_id, null); return (k, v) => i18n.t('giveaway.' + k, lang, v); };
const guildOf = (client, gw) => { const g = client.guilds.cache.get(gw.guild_id); return g && g.available !== false ? g : null; };   // null: Discord is down or ARCHON was removed, wait
const at = (users) => users.map((u) => `<@${u}>`).join(' ');
const when = (ms) => `<t:${Math.floor(ms / 1000)}:f>`;
const giveaway = (db, id) => db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id);
const rowsOf = (db, id) => db.prepare('SELECT * FROM giveaway_claims WHERE giveaway_id = ?').all(id);
const current = (db, id) => rowsOf(db, id).filter((r) => r.state === 'waiting' || r.state === 'claimed').map((r) => r.user_id);

// Winners still in the server: someone who left can't press the button. When Discord doesn't answer, they are kept.
async function pick(guild, pool, count) {
    const out = [];
    let left = [...pool];
    while (out.length < count && left.length) {
        const [u] = hooks.select(left, 1);
        left = left.filter((x) => x !== u);
        const gone = await guild.members.fetch(u).then(() => false, (e) => e?.code === 10007 || e?.code === 10013);
        if (!gone) out.push(u);
    }
    return out;
}

// Called inside the transaction of the draw
function add(db, id, users, replaces = null) {
    for (const u of users) {
        db.prepare('INSERT OR IGNORE INTO giveaway_winners (giveaway_id, user_id) VALUES (?, ?)').run(id, u);
        db.prepare('INSERT OR IGNORE INTO giveaway_claims (giveaway_id, user_id, replaces) VALUES (?, ?, ?)').run(id, u, replaces);
    }
}

// ── The message under the giveaway: who won, who claimed, who was too late ──
function card(gw, rows, all, t) {
    const by = (s) => rows.filter((r) => r.state === s);
    const waiting = by('waiting'), claimed = by('claimed');
    const c = new ContainerBuilder().setAccentColor(waiting.length || claimed.length ? 0x3BA55D : 0x95a5a6);
    const say = (s) => c.addTextDisplayComponents(new TextDisplayBuilder().setContent(s));
    if (waiting.length) {
        const before = (s) => waiting.map((r) => all.find((x) => x.user_id === r.replaces && x.state === s)?.user_id).filter(Boolean);
        const late = before('late'), replaced = before('replaced');
        if (late.length) say(t('gxNoAnswer', { users: at(late) }));
        if (replaced.length) say(t('gxInstead', { users: at(replaced) }));
        const end = waiting.find((r) => r.deadline)?.deadline;
        say(`🎊 ${t('gxCongrats', { users: at(waiting.map((r) => r.user_id)), prize: gw.prize })}\n-# ${end ? t('gxClaimBefore', { when: when(end) }) : t('gxClaimAny')}`);
    }
    for (const r of claimed) say(`${t('gxClaimed', { user: `<@${r.user_id}>`, prize: gw.prize })}\n-# ${t('gxHostSends', { host: `<@${gw.host_id}>` })}`);
    for (const r of by('late')) say(`-# ${t('gxLate', { user: `<@${r.user_id}>` })}`);
    for (const r of by('replaced')) say(`-# ${t('gxReplaced', { user: `<@${r.user_id}>` })}`);
    if (waiting.length) c.addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gw_claim_${gw.id}`).setLabel(t('gxClaimBtn')).setStyle(ButtonStyle.Success)));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
async function refresh(client, db, gw, messageId) {
    const channel = guildOf(client, gw)?.channels.cache.get(gw.channel_id);
    const all = rowsOf(db, gw.id), rows = all.filter((r) => r.message_id === messageId);
    if (!channel || !rows.length) return;
    await channel.messages.edit(messageId, card(gw, rows, all, words(client, gw))).catch((e) => console.error('[GIVEAWAY] claim message not updated:', e.message));
}

const dm = async (client, uid, text, link = null, label = null) => {
    const c = new ContainerBuilder().setAccentColor(0xE6A817).addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    if (link) c.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(link)));
    const user = await client.users.fetch(uid);
    return user.send({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
};

// ── Winners not announced yet: the giveaway's card, the message with the button, then a private message ──
const later = new Map();   // giveaway → not before
async function announce(client, db, id) {
    const gw = giveaway(db, id), guild = gw && guildOf(client, gw);
    if (!guild || (later.get(id) || 0) > Date.now()) return;
    const fresh = () => rowsOf(db, id).filter((r) => !r.message_id && r.state === 'waiting');
    if (!fresh().length) return;
    const t = words(client, gw);
    await hooks.showEnded(client, db, gw, current(db, id)).catch((e) => console.error('[GIVEAWAY] card:', e.message));

    const channel = guild.channels.cache.get(gw.channel_id);
    if (!channel) {
        // the channel was deleted: no button possible. The host is told who won, and the admins that the channel is gone
        const users = fresh().map((r) => r.user_id);
        db.prepare("UPDATE giveaway_claims SET message_id = 'none' WHERE giveaway_id = ? AND message_id IS NULL").run(id);
        require('./postProblems').failed(guild, 'giveaway', gw.channel_id, { ok: false, reason: 'gone', missing: [] });
        await dm(client, gw.host_id, `### ${t('gxHostNoChannel', { prize: gw.prize })}\n-# ${guild.name} · ${at(users)}`).catch(() => {});
        return;
    }
    const rows = fresh(), deadline = Date.now() + LIMIT, users = rows.map((r) => r.user_id);
    const payload = card(gw, rows.map((r) => ({ ...r, deadline })), rowsOf(db, id), t);
    const msg = await require('./safeSend').safeSend('giveaway', channel, { ...payload, allowedMentions: { users } });
    if (!msg) { later.set(id, Date.now() + RETRY); return; }   // the 48 hours only start once the message is there
    later.delete(id);
    for (const u of users) db.prepare('UPDATE giveaway_claims SET message_id = ?, deadline = ? WHERE giveaway_id = ? AND user_id = ?').run(msg.id, deadline, id, u);
    const link = `https://discord.com/channels/${guild.id}/${channel.id}/${msg.id}`;
    for (const u of users) {
        await dm(client, u, `### ${t('gxDmTitle')}\n${t('gxDmClaim', { prize: gw.prize, server: guild.name, when: when(deadline) })}`, link, t('gxDmOpen')).catch(() => {});   // closed private messages: the channel says it all
    }
}

// ── The button ──
async function press(interaction, client, db) {
    const id = interaction.customId.slice('gw_claim_'.length);
    const gw = giveaway(db, id);
    const t = (k, v) => i18n.t('giveaway.' + k, pickLang(client, interaction.guildId, interaction), v);
    const no = (k, v) => interaction.reply({ content: t(k, v), flags: 64, allowedMentions: { parse: [] } });
    const row = gw && db.prepare('SELECT * FROM giveaway_claims WHERE giveaway_id = ? AND user_id = ?').get(id, interaction.user.id);
    if (!row) return no('gxNotWinner');
    if (row.state === 'claimed') return no('gxAlreadyClaimed', { host: `<@${gw.host_id}>` });
    // the database decides: only one of "claimed" and "too late" can win, even in the same second
    if (row.state !== 'waiting' || !db.prepare("UPDATE giveaway_claims SET state = 'claimed' WHERE giveaway_id = ? AND user_id = ? AND state = 'waiting'").run(id, interaction.user.id).changes) return no('gxTooLate');
    const all = rowsOf(db, id);   // no message id yet: pressed in the very second the message appeared
    await interaction.update(card(gw, all.filter((r) => r.message_id === interaction.message.id || !r.message_id), all, words(client, gw))).catch((e) => console.error('[GIVEAWAY] claim:', e.message));
    await tellHost(client, db, gw, interaction.user.id);
}

const telling = new Set();
async function tellHost(client, db, gw, uid) {
    const key = `${gw.id}:${uid}`, guild = guildOf(client, gw);
    if (!guild || telling.has(key) || (later.get(key) || 0) > Date.now()) return;
    telling.add(key);
    try {
        const t = words(client, gw);
        const user = await client.users.fetch(uid).catch(() => null);
        const told = await dm(client, gw.host_id, `### ${t('gxHostClaimed', { user: user?.globalName || user?.username || uid, prize: gw.prize })}\n-# ${guild.name} · ${t('gxHostSendTo', { user: `<@${uid}>` })}`).catch(() => null)
            // the host's private messages are closed: said in the channel, with a notification
            || await require('./safeSend').safeSend('giveaway', guild.channels.cache.get(gw.channel_id), { content: `<@${gw.host_id}> ${t('gxClaimed', { user: `<@${uid}>`, prize: gw.prize })}`, allowedMentions: { users: [gw.host_id] } }, { guild });
        if (told) db.prepare('UPDATE giveaway_claims SET host_told = 1 WHERE giveaway_id = ? AND user_id = ?').run(gw.id, uid);
        else later.set(key, Date.now() + RETRY);
    } finally { telling.delete(key); }
}

// ── A new draw in place of `rows` (winners who haven't claimed). state: 'late' (48 hours) or 'replaced' (/giveaway reroll) ──
async function redraw(client, db, gw, rows, state) {
    const guild = guildOf(client, gw);
    if (!guild) return null;
    const drawn = new Set(db.prepare('SELECT user_id FROM giveaway_winners WHERE giveaway_id = ?').all(gw.id).map((r) => r.user_id));
    const pool = db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(gw.id).map((r) => r.user_id).filter((u) => !drawn.has(u));
    const next = await pick(guild, pool, rows.length);
    let done = 0;
    const kept = [];
    db.transaction(() => {
        for (const r of rows) {
            const u = next[done];
            if (!u) { kept.push(r); continue; }
            // claimed while the draw was running: the prize is theirs, nobody takes their place
            if (!db.prepare("UPDATE giveaway_claims SET state = ? WHERE giveaway_id = ? AND user_id = ? AND state = 'waiting'").run(state, gw.id, r.user_id).changes) continue;
            add(db, gw.id, [u], r.user_id);
            done++;
        }
        if (state === 'late') for (const r of kept) db.prepare("UPDATE giveaway_claims SET deadline = NULL WHERE giveaway_id = ? AND user_id = ? AND state = 'waiting'").run(gw.id, r.user_id);
    })();
    for (const m of new Set(rows.map((r) => r.message_id).filter((x) => x && x !== 'none'))) await refresh(client, db, gw, m);
    if (done) await announce(client, db, gw.id);
    if (state === 'late' && kept.length) {
        const t = words(client, gw);
        await dm(client, gw.host_id, `### ${t('gxHostNobody', { prize: gw.prize })}\n-# ${guild.name} · ${at(kept.map((r) => r.user_id))}`).catch(() => {});
    }
    return done;
}

// /giveaway reroll → 'claimed' (nothing left to draw again), 'nobody' (no one else can win), 'done', or null (try later)
const reroll = (client, db, gw) => alone(gw.id, async () => {
    const all = rowsOf(db, gw.id), waiting = all.filter((r) => r.state === 'waiting');
    if (all.length && !waiting.length) return 'claimed';
    if (all.length) { const n = await redraw(client, db, gw, waiting, 'replaced'); return n === null ? null : n ? 'done' : 'nobody'; }
    // a giveaway drawn before prizes were claimed with a button
    const guild = guildOf(client, gw);
    if (!guild) return null;
    const drawn = new Set(db.prepare('SELECT user_id FROM giveaway_winners WHERE giveaway_id = ?').all(gw.id).map((r) => r.user_id));
    const users = await pick(guild, db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(gw.id).map((r) => r.user_id).filter((u) => !drawn.has(u)), gw.winners);
    if (!users.length) return 'nobody';
    db.transaction(() => add(db, gw.id, users))();
    await announce(client, db, gw.id);
    return 'done';
});

// ── Every 15 seconds: whatever the table says is still to do ──
let woke = false, sweeping = false;
async function sweep(client, db) {
    if (sweeping || !client.isReady?.()) return;
    sweeping = true;
    try {
        if (!woke) {
            woke = true;
            for (const r of db.prepare("SELECT * FROM giveaway_claims WHERE state = 'waiting' AND deadline <= ?").all(Date.now() - 5 * 60e3)) {
                db.prepare('UPDATE giveaway_claims SET deadline = ? WHERE giveaway_id = ? AND user_id = ?').run(Date.now() + GRACE, r.giveaway_id, r.user_id);
                await refresh(client, db, giveaway(db, r.giveaway_id), r.message_id);
            }
        }
        for (const { id } of db.prepare("SELECT DISTINCT giveaway_id AS id FROM giveaway_claims WHERE state = 'waiting' AND message_id IS NULL").all()) await alone(id, () => announce(client, db, id));
        for (const r of db.prepare("SELECT * FROM giveaway_claims WHERE state = 'claimed' AND host_told = 0").all()) await tellHost(client, db, giveaway(db, r.giveaway_id), r.user_id);
        for (const { id } of db.prepare("SELECT DISTINCT giveaway_id AS id FROM giveaway_claims WHERE state = 'waiting' AND deadline <= ?").all(Date.now())) {
            await alone(id, () => redraw(client, db, giveaway(db, id), rowsOf(db, id).filter((r) => r.state === 'waiting' && r.deadline && r.deadline <= Date.now()), 'late'));
        }
    } catch (e) { console.error('[GIVEAWAY] claims:', e.message); }
    finally { sweeping = false; }
}

module.exports = { setup, ensure, pick, add, announce, press, reroll, sweep, current, alone };
