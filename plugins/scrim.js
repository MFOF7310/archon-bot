const { EmbedBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const { progressBar } = require('../lib/games/ui');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const EMOJIS = require('../config/emojis');
const { resolveEmoji } = require('../lib/emoji-resolver');
const { pickLang } = require('../lib/pick-lang');
const i18n = require('../lib/i18n');

const T = (key, lang, vars) => i18n.t('scrim.' + key, lang, vars) || key;

// ================= HELPERS =================
// UTC is the fallback, not a choice. A server that never set a timezone schedules in UTC without knowing
// it: in Bamako that is the right hour, three time zones away it is not, and nobody finds out until the
// first match is missed. tzInfo keeps the difference so the person creating a scrim can be told.
function tzInfo(db, guildId) {
    try {
        const row = db.prepare('SELECT timezone FROM server_settings WHERE guild_id = ?').get(guildId);
        const tz = row?.timezone || 'UTC';
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return { tz, explicit: !!row?.timezone };
    } catch { return { tz: 'UTC', explicit: false }; }
}
const getTimezone = (db, guildId) => tzInfo(db, guildId).tz;

function toUnix(dateStr, timeStr, tz) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
    const t = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
    if (!m || !t) return null;
    const [, y, mo, d] = m.map(Number);
    const [, hh, mm] = t.map(Number);
    if (hh > 23 || mm > 59) return null;
    let guess = Date.UTC(y, mo - 1, d, hh, mm, 0);
    for (let i = 0; i < 2; i++) {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        }).formatToParts(new Date(guess)).reduce((a, p) => (a[p.type] = p.value, a), {});
        const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
                               +parts.hour % 24, +parts.minute, +parts.second);
        guess -= (asUTC - guess);
    }
    return Math.floor(guess / 1000);
}

// The columns a scrim needs beyond a title and a time. Added here rather than in a schema file because the
// two tables are created by this plugin; an ALTER that has already run throws and is ignored.
let readyDb = null;
function ensureColumns(db) {
    if (readyDb === db) return;
    // Who said they were coming and did not. ARCHON cannot see the game, so this is only ever what a
    // captain reported — never something inferred, and never shown on the public card.
    try { db.prepare('CREATE TABLE IF NOT EXISTS scrim_noshows (scrim_id INTEGER NOT NULL, user_id TEXT NOT NULL, noted_at INTEGER DEFAULT (strftime(\'%s\',\'now\')), PRIMARY KEY (scrim_id, user_id))').run(); } catch { /* already there */ }
    const add = (table, col, type) => { try { db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run(); } catch { /* already there */ } };
    add('scrims', 'slots', 'INTEGER');        // how many players the team needs; 5 for CODM multiplayer
    add('scrims', 'mode', 'TEXT');            // Hardpoint, Search and Destroy… it used to be buried in the note
    add('scrims', 'opponent', 'TEXT');
    add('scrims', 'captain_id', 'TEXT');      // whoever opened it, unless it is handed over
    add('scrim_signups', 'remind', 'INTEGER');// asked for a DM before the start, rather than a ping for everyone
    add('scrims', 'war_id', 'INTEGER');       // the clan_wars row this scrim produced, once it has been played
    add('scrims', 'repeat_days', 'INTEGER');  // 7 or 14; the next one is made when this one is played
    add('scrims', 'repeat_misses', 'INTEGER');// occurrences in a row that nobody signed up for
    readyDb = db;
}

// Signups come back in the order they arrived, which is also the order of the slots: first in, first on the
// team. Anyone past the last slot is on the bench and moves up on their own when someone drops out.
function getSignups(db, scrimId) {
    ensureColumns(db);
    const rows = db.prepare('SELECT user_id, status, remind FROM scrim_signups WHERE scrim_id = ? ORDER BY signed_at ASC').all(scrimId);
    return {
        yes:   rows.filter(r => r.status === 'yes').map(r => r.user_id),
        maybe: rows.filter(r => r.status === 'maybe').map(r => r.user_id),
        no:    rows.filter(r => r.status === 'no').map(r => r.user_id),
        // Everyone who pressed Remind, including a player who said they cannot make it: they asked for the
        // DM in so many words, and "I can't, but tell me anyway in case I free up" is a real thing to want.
        // Filtering them out meant the button promised a message it would never send.
        remind: rows.filter(r => r.remind === 1).map(r => r.user_id),
    };
}

// ================= V2 CARD BUILDER =================
function buildScrimCard(scrim, signups, guild, client, disabled = false, lang = 'en') {
    // Defaults rather than a bare destructure: a caller that builds this object by hand is easy to forget
    // when a list is added, and the card is the one place a missing key becomes a crash in front of a user.
    const { yes = [], maybe = [], no = [] } = signups || {};
    const isClosed = scrim.status === 'cancelled' || disabled;
    const slots = Math.max(1, Math.min(20, scrim.slots || 5));
    const taken = Math.min(yes.length, slots);
    const bench = yes.slice(slots);
    const accent = isClosed ? 0x95a5a6 : (taken >= slots ? 0x2ecc71 : 0xf1c40f);
    const c = new ContainerBuilder().setAccentColor(accent);

    const gamerEm = resolveEmoji('gamer', guild) || '🎮';
    const vs = scrim.opponent ? ` ${T('vs', lang)} ${scrim.opponent}` : '';
    let head = `## ${gamerEm} ${scrim.title || 'Scrim'}${vs}${scrim.status === 'cancelled' ? ' — **CANCELLED**' : ''}`;
    if (scrim.mode) head += `\n-# ${scrim.mode}`;
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    const clockEm = resolveEmoji('clock', guild) || '⏰';
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `${clockEm} <t:${scrim.scheduled_at}:F>\n*<t:${scrim.scheduled_at}:R>*`));
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    // How many are in, out of how many are needed: the one line the organiser actually reads. The old card
    // gave an open list of names and no idea whether the team was short.
    const left = slots - taken;
    const filled = progressBar(taken, slots, Math.min(slots, 8));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**${T('team_slots', lang, { n: taken, max: slots })}** · ${left > 0 ? T('slots_free', lang, { n: left }) : T('slots_full', lang)}\n${filled}`));

    const captain = scrim.captain_id || null;
    const roster = [];
    for (let i = 0; i < slots; i++) {
        const id = yes[i];
        roster.push(id
            ? `-# \`${i + 1}\` <@${id}>${id === captain ? ` · ${T('captain', lang)}` : ''}`
            : `-# \`${i + 1}\` *${T('slot_free', lang)}*`);
    }
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(roster.join('\n').slice(0, 1800)));
    if (bench.length) {
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `-# ${T('bench', lang)} · ${bench.map(id => `<@${id}>`).join(' ')}`.slice(0, 900)));
    }

    // Maybe gets names, because the organiser may still chase them. Away is a count: nobody reads that list,
    // and it used to take as much room as the team itself.
    const tail = [];
    if (maybe.length) tail.push(`-# ${T('maybe', lang)} · ${maybe.map(id => `<@${id}>`).join(' ')}`.slice(0, 700));
    if (no.length) tail.push(`-# ${T('absent', lang, { n: no.length })}`);
    if (tail.length) {
        c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(tail.join('\n')));
    }

    // Said on the card, because a member who sees the same scrim every week should know it is meant to be
    // every week, and the captain should see that the chain is still running.
    if (scrim.repeat_days && scrim.status === 'open') {
        const every = scrim.repeat_days === 14 ? T('repeat_biweekly', lang) : T('repeat_weekly', lang);
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${T('repeat_on', lang, { every: every.toLowerCase() })}`));
    }

    if (scrim.note) {
        const noteEm = resolveEmoji('note', guild) || '📝';
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`> ${noteEm} ${scrim.note}`.slice(0, 900)));
    }

    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `-# Scrim #${scrim.id}${captain ? ` · ${T('opened_by', lang, { user: `<@${captain}>` })}` : ''}`));

    // Played and recorded: the card stops asking who is coming and says how it went, with the running record
    // against that team underneath. The scrim stays where it was posted, so the result is in the thread of
    // the match rather than in a separate history nobody opens.
    const war = scrim.war_id && client?.db
        ? (() => { try { return client.db.prepare('SELECT * FROM clan_wars WHERE id = ?').get(scrim.war_id); } catch { return null; } })()
        : null;
    if (war) {
        const label = war.result === 'win' ? T('won', lang) : war.result === 'loss' ? T('lost', lang) : T('drew', lang);
        c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        let txt = `**${T('result_done', lang)} · ${label}${war.score ? ` ${war.score}` : ''}**`;
        const h = client?.db ? headToHead(client.db, scrim.guild_id, war.opponent) : null;
        if (h) txt += `\n-# ${T('head_to_head', lang, { team: war.opponent, w: h.w, l: h.l, d: h.d, n: h.n })}`;
        if (war.note) txt += `\n> ${war.note}`.slice(0, 500);
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(txt));
    }

    if (client && war) return { components: [c], flags: MessageFlags.IsComponentsV2 };

    // Played but no result yet: the signup buttons are spent, so the card offers the one thing left to do.
    if (client && scrim.status === 'done') {
        c.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`scrim_result_${scrim.id}`).setLabel(T('btn_result', lang)).setStyle(ButtonStyle.Primary),
        ));
        return { components: [c], flags: MessageFlags.IsComponentsV2 };
    }

    if (client) {
        const checkEm = resolveEmoji('small_check', guild) || em('ic_ok', '✅');
        const crossEm = resolveEmoji('small_cross', guild) || em('ic_off', '❌');
        const off = disabled || scrim.status !== 'open';
        c.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`scrim_yes_${scrim.id}`).setLabel(T('btn_joining', lang))
                .setStyle(ButtonStyle.Success).setEmoji(checkEm).setDisabled(off),
            new ButtonBuilder().setCustomId(`scrim_maybe_${scrim.id}`).setLabel(T('btn_maybe', lang))
                .setStyle(ButtonStyle.Secondary).setDisabled(off),
            new ButtonBuilder().setCustomId(`scrim_no_${scrim.id}`).setLabel(T('btn_cant_make_it', lang))
                .setStyle(ButtonStyle.Secondary).setEmoji(crossEm).setDisabled(off),
            new ButtonBuilder().setCustomId(`scrim_remind_${scrim.id}`).setLabel(T('btn_remind', lang))
                .setStyle(ButtonStyle.Secondary).setDisabled(off),
        ));
    }

    return { components: [c], flags: MessageFlags.IsComponentsV2 };
}

// Discord modals take text inputs and nothing else, so there is no win/loss/draw picker to offer. One field
// is enough: the two numbers say which it was. Yours first, which the label states in so many words.
function readScore(raw) {
    const m = /^\s*(\d{1,3})\s*[-–:/ ]\s*(\d{1,3})\s*$/.exec(String(raw || ''));
    if (!m) return null;
    const us = Number(m[1]), them = Number(m[2]);
    return { score: `${us}-${them}`, result: us > them ? 'win' : us < them ? 'loss' : 'draw' };
}

// The record against one team, read straight from clan_wars. /war already owns that table, so a result
// saved here shows up in /war stats and /war history with nothing extra wired.
function headToHead(db, guildId, opponent) {
    if (!opponent) return null;
    try {
        const rows = db.prepare('SELECT result FROM clan_wars WHERE guild_id = ? AND lower(opponent) = lower(?)').all(guildId, opponent);
        if (!rows.length) return null;
        return {
            n: rows.length,
            w: rows.filter(r => r.result === 'win').length,
            l: rows.filter(r => r.result === 'loss').length,
            d: rows.filter(r => r.result === 'draw').length,
        };
    } catch { return null; }
}

// Out of the scrims they said yes to — not out of every scrim the server played, which would make a
// member who joined last month look unreliable for matches they were never part of.
function noShowRecord(db, guildId, userId, limit = 10) {
    try {
        const rows = db.prepare(`SELECT s.id FROM scrims s JOIN scrim_signups g ON g.scrim_id = s.id
            WHERE s.guild_id = ? AND g.user_id = ? AND g.status = 'yes' AND s.scheduled_at < strftime('%s','now')
            ORDER BY s.scheduled_at DESC LIMIT ?`).all(guildId, userId, limit);
        if (!rows.length) return null;
        const ids = rows.map(r => r.id);
        const miss = db.prepare(`SELECT COUNT(*) AS n FROM scrim_noshows WHERE user_id = ? AND scrim_id IN (${ids.map(() => '?').join(',')})`).get(userId, ...ids)?.n ?? 0;
        return { t: ids.length, n: miss };
    } catch { return null; }
}

// A repeat makes the next occurrence only once the current one is played, rather than filling the channel
// with eight cards nobody has answered yet. The chain carries the settings, never the signups: each night
// gets its own answers.
//
// Three occurrences in a row with nobody signed up and it stops. An abandoned server would otherwise get a
// card every week for ever, and a bot that cannot tell it is being ignored is a bot people remove.
const REPEAT_GIVE_UP = 3;
async function rollRepeat(client, scrim) {
    const db = client.db;
    if (!scrim?.repeat_days) return;
    const { yes, maybe } = getSignups(db, scrim.id);
    const empty = yes.length === 0 && maybe.length === 0;
    const misses = empty ? (scrim.repeat_misses || 0) + 1 : 0;
    if (misses >= REPEAT_GIVE_UP) {
        db.prepare('UPDATE scrims SET repeat_days = NULL WHERE id = ?').run(scrim.id);
        const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
        const lang = pickLang(client, scrim.guild_id, null);
        await ch?.send({ content: T('repeat_stopped', lang), allowedMentions: { parse: [] } }).catch(() => {});
        console.log(`[SCRIM] repeat stopped for guild ${scrim.guild_id}: ${REPEAT_GIVE_UP} empty occurrences`);
        return;
    }
    const next = scrim.scheduled_at + scrim.repeat_days * 86400;
    const info = db.prepare(`INSERT INTO scrims (guild_id, channel_id, created_by, title, note, scheduled_at, slots, mode, opponent, captain_id, repeat_days, repeat_misses, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'open')`).run(
        scrim.guild_id, scrim.channel_id, scrim.created_by, scrim.title, scrim.note, next,
        scrim.slots, scrim.mode, scrim.opponent, scrim.captain_id, scrim.repeat_days, misses);
    db.prepare('UPDATE scrims SET repeat_days = NULL WHERE id = ?').run(scrim.id);   // the chain moves on
    const fresh = db.prepare('SELECT * FROM scrims WHERE id = ?').get(info.lastInsertRowid);
    const guild = await client.guilds.fetch(scrim.guild_id).catch(() => null);
    const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
    if (!ch || !guild) return;
    const card = buildScrimCard(fresh, { yes: [], maybe: [], no: [], remind: [] }, guild, client, false, pickLang(client, scrim.guild_id, null));
    const msg = await ch.send(card).catch(() => null);
    if (msg) db.prepare('UPDATE scrims SET message_id = ? WHERE id = ?').run(msg.id, fresh.id);
}

// ================= REFRESH =================
async function refreshScrimMessage(client, scrim) {
    if (!scrim.message_id) return;
    try {
        const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
        if (!ch) return;
        const msg = await ch.messages.fetch(scrim.message_id).catch(() => null);
        if (!msg) return;
        const lang = pickLang(client, ch.guildId, null);
        const signups = getSignups(client.db, scrim.id);
        await msg.edit(buildScrimCard(scrim, signups, ch.guild, client, scrim.status !== 'open', lang)).catch(() => {});
    } catch (_) {}
}

// ================= REMINDER LOOP =================
function startScrimReminders(client) {
    setInterval(async () => {
        const db = client.db;
        if (!db) return;
        const now = Math.floor(Date.now() / 1000);
        let due;
        try {
            due = db.prepare(
                `SELECT * FROM scrims WHERE status = 'open' AND reminded = 0 AND scheduled_at > ? AND scheduled_at <= ?`
            ).all(now, now + 900);
        } catch { return; }

        for (const scrim of due) {
            try {
                const { yes, remind } = getSignups(db, scrim.id);
                // Only the players who pressed Remind are written to, and in private. The channel card stays,
                // without a ping: a scrim of five used to @ five people in a public channel every single time.
                // Whoever the DM cannot reach is mentioned in the channel instead. They asked to be told, so
                // being quietly skipped is the one outcome that is not acceptable; and only they are pinged,
                // not the whole signup list as the old loop did.
                const unreachable = [];
                for (const uid of remind) {
                    const u = await client.users.fetch(uid).catch(() => null);
                    const sent = u && await u.send(T('starting_desc', pickLang(client, scrim.guild_id, uid), { title: scrim.title || 'Scrim', time: scrim.scheduled_at, count: yes.length })).then(() => true).catch(() => false);
                    if (!sent) unreachable.push(uid);
                }
                const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
                if (ch && yes.length) {
                    const lang = pickLang(client, ch.guildId, null);
                    const alarmEm = resolveEmoji('alarm', ch.guild) || '⏰';
                    const rc = new ContainerBuilder().setAccentColor(0xf39c12);
                    rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${alarmEm} ${T('starting_soon', lang)}`));
                    rc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(T('starting_desc', lang, { title: scrim.title || 'Scrim', time: scrim.scheduled_at, count: yes.length })));
                    rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Scrim #${scrim.id} • ARCHON CG-223`));
                    if (unreachable.length) {
                        rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(
                            `-# ${T('remind_fallback', lang)} ${unreachable.map(id => `<@${id}>`).join(' ')}`.slice(0, 900)));
                    }
                    await ch.send({ components: [rc], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: unreachable } }).catch(() => {});
                }
                db.prepare('UPDATE scrims SET reminded = 1 WHERE id = ?').run(scrim.id);
            } catch (_) {}
        }

        try {
            const ended = db.prepare(`SELECT * FROM scrims WHERE status = 'open' AND scheduled_at < ?`).all(now - 3600);
            for (const scrim of ended) {
                db.prepare("UPDATE scrims SET status = 'done' WHERE id = ?").run(scrim.id);
                await refreshScrimMessage(client, { ...scrim, status: 'done' });
                await rollRepeat(client, scrim).catch((e) => console.error('[SCRIM] repeat:', e.message));
            }
        } catch (_) {}
    }, 60000);
}

// ================= BUTTON HANDLER =================
async function handleScrimButton(interaction, client) {
    const db = client.db;
    // The result button opens a form, so it leaves before the signup logic below.
    const r = /^scrim_result_(\d+)$/.exec(interaction.customId);
    if (r) return openResultModal(interaction, client, Number(r[1]));

    const m = /^scrim_(yes|maybe|no|remind)_(\d+)$/.exec(interaction.customId);
    if (!m) return;
    const [, choice, idStr] = m;
    const scrimId = Number(idStr);
    const lang = pickLang(client, interaction.guildId, interaction.user.id);

    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: 'This scrim no longer exists.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (scrim.status !== 'open') return interaction.reply({ content: 'This scrim is closed.', flags: MessageFlags.Ephemeral }).catch(() => {});

    const uid = interaction.user.id;
    ensureColumns(db);
    const existing = db.prepare('SELECT status, remind FROM scrim_signups WHERE scrim_id = ? AND user_id = ?').get(scrimId, uid);
    let note;

    // Remind is a switch of its own, not an answer: it says nothing about coming, only that this player wants
    // a DM before the start. It replaces the old loop, which pinged every signed-up member in the channel.
    if (choice === 'remind') {
        const on = existing?.remind === 1 ? 0 : 1;
        // status is NOT NULL, so a player who only wants the reminder is stored under 'remind' — a status
        // that belongs to none of the three lists. It used to default to 'maybe', which put their name on
        // the card in front of the whole server when all they had asked for was to be told when it starts.
        if (!on && existing?.status === 'remind') {
            db.prepare('DELETE FROM scrim_signups WHERE scrim_id = ? AND user_id = ?').run(scrimId, uid);
        } else {
            db.prepare(
                `INSERT INTO scrim_signups (scrim_id, user_id, status, signed_at, remind) VALUES (?, ?, ?, strftime('%s','now'), ?)
                 ON CONFLICT(scrim_id, user_id) DO UPDATE SET remind = excluded.remind`
            ).run(scrimId, uid, existing?.status || 'remind', on);
        }
        await interaction.deferUpdate().catch(() => {});
        await refreshScrimMessage(client, scrim);
        // The confirmation itself goes by DM when the reminder is switched on. It costs nothing extra and it
        // proves the channel works now, while there is still time to open it — finding out 15 minutes before
        // kick-off is finding out too late. A player whose DMs are shut keeps the reminder and is told they
        // will be mentioned in the channel instead, so nobody is dropped without knowing.
        let blocked = false;
        if (on) {
            blocked = !(await interaction.user.send(T('remind_on', lang)).then(() => true).catch(() => false));
        }
        return interaction.followUp({ content: T(on ? (blocked ? 'remind_blocked' : 'remind_on') : 'remind_off', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    if (existing?.status === choice) {
        // Taking an answer back is not giving up the reminder: they are two separate things, and deleting
        // the whole row silently cancelled a DM the player had asked for, with nothing saying so.
        if (existing.remind === 1) {
            db.prepare("UPDATE scrim_signups SET status = 'remind' WHERE scrim_id = ? AND user_id = ?").run(scrimId, uid);
            note = `${T('response_removed', lang)} ${T('remind_kept', lang)}`;
        } else {
            db.prepare('DELETE FROM scrim_signups WHERE scrim_id = ? AND user_id = ?').run(scrimId, uid);
            note = T('response_removed', lang);
        }
    } else {
        db.prepare(
            `INSERT INTO scrim_signups (scrim_id, user_id, status, signed_at) VALUES (?, ?, ?, strftime('%s','now'))
             ON CONFLICT(scrim_id, user_id) DO UPDATE SET status = excluded.status, signed_at = excluded.signed_at`
        ).run(scrimId, uid, choice);
        if (choice === 'yes') {
            // Joining when the slots are taken is allowed, and said plainly, rather than refused: a bench
            // player moves up on their own as soon as someone drops out, with nothing to redo.
            const ahead = db.prepare("SELECT COUNT(*) AS n FROM scrim_signups WHERE scrim_id = ? AND status = 'yes' AND signed_at < (SELECT signed_at FROM scrim_signups WHERE scrim_id = ? AND user_id = ?)").get(scrimId, scrimId, uid)?.n ?? 0;
            note = ahead >= Math.max(1, scrim.slots || 5) ? T('scrim_full', lang) : T('you_are_in', lang);
        } else {
            note = choice === 'maybe' ? T('you_are_maybe', lang) : T('marked_unavailable', lang);
        }
    }

    await interaction.deferUpdate().catch(() => {});
    await refreshScrimMessage(client, scrim);
    await interaction.followUp({ content: note, flags: MessageFlags.Ephemeral }).catch(() => {});
}

async function openResultModal(interaction, client, scrimId) {
    const db = client.db;
    const lang = pickLang(client, interaction.guildId, interaction.user.id);
    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: T('no_scrim', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    if (scrim.war_id) return interaction.reply({ content: T('result_exists', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    const isAdmin = require('../lib/access').can(interaction.member, 'settings').ok;
    if (!isAdmin && scrim.captain_id !== interaction.user.id && scrim.created_by !== interaction.user.id) {
        return interaction.reply({ content: T('result_who', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const modal = new ModalBuilder().setCustomId(`scrim_resmodal_${scrimId}`).setTitle(T('result_modal', lang).slice(0, 45));
    modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('score')
            .setLabel(T('result_score', lang).slice(0, 45)).setStyle(TextInputStyle.Short).setPlaceholder('3-1').setRequired(true).setMaxLength(9)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('note')
            .setLabel(T('result_note', lang).slice(0, 45)).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(300)),
    );
    return interaction.showModal(modal).catch(() => {});
}

// The result lands in clan_wars, the table /war already owns, rather than in a history of its own: one
// record of who the team played, whether it came from /war record or from a scrim card.
async function handleResultModal(interaction, client) {
    const mm = /^scrim_resmodal_(\d+)$/.exec(interaction.customId);
    if (!mm) return;
    const db = client.db;
    const lang = pickLang(client, interaction.guildId, interaction.user.id);
    const scrimId = Number(mm[1]);
    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: T('no_scrim', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    if (scrim.war_id) return interaction.reply({ content: T('result_exists', lang), flags: MessageFlags.Ephemeral }).catch(() => {});

    const parsed = readScore(interaction.fields.getTextInputValue('score'));
    if (!parsed) return interaction.reply({ content: T('result_bad', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    const note = (() => { try { return interaction.fields.getTextInputValue('note').trim() || null; } catch { return null; } })();

    ensureColumns(db);
    // played_at is the scrim's own time, not now: a result entered the next morning belongs to the night
    // it was played, which is what /war history sorts on.
    const info = db.prepare('INSERT INTO clan_wars (guild_id, opponent, result, score, mode, note, recorded_by, played_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(scrim.guild_id, scrim.opponent || (scrim.title || 'Scrim'), parsed.result, parsed.score, scrim.mode || null, note, interaction.user.id, scrim.scheduled_at);
    db.prepare('UPDATE scrims SET war_id = ?, status = ? WHERE id = ?').run(info.lastInsertRowid, 'done', scrimId);
    // Asked here, in private, right after the result: the one moment the captain still remembers who was
    // missing. A separate command would be a thing to remember, and nobody remembers it.
    const { yes } = getSignups(db, scrimId);
    const rows = [];
    for (const uid of yes.slice(0, 25)) {
        const m = await interaction.guild?.members.fetch(uid).catch(() => null);
        rows.push({ label: (m?.displayName || m?.user?.username || uid).slice(0, 80), value: uid });
    }
    if (!rows.length) {
        await interaction.reply({ content: T('result_saved', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    } else {
        const menu = new StringSelectMenuBuilder().setCustomId(`scrim_noshow_${scrimId}`)
            .setPlaceholder(T('noshow_placeholder', lang).slice(0, 150)).setMinValues(0).setMaxValues(rows.length).addOptions(rows);
        await interaction.reply({
            content: `${T('result_saved', lang)}\n\n${T('noshow_ask', lang)}`,
            components: [new ActionRowBuilder().addComponents(menu)],
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});
    }
    await refreshScrimMessage(client, db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId));
}

// The record stays between the captain and ARCHON. A player marked absent on a card the whole server
// reads is a punishment nobody asked for, and it is the captain's call to make, not a bot's.
async function handleNoShowSelect(interaction, client) {
    const mm = /^scrim_noshow_(\d+)$/.exec(interaction.customId);
    if (!mm) return;
    const db = client.db;
    const lang = pickLang(client, interaction.guildId, interaction.user.id);
    const scrimId = Number(mm[1]);
    ensureColumns(db);
    const picked = interaction.values || [];
    db.prepare('DELETE FROM scrim_noshows WHERE scrim_id = ?').run(scrimId);
    const ins = db.prepare('INSERT OR IGNORE INTO scrim_noshows (scrim_id, user_id) VALUES (?, ?)');
    for (const uid of picked) ins.run(scrimId, uid);
    if (!picked.length) return interaction.update({ content: T('noshow_none', lang), components: [] }).catch(() => {});

    const lines = picked.map((uid) => {
        const r = noShowRecord(db, interaction.guildId, uid);
        return `-# ${T('noshow_line', lang, { user: `<@${uid}>`, n: r?.n ?? 1, t: r?.t ?? 1 })}`;
    });
    return interaction.update({
        content: `${T('noshow_saved', lang)}\n${lines.join('\n')}`.slice(0, 1900),
        components: [],
        allowedMentions: { parse: [] },
    }).catch(() => {});
}

// ================= COMMAND =================
module.exports = {
    name: 'scrim',
    aliases: ['scrims'],
    description: 'Schedule scrims and track who is coming.',
    category: 'GAMING',
    usage: '/scrim create | /scrim list | /scrim cancel',
    cooldown: 3000,

    data: new SlashCommandBuilder().setName('scrim').setDescription('🎯 Scrim scheduler').
        addSubcommand(s => s.setName('create').setDescription('Schedule a scrim (admin)').
            addStringOption(o => o.setName('date').setDescription('YYYY-MM-DD').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('time').setDescription('HH:MM in the server timezone (24h)').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('title').setDescription('Name of the scrim')).
            addStringOption(o => o.setName('opponent').setDescription('Team you are facing')).
            addIntegerOption(o => o.setName('slots').setDescription('Players per team (5 for CODM multiplayer)').setMinValue(1).setMaxValue(20)).
            addStringOption(o => o.setName('mode').setDescription('Hardpoint, Search and Destroy, Domination...')).
            addStringOption(o => o.setName('repeat').setDescription('Make the next one automatically once this is played')
                .addChoices({ name: 'Every week', value: '7' }, { name: 'Every two weeks', value: '14' }, { name: 'Does not repeat', value: '0' })).
            addStringOption(o => o.setName('note').setDescription('Lobby code, house rules...'))).
        addSubcommand(s => s.setName('edit').setDescription('Change a scrim without losing the signups').
            addIntegerOption(o => o.setName('id').setDescription('Which scrim').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('date').setDescription('YYYY-MM-DD').setAutocomplete(true)).
            addStringOption(o => o.setName('time').setDescription('HH:MM in the server timezone (24h)').setAutocomplete(true)).
            addStringOption(o => o.setName('title').setDescription('Name of the scrim')).
            addStringOption(o => o.setName('opponent').setDescription('Team you are facing')).
            addIntegerOption(o => o.setName('slots').setDescription('Players per team').setMinValue(1).setMaxValue(20)).
            addStringOption(o => o.setName('mode').setDescription('Hardpoint, Search and Destroy, Domination...')).
            addStringOption(o => o.setName('repeat').setDescription('Make the next one automatically once this is played')
                .addChoices({ name: 'Every week', value: '7' }, { name: 'Every two weeks', value: '14' }, { name: 'Does not repeat', value: '0' })).
            addStringOption(o => o.setName('note').setDescription('Lobby code, house rules...'))).
        addSubcommand(s => s.setName('list').setDescription('Show upcoming scrims')).
        addSubcommand(s => s.setName('cancel').setDescription('Cancel a scrim').
            addIntegerOption(o => o.setName('id').setDescription('Which scrim').setRequired(true).setAutocomplete(true))),

    autocomplete: async (interaction, client) => {
        const focused = interaction.options.getFocused(true);
        const typed = (focused.value || '').trim();
        const db = client?.db || interaction.client?.db;
        const tz = interaction.guildId ? getTimezone(db, interaction.guildId) : 'UTC';

        if (focused.name === 'date') {
            const out = [];
            for (let i = 0; i < 7; i++) {
                const d = new Date(Date.now() + i * 86400000);
                const iso = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
                const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d);
                out.push({ name: `${iso} (${label})`, value: iso });
            }
            const filtered = typed ? out.filter(o => o.value.includes(typed)) : out;
            return interaction.respond(filtered.slice(0, 25)).catch(() => {});
        }

        if (focused.name === 'time') {
            const slots = [];
            for (let h = 0; h < 24; h++) {
                for (const m of ['00', '30']) slots.push(`${String(h).padStart(2, '0')}:${m}`);
            }
            let picks;
            if (!typed) {
                const nowLocal = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
                const idx = slots.findIndex(s => s > nowLocal);
                const start = idx === -1 ? 0 : idx;
                picks = slots.slice(start, start + 12);
                if (picks.length < 12) picks = picks.concat(slots.slice(0, 12 - picks.length));
            } else {
                const digits = typed.replace(/[^0-9]/g, '');
                picks = slots.filter(s => s.replace(':', '').startsWith(digits) || s.startsWith(typed));
            }
            return interaction.respond(picks.slice(0, 25).map(s => ({ name: s, value: s }))).catch(() => {});
        }

        // The scrim number used to be typed from memory, after running /scrim list to find it. The picker
        // shows the open ones with their time, which is how a person actually recognises the right match.
        if (focused.name === 'id') {
            try {
                const now = Math.floor(Date.now() / 1000);
                const rows = db.prepare("SELECT id, title, scheduled_at, opponent FROM scrims WHERE guild_id = ? AND status = 'open' AND scheduled_at > ? ORDER BY scheduled_at ASC LIMIT 25").all(interaction.guildId, now);
                const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
                const out = rows.map(r => ({
                    name: `#${r.id} · ${(r.title || 'Scrim')}${r.opponent ? ` vs ${r.opponent}` : ''} · ${fmt.format(new Date(r.scheduled_at * 1000))}`.slice(0, 100),
                    value: r.id,
                }));
                const filtered = typed ? out.filter(o => o.name.toLowerCase().includes(typed.toLowerCase())) : out;
                return interaction.respond(filtered.slice(0, 25)).catch(() => {});
            } catch { return interaction.respond([]).catch(() => {}); }
        }

        return interaction.respond([]).catch(() => {});
    },

    execute: async (interaction, client) => {
        if (!interaction.guild) return interaction.reply({ content: 'Server only.', flags: MessageFlags.Ephemeral });
        const db = client.db;
        const gid = interaction.guild.id;
        const sub = interaction.options.getSubcommand();
        const lang = pickLang(client, gid, interaction.user.id);
        const isAdmin = require('../lib/access').can(interaction.member, 'settings').ok;   // Manage Server
        // Manage Events is Discord's own permission for scheduling things, and it grants nothing else. A
        // server can hand it to its captains without making them administrators, which is what "only admins
        // can schedule scrims" forced until now — on a server built for scrims, that meant the owner opened
        // every single match.
        const canSchedule = isAdmin || interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageEvents) === true;

        // CREATE
        if (sub === 'create') {
            if (!canSchedule) return interaction.reply({ content: T('create_denied', lang), flags: MessageFlags.Ephemeral });
            const tz = getTimezone(db, gid);
            const at = toUnix(interaction.options.getString('date'), interaction.options.getString('time'), tz);
            if (!at) return interaction.reply({ content: 'Could not read that date/time. Use `YYYY-MM-DD` and `HH:MM`.', flags: MessageFlags.Ephemeral });
            if (at <= Math.floor(Date.now() / 1000)) return interaction.reply({ content: 'That time is in the past.', flags: MessageFlags.Ephemeral });

            await interaction.deferReply();
            ensureColumns(db);
            // The captain is whoever opened the scrim. Not a Discord role: it changes from one scrim to the
            // next, and a role would have to be created, handed out and taken back every time.
            const info = db.prepare(`INSERT INTO scrims (guild_id, channel_id, created_by, title, note, scheduled_at, slots, mode, opponent, captain_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                gid, interaction.channelId, interaction.user.id,
                interaction.options.getString('title') || 'Scrim',
                interaction.options.getString('note') || null,
                at,
                interaction.options.getInteger('slots') || 5,
                interaction.options.getString('mode') || null,
                interaction.options.getString('opponent') || null,
                interaction.user.id
            );
            const rep = Number(interaction.options.getString('repeat') || 0);
            if (rep > 0) db.prepare('UPDATE scrims SET repeat_days = ?, repeat_misses = 0 WHERE id = ?').run(rep, info.lastInsertRowid);
            const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(info.lastInsertRowid);
            const card = buildScrimCard(scrim, { yes: [], maybe: [], no: [], remind: [] }, interaction.guild, client, false, lang);
            const msg = await interaction.editReply(card);
            db.prepare('UPDATE scrims SET message_id = ? WHERE id = ?').run(msg.id, scrim.id);
            if (!tzInfo(db, gid).explicit) {
                await interaction.followUp({ content: T('tz_unset', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return;
        }

        // EDIT — the lobby code changes at the last minute, the hour slips by half an hour. Cancelling and
        // recreating was the only way, and it threw away every signup, which is the part nobody gets back.
        if (sub === 'edit') {
            ensureColumns(db);
            const id = interaction.options.getInteger('id');
            const scrim = db.prepare('SELECT * FROM scrims WHERE id = ? AND guild_id = ?').get(id, gid);
            if (!scrim) return interaction.reply({ content: T('no_scrim', lang), flags: MessageFlags.Ephemeral });
            // The captain owns their own scrim; an admin can step in. Neither needs the other's permission.
            if (!isAdmin && scrim.captain_id !== interaction.user.id && scrim.created_by !== interaction.user.id) {
                return interaction.reply({ content: T('not_yours', lang), flags: MessageFlags.Ephemeral });
            }

            const o = interaction.options;
            const sets = [], vals = [];
            const put = (col, v) => { if (v !== null && v !== undefined) { sets.push(`${col} = ?`); vals.push(v); } };
            put('title', o.getString('title'));
            put('opponent', o.getString('opponent'));
            put('mode', o.getString('mode'));
            put('note', o.getString('note'));
            put('slots', o.getInteger('slots'));
            const rep = o.getString('repeat');
            if (rep !== null && rep !== undefined) { sets.push('repeat_days = ?', 'repeat_misses = ?'); vals.push(Number(rep) > 0 ? Number(rep) : null, 0); }

            // A date on its own keeps the hour already set, and an hour on its own keeps the day: changing
            // one should not force the person to retype the other.
            const d = o.getString('date'), t = o.getString('time');
            if (d || t) {
                const { tz } = tzInfo(db, gid);
                const cur = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(scrim.scheduled_at * 1000));
                const curT = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(scrim.scheduled_at * 1000));
                const at = toUnix(d || cur, t || curT, tz);
                if (!at) return interaction.reply({ content: 'Could not read that date/time. Use `YYYY-MM-DD` and `HH:MM`.', flags: MessageFlags.Ephemeral });
                if (at <= Math.floor(Date.now() / 1000)) return interaction.reply({ content: 'That time is in the past.', flags: MessageFlags.Ephemeral });
                put('scheduled_at', at);
                put('reminded', 0);          // a moved scrim deserves its reminder again
            }

            if (!sets.length) return interaction.reply({ content: T('edit_nothing', lang), flags: MessageFlags.Ephemeral });
            vals.push(id);
            db.prepare(`UPDATE scrims SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
            await interaction.reply({ content: T('edit_done', lang), flags: MessageFlags.Ephemeral });
            await refreshScrimMessage(client, db.prepare('SELECT * FROM scrims WHERE id = ?').get(id));
            return;
        }

        // LIST
        if (sub === 'list') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            ensureColumns(db);
            const now = Math.floor(Date.now() / 1000);
            const rows = db.prepare(`SELECT * FROM scrims WHERE guild_id = ? AND status = 'open' AND scheduled_at > ? ORDER BY scheduled_at ASC LIMIT 10`).all(gid, now);
            // The last few results belong here too: "what is coming up" and "how did the last ones go" are
            // the same question asked a week apart, and the second had nowhere to be seen.
            const past = db.prepare(`SELECT s.*, w.result, w.score FROM scrims s LEFT JOIN clan_wars w ON w.id = s.war_id
                WHERE s.guild_id = ? AND s.war_id IS NOT NULL ORDER BY s.scheduled_at DESC LIMIT 3`).all(gid);
            if (!rows.length && !past.length) return interaction.editReply({ content: T('list_none', lang) });
            try {
                const lines = rows.map(s => {
                    const { yes } = getSignups(db, s.id);
                    const slots = Math.max(1, s.slots || 5);
                    const taken = Math.min(yes.length, slots);
                    const short = slots - taken;
                    // A bare "3 joining" never said whether the team was ready. This is the whole reason
                    // someone runs /scrim list: who still needs players.
                    const state = short > 0 ? T('list_short', lang, { n: short }) : T('list_full', lang);
                    const head = `**#${s.id}** · ${s.title || 'Scrim'}${s.opponent ? ` ${T('vs', lang)} ${s.opponent}` : ''}`;
                    const jump = s.message_id ? ` · [↗](https://discord.com/channels/${gid}/${s.channel_id}/${s.message_id})` : '';
                    return `${head}${jump}\n-# <t:${s.scheduled_at}:F> · <t:${s.scheduled_at}:R>\n-# ${taken}/${slots} · ${state}${s.mode ? ` · ${s.mode}` : ''}`;
                });
                const gamerEm = resolveEmoji('gamer', interaction.guild) || '🎮';
                const lc = new ContainerBuilder().setAccentColor(0x3498db);
                lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${gamerEm} ${T('upcoming_scrims', lang)}`));
                if (lines.length) {
                    lc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n\n').slice(0, 3500)));
                }
                if (past.length) {
                    lc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    const done = past.map(s => {
                        const label = s.result === 'win' ? T('won', lang) : s.result === 'loss' ? T('lost', lang) : T('drew', lang);
                        return `-# ${label}${s.score ? ` ${s.score}` : ''} ${s.opponent ? `${T('vs', lang)} ${s.opponent}` : `· ${s.title || 'Scrim'}`} · <t:${s.scheduled_at}:R>`;
                    });
                    lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${T('list_recent', lang)}**\n${done.join('\n')}`));
                }
                return await interaction.editReply({ components: [lc], flags: MessageFlags.IsComponentsV2 });
            } catch (err) {
                console.error('[SCRIM LIST ERROR]', err);
                return interaction.editReply({ content: em('ic_warn', em('ic_warn', '⚠️')) + ' Failed to load scrims. Please try again later.' });
            }
        }

        // CANCEL
        if (sub === 'cancel') {
            if (!isAdmin) return interaction.reply({ content: 'Only admins can cancel scrims.', flags: MessageFlags.Ephemeral });
            const id = interaction.options.getInteger('id');
            const scrim = db.prepare('SELECT * FROM scrims WHERE id = ? AND guild_id = ?').get(id, gid);
            if (!scrim) return interaction.reply({ content: `No scrim #${id} on this server.`, flags: MessageFlags.Ephemeral });
            // Cancelling stops the chain too: nobody cancels a match expecting it back next week.
            db.prepare("UPDATE scrims SET status = 'cancelled', repeat_days = NULL WHERE id = ?").run(id);
            await refreshScrimMessage(client, { ...scrim, status: 'cancelled' });

            const { yes } = getSignups(db, id);
            if (yes.length) {
                const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
                if (ch) {
                    const warnEm = resolveEmoji('warning', ch.guild) || em('ic_warn', '⚠️');
                    const xc = new ContainerBuilder().setAccentColor(0xe74c3c);
                    xc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${warnEm} ${T('scrim_cancelled', lang)}`));
                    xc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    xc.addTextDisplayComponents(new TextDisplayBuilder().setContent(T('cancelled_desc', lang, { title: scrim.title || 'Scrim', time: scrim.scheduled_at })));
                    await ch.send({ content: yes.map(u => `<@${u}>`).join(' '), components: [xc], flags: MessageFlags.IsComponentsV2 }).catch(() => {});
                }
            }
            return interaction.reply({ content: `Scrim #${id} cancelled.`, flags: MessageFlags.Ephemeral });
        }
    },

    handleScrimButton,
    handleResultModal,
    handleNoShowSelect,
    startScrimReminders,
};
