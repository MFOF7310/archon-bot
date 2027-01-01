const { resolveEmoji } = require('../lib/emoji-resolver');
const i18n = require('../lib/i18n');
const { pickLang } = require('../lib/pick-lang');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, PermissionsBitField, ContainerBuilder, TextDisplayBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, ChannelSelectMenuBuilder, ChannelType, LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, AttachmentBuilder } = require('discord.js');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const Claims = require('../lib/giveaway-claims');   // custom prizes: the button, the 48 hours and the new draw
const Reach = require('../lib/giveaway-reach');   // the setup: how many members the chosen level lets in
const v2 = require('../lib/games/v2');
const { icon } = require('../lib/ui/icons');
const { toV2 } = require('../lib/v2convert');   // classic embeds -> Components V2 cards

// ═══════════════════════════════════════════════════════
// UTILS
// ═══════════════════════════════════════════════════════
function parseDuration(str) {
    const m = str.match(/^(\d+)(s|m|h|d)$/i);
    if (!m) return null;
    const n = parseInt(m[1]);
    const unit = m[2].toLowerCase();
    const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
    return n * mult[unit];
}

// Boosters have two tickets: they are more likely to win, but nobody can win twice
// (the same person used to be drawn twice and paid twice, leaving fewer winners)
function selectWinners(entries, count) {
    const pool = [...entries], out = [];
    while (pool.length && out.length < count) {
        const pick = pool[require('crypto').randomInt(pool.length)];
        out.push(pick);
        for (let i = pool.length - 1; i >= 0; i--) if (pool[i] === pick) pool.splice(i, 1);
    }
    return out;
}

// Credits go through the bot's cache-aware helpers: writing the users table directly was undone by the next cache flush
const pay = (client, uid, gid, n) => { if (n > 0) client.addCredits?.(uid, gid, n); };
const charge = (client, uid, gid, n) => client.removeCredits ? client.removeCredits(uid, gid, n) : { ok: false };
const people = (db, id) => db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM giveaway_entries WHERE giveaway_id = ?').get(id).c;

// The card is edited at most once every 4 s per giveaway, so 100 people entering at once don't hit Discord's limits
const _pendingEdit = new Map();
function refreshCardSoon(id, client, db) {
    if (_pendingEdit.has(id)) return;
    _pendingEdit.set(id, setTimeout(async () => {
        _pendingEdit.delete(id);
        const gw = db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id);
        if (!gw || gw.status !== 'active') return;
        const channel = await client.channels.fetch(gw.channel_id).catch(() => null);
        const msg = await channel?.messages.fetch(gw.message_id).catch(() => null);
        if (!msg) return;
        const hostUser = await client.users.fetch(gw.host_id).catch(() => null);
        const card = await buildGiveawayCard({
            id: gw.id, guildId: gw.guild_id, channelId: gw.channel_id, messageId: gw.message_id, hostId: gw.host_id,
            hostName: hostUser ? hostUser.username : 'Host', prize: gw.prize, amount: gw.amount, winners: gw.winners,
            minLevel: gw.min_level, minCredits: gw.min_credits, boosterBonus: gw.booster_bonus === 1, status: 'active',
            endTimestamp: gw.end_timestamp, entryCount: people(db, gw.id),
        }, client, channel);
        // drawn or cancelled while the banner was being made: that card must stay
        if (db.prepare('SELECT status FROM giveaways WHERE id = ?').get(id)?.status === 'active') await showCard(msg, card);
    }, 4000));
}

// getLang removed in favor of pickLang

// ═══════════════════════════════════════════════════════
// DATABASE SETUP & SWEEPER
// ═══════════════════════════════════════════════════════
function ensureTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS giveaways (
            id TEXT PRIMARY KEY,
            guild_id TEXT,
            channel_id TEXT,
            message_id TEXT,
            host_id TEXT,
            prize TEXT,
            amount INTEGER,
            winners INTEGER,
            end_timestamp INTEGER,
            status TEXT,
            min_level INTEGER DEFAULT 0,
            min_credits INTEGER DEFAULT 0,
            booster_bonus INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS giveaway_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            giveaway_id TEXT,
            user_id TEXT
        );
        CREATE TABLE IF NOT EXISTS giveaway_winners (
            giveaway_id TEXT,
            user_id TEXT,
            PRIMARY KEY (giveaway_id, user_id)
        );
    `);
}

let sweeperInterval = null;
let isListening = false;

function init(client, db) {
    if (sweeperInterval) return;
    ensureTables(db);
    Claims.ensure(db);
    Claims.setup({ showEnded, select: selectWinners });
    
    // Sweeper to end giveaways on time, even after restarts
    sweeperInterval = setInterval(async () => {
        try {
            const now = Date.now();
            const active = db.prepare('SELECT * FROM giveaways WHERE status = ? AND end_timestamp <= ?').all('active', now);
            for (const row of active) {
                await endGiveawayDb(row.id, client, db);
            }
            await Claims.sweep(client, db);
        } catch (e) {
            console.error('[GIVEAWAY SWEEPER ERROR]', e);
        }
    }, 15000);

    // Global button listener for public messages
    if (!isListening) {
        isListening = true;
        client.on('interactionCreate', async (interaction) => {
            if (!interaction.isButton()) return;
            const claim = interaction.customId.startsWith('gw_claim_');
            const leave = interaction.customId.startsWith('gw_leave_');
            if (!claim && !leave && !interaction.customId.startsWith('gw_enter_')) return;
            
            try {
                if (claim) return await Claims.press(interaction, client, db);
                const id = interaction.customId.replace(/^gw_(enter|leave)_/, '');
                const gw = db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id);
                const lang = pickLang(client, gw?.guild_id || interaction.guildId, interaction);
                const t = (k, v) => i18n.t('giveaway.' + k, lang, v);

                // Only the member reads these. "Leave" sits on such a message, so its answer takes that message's place
                const say = (kind, key, v, ...buttons) => {
                    const content = `${icon(kind, interaction)} ${t(key, v)}`;
                    const components = buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
                    return leave ? interaction.update({ content, components }) : interaction.reply({ content, components, flags: 64 });
                };

                // also in the few seconds between the end and the draw: that entry would not count
                if (!gw || gw.status !== 'active' || gw.end_timestamp <= Date.now() || _ending.has(id)) return await say('clock', 'endedError');
                const when = `<t:${Math.floor(gw.end_timestamp / 1000)}:R>`;

                if (leave) {
                    const gone = db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, interaction.user.id).changes;
                    if (gone) refreshCardSoon(id, client, db);
                    return await say('round_ok', 'gxLeft', { button: t('mockEnterBtn') });
                }

                const userEntries = db.prepare('SELECT id FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').all(id, interaction.user.id);
                
                if (gw.host_id === interaction.user.id) return await say('gift', 'cantEnter');
                if (userEntries.length > 0) {
                    return await say('gift', 'alreadyIn', { when }, new ButtonBuilder().setCustomId(`gw_leave_${id}`).setLabel(t('gxLeaveBtn')).setStyle(ButtonStyle.Secondary));
                }

                const user = client.userDataCache?.get(`${interaction.user.id}:${gw.guild_id}`) || db.prepare('SELECT level, xp, credits FROM users WHERE id = ? AND guild_id = ?').get(interaction.user.id, gw.guild_id);
                const have = require('../lib/games/progress').trueLevel(user);   // level from XP too; someone who never wrote is level 1
                if (gw.min_level > 0 && have < gw.min_level) {
                    return await say('messages', gw.min_level - have === 1 ? 'needLevel' : 'needLevelFar', { level: gw.min_level, have });
                }
                if (gw.min_credits > 0 && (!user || user.credits < gw.min_credits)) {
                    return await say('coins', 'needCredits', { credits: gw.min_credits.toLocaleString(), have: (user?.credits || 0).toLocaleString() });
                }

                // Add entry
                db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)').run(id, interaction.user.id);
                
                const isBooster = interaction.member?.premiumSince != null;
                if (gw.booster_bonus === 1 && isBooster) {
                    db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)').run(id, interaction.user.id);
                }

                refreshCardSoon(id, client, db);

                await say('round_ok', 'enterOk', { when });
            } catch (e) {
                console.error('[GIVEAWAY BUTTON]', e);
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({ content: i18n.t('genericError', pickLang(client, interaction.guildId, interaction)), flags: 64 }).catch(() => {});
                }
            }
        });
    }
}

// ═══════════════════════════════════════════════════════
// BUILD GIVEAWAY CARD (PUBLIC)
// ═══════════════════════════════════════════════════════
const _banners = new Map();   // the banner of a running giveaway never changes: made once, then reused for each edit
const canAttach = (channel) => !!channel?.guild && !!channel.permissionsFor?.(channel.guild.members.me)?.has(PermissionsBitField.Flags.AttachFiles);

// The words on the banner. In English when the server has no font to write its language
async function bannerOf(gw, client) {
    const wl = require('../lib/welcome-banner').drawable(pickLang(client, gw.guildId ?? gw.guild_id, null));
    const w = (k, v) => i18n.t('giveaway.' + k, wl, v);
    const num = (n) => Number(n).toLocaleString();
    const prize = gw.amount > 0 ? w('gxCreditsPrize', { n: num(gw.amount) }) : gw.prize;
    const B = require('../lib/giveaway-banner');
    if (gw.status === 'active') {
        if (_banners.has(gw.id)) return _banners.get(gw.id);
        const who = gw.winners === 1 ? w('gxWinnerOne') : gw.amount > 0 ? w('gxWinnersEach', { n: gw.winners, each: num(Math.floor(gw.amount / gw.winners)) }) : w('gxWinnersN', { n: gw.winners });
        const level = gw.minLevel > 0 ? w('gxNeedsLevel', { n: gw.minLevel }).replace(/[.。]$/, '') : null;
        const png = await B.open({ label: w('gxLabel'), title: prize, line: [who, level].filter(Boolean).join(' · ') });
        _banners.set(gw.id, png);
        return png;
    }
    _banners.delete(gw.id);
    const list = gw.winnersList || [];
    if (list.length === 1) {
        const user = await client.users.fetch(list[0]).catch(() => null);
        if (user) return B.ended({ label: w('gxWinnerLabel'), line: prize, user });
    }
    if (!list.length) return B.ended({ label: w('gxLabel'), title: prize, line: w('gxNoEntries').replace(/[.。]$/, '') });
    return B.ended({ label: w('gxLabel'), title: list.length === 1 ? w('gxWinnerOne') : w('gxWinnersN', { n: list.length }), line: prize });
}

// An edit takes the old banner away (attachments: []), the new one comes with the files
const showCard = (msg, card) => msg.edit({ ...card, attachments: [] }).catch((e) => console.error('[GIVEAWAY] card not updated:', e.message));

async function buildGiveawayCard(gw, client, channel) {
    const lang = pickLang(client, gw.guildId ?? gw.guild_id, null);
    const t = (k, v) => i18n.t('giveaway.' + k, lang, v);
    const entries = gw.entryCount ?? (gw.entries ? new Set(gw.entries).size : 0);
    const isActive = gw.status === 'active';
    const title = gw.amount > 0 ? t('gxCreditsPrize', { n: gw.amount.toLocaleString() }) : gw.prize;
    const c = new ContainerBuilder().setAccentColor(isActive ? 0xE6A817 : 0x3BA55D);
    const say = (x) => c.addTextDisplayComponents(new TextDisplayBuilder().setContent(x));
    let png = null;
    if (canAttach(channel)) try { png = await bannerOf(gw, client); } catch (e) { console.error('[GIVEAWAY] banner:', e.message); }
    if (png) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://giveaway.png')));
    else say(`## ${title}`);   // no banner: the prize goes in the card
    if (png && !require('../lib/giveaway-banner').fits(title)) say(`**${title}**`);

    if (isActive) {
        say(t('gxEndsBy', { when: `<t:${Math.floor(gw.endTimestamp / 1000)}:R>`, host: `<@${gw.hostId}>` }));
        // without the banner, the winners and the level needed are said here
        const facts = png ? [] : [gw.winners === 1 ? t('gxWinnerOne') : t('gxWinnersN', { n: gw.winners }), gw.minLevel > 0 && t('gxNeedsLevel', { n: gw.minLevel }).replace(/[.。]$/, '')].filter(Boolean);
        if (facts.length) say(`-# ${facts.join(' · ')}`);
        say(`-# ${[t('gxHow'), gw.boosterBonus && t('gxBoosters')].filter(Boolean).join(' ')}`);
        c.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`gw_enter_${gw.id}`).setLabel(t('mockEnterBtn')).setEmoji(require('../lib/ui/icons').icon('join')).setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`gw_count_${gw.id}`).setLabel(entries.toLocaleString()).setEmoji(icon('users', channel)).setStyle(ButtonStyle.Secondary).setDisabled(true)   // the number alone: "2 entered" was cut on small phones
        ));
    } else {
        // Same message once drawn: who won and what each one got
        const list = gw.winnersList || [];
        const won = gw.amount > 0 && gw.each ? ` · +${gw.each.toLocaleString()}` : '';
        if (list.length === 1) say(`${t('gxBravo', { user: `<@${list[0]}>` })}${won}`);
        else if (list.length) say(list.map((uid) => `${em('trophy', '🏆')} <@${uid}>${won}`).join('\n'));
        else if (!png) say(t('gxNoEntries'));
        say(`-# ${list.length ? t('gxDrawnLine', { n: entries, host: gw.hostName }) : t('gxOverBy', { host: gw.hostName })}`);
    }
    if (png) return { components: [c], files: [new AttachmentBuilder(png, { name: 'giveaway.png' })], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

// ═══════════════════════════════════════════════════════
// END / REROLL LOGIC
// ═══════════════════════════════════════════════════════
const _ending = new Set();   // giveaways being drawn right now, so two calls never draw twice
async function endGiveawayDb(id, client, db) {
    if (_ending.has(id)) return;
    _ending.add(id);
    try { await drawAndAnnounce(id, client, db); }
    finally { _ending.delete(id); }
}

async function drawAndAnnounce(id, client, db) {
    const gwRow = db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id);
    if (!gwRow || gwRow.status !== 'active') return;
    // Discord is down for this server: the giveaway waits, the next check draws it
    const guild = client.guilds.cache.get(gwRow.guild_id);
    if (!guild || guild.available === false) return;

    const entries = db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(id).map(e => e.user_id);
    const winners = await Claims.pick(guild, entries, gwRow.winners);   // never someone who left the server
    const custom = !(gwRow.amount > 0);

    // The end and the winners are written together: if ARCHON stops here, either nothing happened and the draw is made
    // again, or everything is saved and the announcement still to do is found in the table (lib/giveaway-claims.js)
    const saved = db.transaction(() => {
        if (!db.prepare("UPDATE giveaways SET status = 'ended' WHERE id = ? AND status = 'active'").run(id).changes) return false;   // cancelled meanwhile
        if (custom) Claims.add(db, id, winners);
        else for (const w of winners) db.prepare('INSERT OR IGNORE INTO giveaway_winners (giveaway_id, user_id) VALUES (?, ?)').run(id, w);
        return true;
    })();
    if (!saved) return;
    // Paid at once, before waiting for anything from Discord.
    // Fewer people than winners: the pot is split between those who entered, nothing is lost.
    // Nobody entered: the host gets the credits back (they used to vanish).
    const each = winners.length ? Math.floor(gwRow.amount / winners.length) : 0;
    if (!custom) {
        if (winners.length) for (const uid of winners) pay(client, uid, gwRow.guild_id, each);
        else pay(client, gwRow.host_id, gwRow.guild_id, gwRow.amount);
    }
    if (custom && winners.length) return Claims.alone(id, () => Claims.announce(client, db, id));

    const lang = pickLang(client, gwRow.guild_id, null);
    const t = (k, v) => i18n.t('giveaway.' + k, lang, v);
    const hostUser = await client.users.fetch(gwRow.host_id).catch(() => null);
    const gw = {
        id: gwRow.id,
        guildId: gwRow.guild_id,
        channelId: gwRow.channel_id,
        messageId: gwRow.message_id,
        hostId: gwRow.host_id,
        hostName: hostUser ? hostUser.username : 'Host',
        prize: gwRow.prize,
        amount: gwRow.amount,
        winners: gwRow.winners,
        minLevel: gwRow.min_level,
        minCredits: gwRow.min_credits,
        boosterBonus: gwRow.booster_bonus === 1,
        status: 'ended',
        endTimestamp: gwRow.end_timestamp,
        lang: lang,
        entries: entries,
        winnersList: winners
    };

    gw.each = each;

    try {
        const channel = await client.channels.fetch(gw.channelId).catch(() => null);
        if (!channel) {
            // the giveaway's channel was deleted: the winners still got their credits, the admins get told (lib/postProblems)
            const _g = client.guilds.cache.get(gw.guildId);
            if (_g) require('../lib/postProblems').failed(_g, 'giveaway', gw.channelId, { ok: false, reason: 'gone', missing: [] });
            return;
        }
        const msg = await channel.messages.fetch(gw.messageId).catch(() => null);
        if (msg) await showCard(msg, await buildGiveawayCard(gw, client, channel));   // deleted by a moderator? The winners are still told

        // from here, credits only: a custom prize with a winner was announced by lib/giveaway-claims.js
        if (winners.length > 0) {
            const mention = winners.map(w => `<@${w}>`).join(' ');
            const prizeTxt = t('gxCreditsDrop', { n: gw.amount.toLocaleString() });
            await require('../lib/safeSend').safeSend('giveaway', channel, {
                content: `🎊 ${t('gxCongrats', { users: mention, prize: prizeTxt })}\n-# ${t('gxEachPaid', { n: each.toLocaleString() })}`,
                allowedMentions: { users: winners },
            });

            for (const uid of winners) {
                const user = await client.users.fetch(uid).catch(() => null);
                if (!user) continue;
                const guildName = client.guilds.cache.get(gw.guildId)?.name || '';
                const dm = new EmbedBuilder()
                    .setColor(0xf1c40f)
                    .setTitle(`🎊 ${t('gxDmTitle')}`)
                    .setDescription(t('gxDmCredits', { n: each.toLocaleString(), server: guildName }));
                await user.send(toV2({ embeds: [dm] })).catch(() => {});
            }
        } else {
            await require('../lib/safeSend').safeSend('giveaway', channel, { content: t(gw.amount > 0 ? 'gxNobodyRefund' : 'gxNobody'), allowedMentions: { parse: [] } });
        }
    } catch (e) {
        console.error('[GIVEAWAY END ERROR]', e);
    }
}

// The giveaway's own card, turned green with these winners (row: as stored in the database)
async function showEnded(client, db, row, winners) {
    const channel = client.guilds.cache.get(row.guild_id)?.channels.cache.get(row.channel_id);
    const msg = await channel?.messages.fetch(row.message_id).catch(() => null);
    if (!msg) return;   // deleted by a moderator: the winners are told anyway
    const host = await client.users.fetch(row.host_id).catch(() => null);
    await showCard(msg, await buildGiveawayCard({
        id: row.id, guildId: row.guild_id, hostId: row.host_id, hostName: host ? host.username : 'Host', prize: row.prize, amount: row.amount, winners: row.winners,
        status: 'ended', entryCount: people(db, row.id), winnersList: winners,
    }, client, channel));
}

async function startGiveaway({ client, db, hostId, hostName, guildId, channel, amount, prizeName, winners, duration, minLevel, minCredits, boosterBonus }) {
    const id = `${guildId}_${Date.now()}`;
    const endTimestamp = Date.now() + duration;
    const lang = pickLang(client, guildId, null);
    
    db.prepare(`INSERT INTO giveaways (id, guild_id, channel_id, host_id, prize, amount, winners, end_timestamp, status, min_level, min_credits, booster_bonus) 
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, guildId, channel.id, hostId, prizeName || 'Credits Drop', amount, winners, endTimestamp, 'active', minLevel, minCredits, boosterBonus ? 1 : 0
    );

    const gwObj = {
        id, guildId, channelId: channel.id, hostId, hostName,
        prize: prizeName || 'Credits Drop', amount, winners, minLevel, minCredits,
        boosterBonus, endTimestamp, lang, status: 'active', entries: []
    };

    const card = await buildGiveawayCard(gwObj, client, channel);
    const msg = await channel.send(card).catch((e) => { console.error('[GIVEAWAY] card not sent:', e.message); return null; });
    if (!msg) return;

    db.prepare('UPDATE giveaways SET message_id = ? WHERE id = ?').run(msg.id, id);
}

// ═══════════════════════════════════════════════════════
// MODULE EXPORT
// ═══════════════════════════════════════════════════════
module.exports = {
    name: 'giveaway',
    aliases: ['gw', 'giveway', 'concours'],
    description: '🎁 Run a credits giveaway',
    category: 'ECONOMY',
    cooldown: 5000,
    init: init,

    data: new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('🎁 Manage giveaways')
        .addSubcommand(sub => sub.setName('start').setDescription('Open the live dashboard to create a giveaway'))
        .addSubcommand(sub => sub
            .setName('end')
            .setDescription('End a giveaway early')
            .addStringOption(opt => opt.setName('message_id').setDescription('The message ID of the giveaway').setRequired(false))
        )
        .addSubcommand(sub => sub
            .setName('reroll')
            .setDescription('Reroll winners for an ended custom prize giveaway')
            .addStringOption(opt => opt.setName('message_id').setDescription('The message ID of the giveaway').setRequired(true))
        )
        .addSubcommand(sub => sub
            .setName('cancel')
            .setDescription('Cancel a running giveaway and refund the host')
            .addStringOption(opt => opt.setName('message_id').setDescription('The message ID of the giveaway').setRequired(false))
        ),

    run: async (client, message, args, dbArg) => {
        const db = dbArg || client.db;
        init(client, db);
        
        if (!message.guild) return;
        const guildId = message.guild.id;
        const tp = (k, v) => i18n.t('giveaway.' + k, pickLang(client, guildId, null, message.author.id), v);
        if (!message.member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply(em('ic_off', '❌') + ' ' + tp('gxNeedPerm')).catch(() => {});
        }
        const usage = tp('gxUsage');
        if (args.length < 4) return message.reply(usage).catch(() => {});

        const duration = parseDuration(args[0]);
        if (!duration) return message.reply(em('ic_off', '❌') + ' ' + tp('gxBadTime')).catch(() => {});
        const amount = parseInt(args[1]);
        const winners = parseInt(args[2]);
        const prize = args.slice(3).join(' ');
        if (isNaN(amount) || amount < 100) return message.reply(em('ic_off', '❌') + ' ' + tp('gxBadAmount')).catch(() => {});
        if (isNaN(winners) || winners < 1 || winners > 20) return message.reply(em('ic_off', '❌') + ' ' + tp('gxBadWinners')).catch(() => {});

        const paid = charge(client, message.author.id, guildId, amount);
        if (!paid.ok) {
            return message.reply(`${em('ic_off', '❌')} ${tp('noCredits', { have: (paid.previous || 0).toLocaleString(), need: amount.toLocaleString() })}`).catch(() => {});
        }

        await startGiveaway({
            client, db,
            hostId: message.author.id, hostName: message.author.username,
            guildId, channel: message.channel,
            amount, prizeName: prize, winners, duration,
            minLevel: 0, minCredits: 0, boosterBonus: false
        });
    },

    execute: async (interaction, client, dbArg) => {
        const db = dbArg || client.db;
        init(client, db);

        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;
        const tt = (k, v) => i18n.t('giveaway.' + k, pickLang(client, guildId, interaction, interaction.user.id), v);
        const no = (k) => ({ content: em('ic_off', '❌') + ' ' + tt(k), flags: 64 });

        if (!interaction.member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return interaction.reply(no('gxNeedPerm'));
        }

        if (sub === 'end') {
            const msgId = interaction.options.getString('message_id');
            let gw;
            if (msgId) {
                gw = db.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(msgId, guildId);
            } else {
                gw = db.prepare('SELECT * FROM giveaways WHERE guild_id = ? AND status = ? ORDER BY end_timestamp ASC LIMIT 1').get(guildId, 'active');
            }

            if (!gw) return interaction.reply(no('gxNoneActive'));
            if (interaction.user.id !== gw.host_id && !interaction.member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return interaction.reply(no('gxOnlyHost'));
            }

            await interaction.deferReply({ flags: 64 });
            await endGiveawayDb(gw.id, client, db);
            await interaction.editReply({ content: em('ic_ok', '✅') + ' ' + tt('gxEndedOk') });
        }
        else if (sub === 'reroll') {
            const msgId = interaction.options.getString('message_id');
            const gw = db.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(msgId, guildId);
            if (!gw || gw.status !== 'ended') {
                return interaction.reply(no('gxNoneEnded'));
            }
            if (gw.amount > 0) {
                return interaction.reply(no('gxRerollCustom'));
            }
            if (interaction.user.id !== gw.host_id && !interaction.member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return interaction.reply(no('gxOnlyHost'));
            }

            await interaction.deferReply({ flags: 64 });
            // Only winners who haven't claimed are replaced, and nobody already drawn can come back
            const r = await Claims.reroll(client, db, gw);
            await interaction.editReply(r === 'done' ? { content: em('ic_ok', '✅') + ' ' + tt('gxRerollOk') } : no({ claimed: 'gxAllClaimed', nobody: 'gxRerollNobody' }[r] || 'gxRerollFail'));
        }
        else if (sub === 'cancel') {
            const msgId = interaction.options.getString('message_id');
            let gw;
            if (msgId) {
                gw = db.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(msgId, guildId);
            } else {
                gw = db.prepare('SELECT * FROM giveaways WHERE guild_id = ? AND status = ? ORDER BY end_timestamp ASC LIMIT 1').get(guildId, 'active');
            }

            if (!gw) return interaction.reply(no('gxNoneActive'));
            if (interaction.user.id !== gw.host_id && !interaction.member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return interaction.reply(no('gxOnlyHost'));
            }

            await interaction.deferReply({ flags: 64 });

            // the database decides: drawn or cancelled in the same second, never both, and the credits come back once
            if (!db.prepare("UPDATE giveaways SET status = 'cancelled' WHERE id = ? AND status = 'active'").run(gw.id).changes) return interaction.editReply({ content: em('ic_off', '❌') + ' ' + tt('gxNoneActive') });
            if (gw.amount > 0) pay(client, gw.host_id, gw.guild_id, gw.amount);
            
            const channel = await client.channels.fetch(gw.channel_id).catch(() => null);
            const msg = await channel?.messages.fetch(gw.message_id).catch(() => null);
            if (msg) {
                const c = new ContainerBuilder().setAccentColor(0x95a5a6).addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${gw.amount > 0 ? tt('gxCreditsDrop', { n: gw.amount.toLocaleString() }) : gw.prize}\n${tt('gxCancelledCard')}`));
                await msg.edit({ components: [c], flags: MessageFlags.IsComponentsV2, attachments: [] }).catch(() => {});
            }
            _banners.delete(gw.id);

            await interaction.editReply({ content: em('ic_ok', '✅') + ' ' + tt(gw.amount > 0 ? 'gxCancelledRefund' : 'gxCancelledOk') });
        }
        else if (sub === 'start') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });

            const guild = interaction.guild;
            const lang = pickLang(client, guild.id, interaction);
            const t = (k, v) => i18n.t('giveaway.' + k, lang, v);

            const session = {
                prizeType: 'credits',
                amount: 50000,
                prizeName: '',
                durationStr: '2h',
                durationMs: 2 * 60 * 60 * 1000,
                winners: 3,
                channelId: interaction.channel.id,
                minLevel: 0,
                minCredits: 0,
                boosterBonus: false
            };

            // The levels of the members who could enter, read once in the background (a big server takes a few seconds)
            let levels = null;
            const reading = Reach.load(client, db, guild, interaction.user.id).then((r) => { levels = r; });

            // No coloured line: the icon in front of the level says when something needs a look
            const buildDashboard = () => {
                const btn = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style);
                const row = (...b) => ({ row: new ActionRowBuilder().addComponents(b) });
                const pick = (on) => (on ? ButtonStyle.Primary : ButtonStyle.Secondary);
                const credits = session.prizeType === 'credits', num = (n) => n.toLocaleString();

                const prize = !credits ? (session.prizeName || t('gxNeedPrize'))
                    : session.winners > 1 ? t('gxAmountEach', { n: num(session.amount), each: num(Math.floor(session.amount / session.winners)) })
                        : t('gxCreditsPrize', { n: num(session.amount) });
                const lasts = session.durationMs < 60000 ? session.durationStr : require('./welcome-style').fmtDur(session.durationMs, lang);
                const facts = [session.winners === 1 ? t('gxWinnerOne') : t('gxWinnersN', { n: session.winners }), lasts, `<#${session.channelId}>`];

                // Who can enter: a number when the member list is known, else the rule alone
                const n = session.minLevel, r = n > 0 ? Reach.look(levels, n) : null;
                const who = n < 1 ? t('gxEveryone')
                    : !r ? t('gxNeedsLevel', { n }).replace(/[.。]$/, '')
                        : !r.can ? t('gxReachNone', { n })
                            : t(r.few ? 'gxReachFew' : 'gxReach', { n, can: num(r.can), all: num(r.all) });
                const tip = !r?.few ? '' : `\n-# ${r.instead ? t('gxReachTip', { n: r.instead, can: num(r.then) }) : t('gxReachTipAll')}`;
                const last = [btn('gw_toggle_booster', t('gxBoosters').replace(/[.。]$/, ''), pick(session.boosterBonus))];
                if (r?.few) last.unshift(btn(`gw_level_${r.instead}`, r.instead ? t('gxUseLevel', { n: r.instead }) : t('gxNoLevel'), ButtonStyle.Secondary));

                return v2.card(null, [
                    { text: `### ${t('mockSetupTitle')}` },
                    row(btn('gw_type_credits', t('mockCredits'), pick(credits)), btn('gw_type_custom', t('mockCustom'), pick(!credits))),
                    { rule: true },
                    { text: `**${prize}**\n-# ${facts.join(' · ')}` },
                    { rule: true },
                    { text: `${icon(r?.few ? 'warn' : 'users', interaction)} **${who}**${tip}` },
                    row(...last),
                    { rule: true },
                    ...(credits ? [{ text: `-# ${t('mockDisclaimer', { amount: num(session.amount) })}` }] : []),
                    row(btn('gw_edit_all', t('gxEdit'), ButtonStyle.Primary), btn('gw_launch', t('gxLaunch'), ButtonStyle.Success), btn('gw_cancel_setup', t('gxCancel'), ButtonStyle.Secondary)),
                ]);
            };

            await interaction.editReply(buildDashboard());
            const msg = await interaction.fetchReply();

            // 14 minutes: the reply can still be edited (Discord allows 15), so the buttons are greyed out instead of left dead
            const collector = msg.createMessageComponentCollector({ time: 14 * 60 * 1000 });
            collector.on('end', async (_, reason) => {
                if (reason !== 'time') return;
                const now = await interaction.fetchReply().catch(() => null);
                if (now) await interaction.editReply({ components: require('../lib/components').disabledCopy(now) }).catch(() => {});
            });

            collector.on('collect', async (i) => {
                if (i.user.id !== interaction.user.id) {
                    return i.reply({ content: t('gxNotYours'), flags: 64 }).catch(() => {});
                }

                try {
                    if (i.customId === 'gw_cancel_setup') {
                        collector.stop();
                        const c = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(t('gxSetupCancelled')));
                        return await i.update({ components: [c], flags: MessageFlags.IsComponentsV2 });
                    }

                    if (i.customId === 'gw_type_credits') {
                        session.prizeType = 'credits';
                        return await i.update(buildDashboard());
                    }
                    if (i.customId === 'gw_type_custom') {
                        session.prizeType = 'custom';
                        return await i.update(buildDashboard());
                    }

                    // One form for the lot. Each field used to own a button and its own modal, so setting a giveaway up
                    // cost seven round trips; the channel needed an ephemeral menu of its own on top. Everything now
                    // arrives in one submit. The booster question is a real checkbox: it was a text field whose answer
                    // was matched against a hand-written list of words, and anything outside that list quietly meant no.
                    if (i.customId === 'gw_toggle_booster') {
                        session.boosterBonus = !session.boosterBonus;
                        return await i.update(buildDashboard());
                    }

                    // The lower level offered next to the warning
                    if (i.customId.startsWith('gw_level_')) {
                        session.minLevel = Number(i.customId.slice(9)) || 0;
                        return await i.update(buildDashboard());
                    }

                    if (i.customId === 'gw_edit_all') {
                        const credits = session.prizeType === 'credits';
                        const line = (id, value, ph, max) => {
                            const ti = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(true);
                            if (value !== null && value !== undefined && value !== '') ti.setValue(String(value));
                            if (ph) ti.setPlaceholder(ph);
                            if (max) ti.setMaxLength(max);
                            return ti;
                        };
                        // A select inside a modal is required unless told otherwise, and Discord rejects the whole form
                        // when something required allows zero values. Optional is what we want, and the menu opens on the
                        // channel already on the card instead of an empty prompt; clearing it keeps that channel as well.
                        // The default is only set for a channel the menu itself accepts: run from a thread, the card's
                        // channel is of a type absent from the list and Discord would turn the form down.
                        const chanMenu = () => {
                            const m = new ChannelSelectMenuBuilder()
                                .setCustomId('chan')
                                .setPlaceholder(t('gxPickChannel'))
                                .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                                .setRequired(false).setMinValues(0).setMaxValues(1);
                            const here = guild.channels.cache.get(session.channelId);
                            if (here && (here.type === ChannelType.GuildText || here.type === ChannelType.GuildAnnouncement)) m.setDefaultChannels(session.channelId);
                            return m;
                        };
                        const modal = new ModalBuilder().setCustomId(`modal_gw_${i.id}`).setTitle(t('mockSetupTitle').slice(0, 45))
                            .addComponents(
                                new LabelBuilder().setLabel((credits ? t('mockAmount') : t('mockCustom')).slice(0, 45))
                                    .setTextInputComponent(credits ? line('prize', session.amount, '50000') : line('prize', session.prizeName, 'Discord Nitro (1 month)', 100)),
                                new LabelBuilder().setLabel(t('mockDuration').slice(0, 45))
                                    .setTextInputComponent(line('dur', session.durationStr, '2h · 30m · 1d')),
                                new LabelBuilder().setLabel(t('mockWinners').slice(0, 45))
                                    .setTextInputComponent(line('win', session.winners, '1-20')),
                                new LabelBuilder().setLabel(t('mockChannel').slice(0, 45))
                                    .setChannelSelectMenuComponent(chanMenu()),
                                new LabelBuilder().setLabel(t('gxMinLevel').slice(0, 45))
                                    .setTextInputComponent(line('level', session.minLevel)),
                            );
                        // Discord names the offending field inside errors.data, which console.error flattens to [Object];
                        // printed whole here, because a rejected form otherwise only ever says "Invalid Form Body".
                        try { await i.showModal(modal); }
                        catch (e) {
                            console.error('[GIVEAWAY] modal refused by Discord:', JSON.stringify(e?.rawError?.errors ?? e?.rawError ?? e?.message, null, 2));
                            throw e;
                        }
                        const res = await i.awaitModalSubmit({ time: 300000, filter: m => m.user.id === interaction.user.id && m.customId.endsWith(`_${i.id}`) }).catch(() => null);
                        if (!res) return;

                        // Fields that are not text inputs are young in discord.js, so both shapes it may hand back are read.
                        const field = (id) => { try { return res.fields.getField(id); } catch { return null; } };
                        const one = (f) => (Array.isArray(f?.values) ? f.values[0] : (f?.value ?? null));

                        const prize = res.fields.getTextInputValue('prize');
                        const dur = res.fields.getTextInputValue('dur');
                        const win = parseInt(res.fields.getTextInputValue('win'));
                        const lvl = parseInt(res.fields.getTextInputValue('level'));
                        const ms = parseDuration(dur);

                        // Every field that passes is kept and only the failing ones are named. Refusing the whole form would
                        // throw away everything else just typed, because Discord hands nothing back when the modal reopens.
                        // A half-filled card costs nothing here: it is a draft, and nothing is published before Launch.
                        const refused = [];
                        if (credits) {
                            const amount = parseInt(prize);
                            if (!isNaN(amount) && amount >= 100) session.amount = amount; else refused.push(t('gxBadAmount'));
                        } else if (String(prize).trim()) {
                            session.prizeName = String(prize).trim();
                        } else {
                            refused.push(t('gxNeedPrize'));
                        }
                        if (ms) { session.durationStr = dur; session.durationMs = ms; } else refused.push(t('gxBadTime'));
                        if (!isNaN(win) && win >= 1 && win <= 20) session.winners = win; else refused.push(t('gxBadWinners'));
                        // No message of its own for the level, so the field's own wording is shown as the one not taken
                        if (!isNaN(lvl) && lvl >= 0) session.minLevel = lvl; else refused.push(t('gxMinLevel'));
                        const chan = one(field('chan'));
                        if (chan) session.channelId = String(chan);

                        // nearly always read long ago; Discord wants an answer within 3 seconds, so the wait is short
                        await Promise.race([reading, new Promise((ok) => setTimeout(ok, 1500))]);
                        await res.update(buildDashboard());
                        if (refused.length) {
                            const mark = em('ic_off', '❌') + ' ';
                            await res.followUp({ content: mark + refused.join('\n' + mark), flags: 64 }).catch(() => {});
                        }
                        return;
                    }

                    if (i.customId === 'gw_launch') {
                        if (session.prizeType === 'credits') {
                            const have = (client.userDataCache?.get(`${interaction.user.id}:${guild.id}`) || db.prepare('SELECT credits FROM users WHERE id = ? AND guild_id = ?').get(interaction.user.id, guild.id))?.credits || 0;
                            if (have < session.amount) {
                                return await i.reply({ content: `${em('ic_off', '❌')} ${t('noCredits', { have: have.toLocaleString(), need: session.amount.toLocaleString() })}`, flags: 64 });
                            }
                        } else {
                            if (!session.prizeName) {
                                return await i.reply({ content: em('ic_off', '❌') + ' ' + t('gxNeedPrize'), flags: 64 });
                            }
                        }

                        const targetChannel = guild.channels.cache.get(session.channelId);
                        if (!targetChannel) {
                            return await i.reply({ content: em('ic_off', '❌') + ' ' + t('gxChannelGone'), flags: 64 });
                        }
                        
                        await i.deferUpdate();
                        collector.stop();

                        if (session.prizeType === 'credits') {
                            const paid = charge(client, interaction.user.id, guild.id, session.amount);
                            if (!paid.ok) return await i.editReply({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${em('ic_off', '❌')} ${t('noCredits', { have: (paid.previous || 0).toLocaleString(), need: session.amount.toLocaleString() })}`))], flags: MessageFlags.IsComponentsV2 });
                        }

                        await startGiveaway({
                            client, db,
                            hostId: interaction.user.id,
                            hostName: interaction.user.username,
                            guildId: guild.id,
                            channel: targetChannel,
                            amount: session.prizeType === 'credits' ? session.amount : 0,
                            prizeName: session.prizeType === 'custom' ? session.prizeName : '',
                            winners: session.winners,
                            duration: session.durationMs,
                            minLevel: session.minLevel,
                            minCredits: session.minCredits,
                            boosterBonus: session.boosterBonus
                        });

                        const c = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(em('ic_ok', '✅') + ' ' + t('gxLaunched')));
                        await i.editReply({ components: [c], flags: MessageFlags.IsComponentsV2 });
                    }
                } catch (err) {
                    console.error('[DASHBOARD ERROR]', err);
                    if (!i.replied && !i.deferred) await i.reply({ content: i18n.t('genericError', lang), flags: 64 }).catch(() => {});
                }
            });
        }
    },
};
