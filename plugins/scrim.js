const { EmbedBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const { progressBar } = require('../lib/games/ui');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const EMOJIS = require('../config/emojis');
const { resolveEmoji } = require('../lib/emoji-resolver');
const { pickLang } = require('../lib/pick-lang');
const i18n = require('../lib/i18n');
const when = require('../lib/when');

const T = (key, lang, vars) => i18n.t('scrim.' + key, lang, vars) || key;

// ================= HELPERS =================
// L'icône d'ARCHON si elle existe encore, sinon l'emoji standard : un emoji supprimé ferait refuser toute la carte
const ico = (key, fallback) => { try { return require('../lib/emoji-check').pick(em(key, null)) || fallback; } catch { return fallback; } };
const slotsOf = (scrim) => Math.max(1, Math.min(20, scrim.slots || 5));
const teamOf = (db, scrim) => getSignups(db, scrim.id).yes.slice(0, slotsOf(scrim));
// Le résultat peut avoir été effacé par /war delete : le scrim redevient alors « sans résultat »
const hasResult = (db, scrim) => !!(scrim.war_id && db.prepare('SELECT 1 FROM clan_wars WHERE id = ?').get(scrim.war_id));
const mayManage = (interaction, scrim) => require('../lib/access').can(interaction.member, 'settings').ok
    || scrim.captain_id === interaction.user.id || scrim.created_by === interaction.user.id;

// Un remplaçant qui entre dans l'équipe est prévenu en MP, ou mentionné dans le salon si ses MP sont fermés
async function tellPromoted(client, scrim, before) {
    if (scrim.status !== 'open') return;
    const link = scrim.message_id ? `\nhttps://discord.com/channels/${scrim.guild_id}/${scrim.channel_id}/${scrim.message_id}` : '';
    const vars = { title: scrim.title || 'Scrim', time: scrim.scheduled_at };
    for (const uid of teamOf(client.db, scrim).filter((id) => !before.includes(id))) {
        const user = await client.users.fetch(uid).catch(() => null);
        const sent = user && await user.send(T('promoted', pickLang(client, scrim.guild_id, null, uid), vars) + link).then(() => true).catch(() => false);
        if (sent) continue;
        const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
        await ch?.send({ content: `<@${uid}> ${T('promoted', pickLang(client, scrim.guild_id, null), vars)}`, allowedMentions: { users: [uid] } }).catch(() => {});
    }
}

function getTimezone(db, guildId) {
    try {
        const tz = db.prepare('SELECT timezone FROM server_settings WHERE guild_id = ?').get(guildId)?.timezone || 'UTC';
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return tz;
    } catch { return 'UTC'; }
}
// La base met UTC par défaut : impossible de savoir si le serveur l'a choisi. On rappelle donc l'heure lue.
async function noteUtc(interaction, tz, at, lang) {
    if (tz !== 'UTC') return;
    const d = new Date(at * 1000);
    await interaction.followUp({ content: T('tz_unset', lang, { time: when.bothClocks(d.getUTCHours(), d.getUTCMinutes()) }), flags: MessageFlags.Ephemeral }).catch(() => {});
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
    const rows = db.prepare('SELECT user_id, status, remind FROM scrim_signups WHERE scrim_id = ? ORDER BY signed_at ASC, rowid ASC').all(scrimId);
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
// Chaque bouton est à côté de ce qu'il concerne : le rappel près de l'heure, « Je viens » près de l'équipe.
function buildScrimCard(scrim, signups, guild, client, disabled = false, lang = 'en') {
    const { yes = [], maybe = [], no = [] } = signups || {};
    const slots = slotsOf(scrim), taken = Math.min(yes.length, slots), left = slots - taken;
    const bench = yes.slice(slots);
    const cancelled = scrim.status === 'cancelled';
    const open = scrim.status === 'open' && !disabled && !!client;
    const c = new ContainerBuilder().setAccentColor(scrim.status !== 'open' ? 0x95a5a6 : left ? 0xE6A817 : 0x2ecc71);

    const text = (s) => c.addTextDisplayComponents(new TextDisplayBuilder().setContent(s));
    const line = () => c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    const button = (choice, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder()
        .setCustomId(`scrim_${choice}_${scrim.id}`).setLabel(T(label, lang)).setStyle(style).setEmoji(emoji);
    // un texte avec son bouton à droite tant que le scrim est ouvert, le texte seul ensuite
    const withButton = (s, b) => open
        ? c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(s)).setButtonAccessory(b))
        : text(s);
    const names = (ids) => ids.map((id) => `<@${id}>`).join(' ');

    const vs = scrim.opponent ? ` ${T('vs', lang)} ${scrim.opponent}` : '';
    const format = `${slots}v${slots}`;
    text(`## ${ico('gamer', '🎮')} ${scrim.title || 'Scrim'}${vs}\n-# ${scrim.mode ? `${scrim.mode} · ` : ''}${format}${cancelled ? `\n**${T('scrim_cancelled', lang)}**` : ''}`.slice(0, 500));
    line();

    withButton(`${ico('clock', '⏰')} **<t:${scrim.scheduled_at}:F>**\n-# <t:${scrim.scheduled_at}:R>`, button('remind', 'btn_remind', ico('ic_bell', '🔔')));
    if (scrim.note) text(`> ${ico('note', '📝')} ${scrim.note}`.slice(0, 600));
    line();

    // Combien sont là sur combien : la ligne que l'organisateur lit vraiment. Les places vides sont comptées,
    // pas énumérées. La barre est hors de la section : à côté d'un bouton, elle se couperait sur un téléphone.
    withButton(`**${T('team_slots', lang, { n: taken, max: slots })}** · ${left > 0 ? T('slots_free', lang, { n: left }) : T('slots_full', lang)}`,
        button('yes', 'btn_joining', ico('small_check', '✅'), ButtonStyle.Success));
    const team = yes.slice(0, slots).map((id, i) => `${i + 1} · <@${id}>${id === scrim.captain_id ? ` · ${T('captain', lang)}` : ''}`);
    text([progressBar(taken, slots, Math.min(slots, 8)), ...team].join('\n').slice(0, 1500));

    // Les « peut-être » ont un nom, l'organisateur peut les relancer. Les absents sont un simple nombre.
    const tail = [];
    if (bench.length) tail.push(`-# ${T('bench', lang)} · ${names(bench.slice(0, 15))}`);
    if (maybe.length) tail.push(`-# ${T('maybe', lang)} · ${names(maybe.slice(0, 15))}`);
    if (no.length) tail.push(`-# ${T('absent', lang, { n: no.length })}`);
    if (tail.length) text(tail.join('\n'));

    if (open) {
        c.addActionRowComponents(new ActionRowBuilder().addComponents(
            button('maybe', 'btn_maybe', ico('ic_help', '❔')), button('no', 'btn_cant_make_it', ico('ic_x', '✖️'))));
    }

    // Joué et noté : la carte donne le résultat et le bilan contre cette équipe
    const war = scrim.war_id && client?.db
        ? (() => { try { return client.db.prepare('SELECT * FROM clan_wars WHERE id = ?').get(scrim.war_id); } catch { return null; } })()
        : null;
    if (war) {
        const label = war.result === 'win' ? T('won', lang) : war.result === 'loss' ? T('lost', lang) : T('drew', lang);
        line();
        let txt = `**${T('result_done', lang)} · ${label}${war.score ? ` ${war.score}` : ''}**`;
        const h = headToHead(client.db, scrim.guild_id, war.opponent);
        if (h) txt += `\n-# ${T('head_to_head', lang, { team: war.opponent, w: h.w, l: h.l, d: h.d, n: h.n })}`;
        if (war.note) txt += `\n> ${war.note}`;
        text(txt.slice(0, 500));
    }

    const foot = [];
    if (scrim.repeat_days && scrim.status === 'open') foot.push(`-# ${T('repeat_on', lang, { every: T(scrim.repeat_days === 14 ? 'repeat_biweekly' : 'repeat_weekly', lang).toLowerCase() })}`);
    foot.push(`-# Scrim #${scrim.id}${scrim.captain_id ? ` · ${T('opened_by', lang, { user: `<@${scrim.captain_id}>` })}` : ''}`);
    line();
    text(foot.join('\n'));

    // Joué sans résultat : il ne reste qu'une chose à faire
    if (client && scrim.status === 'done' && !war) {
        c.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`scrim_result_${scrim.id}`).setLabel(T('btn_result', lang)).setStyle(ButtonStyle.Primary)));
    }
    // Les noms sur la carte ne notifient personne, et un @everyone glissé dans le titre non plus
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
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
            WHERE s.guild_id = ? AND g.user_id = ? AND g.status = 'yes' AND s.status = 'done'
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
    // Si le bot est resté éteint longtemps, les dates déjà passées sont sautées
    const tz = getTimezone(db, scrim.guild_id);
    let next = scrim.scheduled_at;
    do next = when.addLocalDays(next, scrim.repeat_days, tz); while (next <= Date.now() / 1000);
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
                db.prepare('UPDATE scrims SET reminded = 1 WHERE id = ?').run(scrim.id);   // avant l'envoi : jamais deux fois
                const { yes, remind } = getSignups(db, scrim.id);
                // Only the players who pressed Remind are written to, and in private. The channel card stays,
                // without a ping: a scrim of five used to @ five people in a public channel every single time.
                // Whoever the DM cannot reach is mentioned in the channel instead. They asked to be told, so
                // being quietly skipped is the one outcome that is not acceptable; and only they are pinged,
                // not the whole signup list as the old loop did.
                const unreachable = [];
                for (const uid of remind) {
                    const u = await client.users.fetch(uid).catch(() => null);
                    const sent = u && await u.send(T('starting_desc', pickLang(client, scrim.guild_id, null, uid), { title: scrim.title || 'Scrim', time: scrim.scheduled_at, count: yes.length })).then(() => true).catch(() => false);
                    if (!sent) unreachable.push(uid);
                }
                const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
                if (ch && (yes.length || unreachable.length)) {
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
            } catch (e) { console.error('[SCRIM] reminder:', e.message); }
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
    const lang = pickLang(client, interaction.guildId, interaction);   // réponses privées : la langue de la personne

    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: T('gone', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    if (scrim.status !== 'open') return interaction.reply({ content: T('closed', lang), flags: MessageFlags.Ephemeral }).catch(() => {});

    const uid = interaction.user.id;
    ensureColumns(db);
    const existing = db.prepare('SELECT status, remind FROM scrim_signups WHERE scrim_id = ? AND user_id = ?').get(scrimId, uid);
    let note;

    // Remind is a switch of its own, not an answer: it says nothing about coming, only that this player wants
    // a DM before the start. It replaces the old loop, which pinged every signed-up member in the channel.
    if (choice === 'remind') {
        const on = existing?.remind === 1 ? 0 : 1;
        // Les rappels sont déjà partis : le dire, plutôt que promettre un message qui n'arrivera pas
        if (on && scrim.reminded) return interaction.reply({ content: T('remind_late', lang, { time: scrim.scheduled_at }), flags: MessageFlags.Ephemeral }).catch(() => {});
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

    const before = teamOf(db, scrim);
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
            note = teamOf(db, scrim).includes(uid) ? T('you_are_in', lang) : T('scrim_full', lang);
        } else {
            note = choice === 'maybe' ? T('you_are_maybe', lang) : T('marked_unavailable', lang);
        }
    }

    await interaction.deferUpdate().catch(() => {});
    await refreshScrimMessage(client, scrim);
    await interaction.followUp({ content: note, flags: MessageFlags.Ephemeral }).catch(() => {});
    if (choice !== 'yes' || existing?.status === 'yes') await tellPromoted(client, scrim, before);   // une place s'est peut-être libérée
}

async function openResultModal(interaction, client, scrimId) {
    const db = client.db;
    const lang = pickLang(client, interaction.guildId, interaction);   // réponses privées : la langue de la personne
    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: T('no_scrim', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    if (hasResult(db, scrim)) return interaction.reply({ content: T('result_exists', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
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
    const lang = pickLang(client, interaction.guildId, interaction);   // réponses privées : la langue de la personne
    const scrimId = Number(mm[1]);
    const scrim = db.prepare('SELECT * FROM scrims WHERE id = ?').get(scrimId);
    if (!scrim) return interaction.reply({ content: T('no_scrim', lang), flags: MessageFlags.Ephemeral }).catch(() => {});
    if (hasResult(db, scrim)) return interaction.reply({ content: T('result_exists', lang), flags: MessageFlags.Ephemeral }).catch(() => {});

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
    const lang = pickLang(client, interaction.guildId, interaction);   // réponses privées : la langue de la personne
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
        addSubcommand(s => s.setName('create').setDescription('Schedule a scrim').
            addStringOption(o => o.setName('date').setDescription('Pick a day, or type tomorrow, 25/12, 2026-12-25').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('time').setDescription('Pick an hour, or type 9:00 PM, 21:00, 21h30 (server timezone)').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('title').setMaxLength(80).setDescription('Name of the scrim')).
            addStringOption(o => o.setName('opponent').setMaxLength(60).setDescription('Team you are facing')).
            addIntegerOption(o => o.setName('slots').setDescription('Players per team (5 for CODM multiplayer)').setMinValue(1).setMaxValue(20)).
            addStringOption(o => o.setName('mode').setMaxLength(60).setDescription('Hardpoint, Search and Destroy, Domination...')).
            addStringOption(o => o.setName('repeat').setDescription('Make the next one automatically once this is played')
                .addChoices({ name: 'Every week', value: '7' }, { name: 'Every two weeks', value: '14' }, { name: 'Does not repeat', value: '0' })).
            addStringOption(o => o.setName('note').setMaxLength(500).setDescription('Lobby code, house rules...'))).
        addSubcommand(s => s.setName('edit').setDescription('Change a scrim without losing the signups').
            addIntegerOption(o => o.setName('id').setDescription('Which scrim').setRequired(true).setAutocomplete(true)).
            addStringOption(o => o.setName('date').setDescription('Pick a day, or type tomorrow, 25/12, 2026-12-25').setAutocomplete(true)).
            addStringOption(o => o.setName('time').setDescription('Pick an hour, or type 9:00 PM, 21:00, 21h30 (server timezone)').setAutocomplete(true)).
            addStringOption(o => o.setName('title').setMaxLength(80).setDescription('Name of the scrim')).
            addStringOption(o => o.setName('opponent').setMaxLength(60).setDescription('Team you are facing')).
            addIntegerOption(o => o.setName('slots').setDescription('Players per team').setMinValue(1).setMaxValue(20)).
            addStringOption(o => o.setName('mode').setMaxLength(60).setDescription('Hardpoint, Search and Destroy, Domination...')).
            addStringOption(o => o.setName('repeat').setDescription('Make the next one automatically once this is played')
                .addChoices({ name: 'Every week', value: '7' }, { name: 'Every two weeks', value: '14' }, { name: 'Does not repeat', value: '0' })).
            addStringOption(o => o.setName('note').setMaxLength(500).setDescription('Lobby code, house rules...'))).
        addSubcommand(s => s.setName('list').setDescription('Show upcoming scrims')).
        addSubcommand(s => s.setName('cancel').setDescription('Cancel a scrim').
            addIntegerOption(o => o.setName('id').setDescription('Which scrim').setRequired(true).setAutocomplete(true))),

    autocomplete: async (interaction, client) => {
        const focused = interaction.options.getFocused(true);
        const typed = (focused.value || '').trim();
        const db = client?.db || interaction.client?.db;
        const tz = interaction.guildId ? getTimezone(db, interaction.guildId) : 'UTC';

        if (focused.name === 'date') {
            const lang = pickLang(client || interaction.client, interaction.guildId, interaction);
            return interaction.respond(when.dateChoices(typed, tz, lang).slice(0, 25)).catch(() => {});
        }
        if (focused.name === 'time') return interaction.respond(when.timeChoices(typed, tz).slice(0, 25)).catch(() => {});

        // The scrim number used to be typed from memory, after running /scrim list to find it. The picker
        // shows the open ones with their time, which is how a person actually recognises the right match.
        if (focused.name === 'id') {
            try {
                const now = Math.floor(Date.now() / 1000);
                const rows = db.prepare("SELECT id, title, scheduled_at, opponent FROM scrims WHERE guild_id = ? AND status = 'open' AND scheduled_at > ? ORDER BY scheduled_at ASC LIMIT 25").all(interaction.guildId, now);
                const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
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
        if (!interaction.guild) return interaction.reply({ content: require('../lib/i18n').t('server_only', pickLang(client, null, interaction)), flags: MessageFlags.Ephemeral });
        const db = client.db;
        const gid = interaction.guild.id;
        const sub = interaction.options.getSubcommand();
        const lang = pickLang(client, gid, interaction.user.id);
        const mine = pickLang(client, gid, interaction);   // messages privés : la langue de la personne
        const isAdmin = require('../lib/access').can(interaction.member, 'settings').ok;   // Manage Server
        // Manage Events is Discord's own permission for scheduling things, and it grants nothing else. A
        // server can hand it to its captains without making them administrators, which is what "only admins
        // can schedule scrims" forced until now — on a server built for scrims, that meant the owner opened
        // every single match.
        const canSchedule = isAdmin || interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageEvents) === true;

        // CREATE
        if (sub === 'create') {
            if (!canSchedule) return interaction.reply({ content: T('create_denied', mine), flags: MessageFlags.Ephemeral });
            const tz = getTimezone(db, gid);
            const { at, error } = when.readWhen(interaction.options.getString('date'), interaction.options.getString('time'), tz, mine);
            if (error) return interaction.reply({ content: T(error, mine), flags: MessageFlags.Ephemeral });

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
            await noteUtc(interaction, tz, at, mine);
            return;
        }

        // EDIT — the lobby code changes at the last minute, the hour slips by half an hour. Cancelling and
        // recreating was the only way, and it threw away every signup, which is the part nobody gets back.
        if (sub === 'edit') {
            ensureColumns(db);
            const id = interaction.options.getInteger('id');
            const scrim = db.prepare('SELECT * FROM scrims WHERE id = ? AND guild_id = ?').get(id, gid);
            if (!scrim) return interaction.reply({ content: T('no_scrim', mine), flags: MessageFlags.Ephemeral });
            // The captain owns their own scrim; an admin can step in. Neither needs the other's permission.
            if (!mayManage(interaction, scrim)) return interaction.reply({ content: T('not_yours', mine), flags: MessageFlags.Ephemeral });
            if (scrim.status !== 'open') return interaction.reply({ content: T('closed', mine), flags: MessageFlags.Ephemeral });
            const before = teamOf(db, scrim);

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
            let moved = null;
            if (d || t) {
                const tz = getTimezone(db, gid);
                const cur = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(scrim.scheduled_at * 1000));
                const curT = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(scrim.scheduled_at * 1000));
                const { at, error } = when.readWhen(d || cur, t || curT, tz, mine);
                if (error) return interaction.reply({ content: T(error, mine), flags: MessageFlags.Ephemeral });
                moved = { tz, at };
                put('scheduled_at', at);
                put('reminded', 0);          // a moved scrim deserves its reminder again
            }

            if (!sets.length) return interaction.reply({ content: T('edit_nothing', mine), flags: MessageFlags.Ephemeral });
            vals.push(id);
            db.prepare(`UPDATE scrims SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
            await interaction.reply({ content: T('edit_done', mine), flags: MessageFlags.Ephemeral });
            if (moved) await noteUtc(interaction, moved.tz, moved.at, mine);
            const edited = db.prepare('SELECT * FROM scrims WHERE id = ?').get(id);
            await refreshScrimMessage(client, edited);
            await tellPromoted(client, edited, before);   // plus de places : des remplaçants entrent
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
            if (!rows.length && !past.length) return interaction.editReply({ content: T('list_none', mine) });
            try {
                const lines = rows.map(s => {
                    const { yes } = getSignups(db, s.id);
                    const slots = Math.max(1, s.slots || 5);
                    const taken = Math.min(yes.length, slots);
                    const short = slots - taken;
                    // A bare "3 joining" never said whether the team was ready. This is the whole reason
                    // someone runs /scrim list: who still needs players.
                    const state = short > 0 ? T('list_short', mine, { n: short }) : T('list_full', mine);
                    const head = `**#${s.id}** · ${s.title || 'Scrim'}${s.opponent ? ` ${T('vs', mine)} ${s.opponent}` : ''}`;
                    const jump = s.message_id ? ` · [↗](https://discord.com/channels/${gid}/${s.channel_id}/${s.message_id})` : '';
                    return `${head}${jump}\n-# <t:${s.scheduled_at}:F> · <t:${s.scheduled_at}:R>\n-# ${taken}/${slots} · ${state}${s.mode ? ` · ${s.mode}` : ''}`;
                });
                const gamerEm = resolveEmoji('gamer', interaction.guild) || '🎮';
                const lc = new ContainerBuilder().setAccentColor(0x3498db);
                lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${gamerEm} ${T('upcoming_scrims', mine)}`));
                if (lines.length) {
                    lc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n\n').slice(0, 3500)));
                }
                if (past.length) {
                    lc.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                    const done = past.map(s => {
                        const label = s.result === 'win' ? T('won', mine) : s.result === 'loss' ? T('lost', mine) : T('drew', mine);
                        return `-# ${label}${s.score ? ` ${s.score}` : ''} ${s.opponent ? `${T('vs', mine)} ${s.opponent}` : `· ${s.title || 'Scrim'}`} · <t:${s.scheduled_at}:R>`;
                    });
                    lc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${T('list_recent', mine)}**\n${done.join('\n')}`));
                }
                return await interaction.editReply({ components: [lc], flags: MessageFlags.IsComponentsV2 });
            } catch (err) {
                console.error('[SCRIM LIST ERROR]', err);
                return interaction.editReply({ content: em('ic_warn', em('ic_warn', '⚠️')) + ' Failed to load scrims. Please try again later.' });
            }
        }

        // CANCEL
        if (sub === 'cancel') {
            const id = interaction.options.getInteger('id');
            const scrim = db.prepare('SELECT * FROM scrims WHERE id = ? AND guild_id = ?').get(id, gid);
            const refuse = !scrim ? 'no_scrim' : !mayManage(interaction, scrim) ? 'cancel_denied' : scrim.status !== 'open' ? 'closed' : null;
            if (refuse) return interaction.reply({ content: T(refuse, mine), flags: MessageFlags.Ephemeral });
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            // Cancelling stops the chain too: nobody cancels a match expecting it back next week.
            db.prepare("UPDATE scrims SET status = 'cancelled', repeat_days = NULL WHERE id = ?").run(id);
            await refreshScrimMessage(client, { ...scrim, status: 'cancelled' });

            // Une carte V2 n'accepte pas de champ content : les mentions passent dans un texte au-dessus de la carte
            const { yes, maybe } = getSignups(db, id);
            const users = [...yes, ...maybe].slice(0, 50);
            if (users.length) {
                const xc = new ContainerBuilder().setAccentColor(0xe74c3c)
                    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${ico('ic_warn', '⚠️')} ${T('scrim_cancelled', lang)}\n${T('cancelled_desc', lang, { title: scrim.title || 'Scrim', time: scrim.scheduled_at })}`));
                const ch = await client.channels.fetch(scrim.channel_id).catch(() => null);
                await ch?.send({
                    components: [new TextDisplayBuilder().setContent(users.map((u) => `<@${u}>`).join(' ')), xc],
                    flags: MessageFlags.IsComponentsV2, allowedMentions: { users },
                }).catch((e) => console.error('[SCRIM] cancel notice:', e.message));
            }
            return interaction.editReply({ content: T('cancel_done', mine, { id }) });
        }
    },

    // Appelé par /war delete : la carte du scrim repropose « Noter le résultat »
    resultDeleted: async (client, warId) => {
        const scrim = client.db.prepare('SELECT * FROM scrims WHERE war_id = ?').get(warId);
        if (!scrim) return;
        client.db.prepare('UPDATE scrims SET war_id = NULL WHERE id = ?').run(scrim.id);
        await refreshScrimMessage(client, { ...scrim, war_id: null });
    },
    handleScrimButton,
    handleResultModal,
    handleNoShowSelect,
    startScrimReminders,
};
