const { SlashCommandBuilder, ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, SeparatorBuilder, SeparatorSpacingSize, MessageFlags } = require('discord.js');
const { resolveEmoji } = require('../lib/emoji-resolver');
const { t } = require('../lib/i18n');
const { rankForLevel } = require('../lib/games/progress');
const { icon } = require('../lib/ui/icons');

function calculateLevel(xp) { return Math.floor(0.1 * Math.sqrt(xp || 0)) + 1; }

function getRank(level) { return rankForLevel(level); }   // the one rank ladder

function getSortType(raw, lang) {
    const valid = ['xp','credits','messages','msg','streak','daily','wins','games','voice','vocal','vc'];
    const type = valid.includes(raw) ? raw : 'xp';
    let orderCol = 'xp';
    if (type === 'credits') orderCol = 'credits';
    else if (['messages','msg'].includes(type)) orderCol = 'total_messages';
    else if (['streak','daily'].includes(type)) orderCol = 'streak_days';
    else if (['wins','games'].includes(type))   orderCol = 'games_won';
    else if (['voice','vocal','vc'].includes(type)) orderCol = 'voice_minutes';
    
    const tKey = { xp: 'xp', credits: 'credits', messages: 'messages', msg: 'messages', streak: 'streak', daily: 'streak', wins: 'wins', games: 'wins', voice: 'voice', vocal: 'voice', vc: 'voice' }[type];
    return { orderCol, tKey };
}

async function getLeaderboardData(db, guildId, orderCol, userId, lang) {
    // One filter for the three queries below. The voice board leaves out players who never spoke, so the rank
    // and the total have to leave them out too: otherwise a player reads "#4 / 250" on a board where only ten
    // of those 250 ever joined a channel.
    const filter = orderCol === 'voice_minutes' ? ' AND voice_minutes > 0' : '';

    const entries = db.prepare(
        `SELECT id, username, avatar, xp, credits, level, total_messages, streak_days, games_won, voice_minutes
         FROM users WHERE guild_id = ?${filter} ORDER BY ${orderCol} DESC LIMIT 10`
    ).all(guildId);

    if (!entries.length) return null;

    const stats = db.prepare(
        `SELECT COUNT(*) as count, AVG(level) as avg_level FROM users WHERE guild_id = ?${filter}`
    ).get(guildId);

    // The reader's rank as a count, not as a list: how many players of this board stand above their figure.
    // The old version read every id of the server, sorted, then searched the array in JS for one number.
    const me = db.prepare(
        `SELECT ${orderCol} AS v FROM users WHERE guild_id = ? AND id = ?${filter}`
    ).get(guildId, userId);

    let userRank = t('leaderboard.notRanked', lang);
    if (me) {
        const ahead = db.prepare(
            `SELECT COUNT(*) as c FROM users WHERE guild_id = ?${filter} AND ${orderCol} > ?`
        ).get(guildId, me.v).c;
        userRank = `#${ahead + 1} / ${stats.count}`;   // players on the same figure share a rank
    }

    return { entries, stats, userRank, viewerId: userId };
}

// The number the board is sorted by, and how it reads on a row. Showing XP on a voice board would rank
// players by one figure and show them another.
const METRIC_FIELD = { xp: 'xp', credits: 'credits', messages: 'total_messages', streak: 'streak_days', wins: 'games_won', voice: 'voice_minutes' };
function metricOf(entry, tKey) { return Number(entry?.[METRIC_FIELD[tKey] || 'xp']) || 0; }
function metricText(value, tKey) {
    if (tKey === 'voice') return `${Math.floor(value / 60)}h${String(value % 60).padStart(2, '0')}`;
    return value.toLocaleString();
}

// A bar was tried here, in blocks and then in rules. Discord has no way to draw one: a row of characters
// either takes the width the figure needs, or shrinks until filled and empty look alike, which is what
// happened — three rows at 100%, 62% and 10% came out identical. The figures carry the gap on their own.

// Discord serves six default avatars, picked from the account's own id. BigInt because a snowflake is a
// 64-bit number: read as a JS number it loses its lowest digits, which are exactly the ones this uses.
function defaultAvatarIndex(id) {
    try { return Number((BigInt(id) >> 22n) % 6n); } catch { return 0; }
}

// Names come from Discord: backticks would break out of the code block the lower rows are drawn in
const plain = (name, max) => {
    const clean = String(name || 'Unknown').replace(/[`\r\n]/g, '').trim() || 'Unknown';
    return clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
};

function buildV2Card(data, guildName, tKey, lang, context) {
    const { entries, stats, userRank, viewerId } = data;
    
    const typeLabel = t(`leaderboard.types.${tKey}`, lang);
    const titleEmoji = resolveEmoji('trophy', context) || '🏆';

    const container = new ContainerBuilder()
        .setAccentColor(0x00f0ff)
        .addTextDisplayComponents(
            // The server's name alone: adding the word "leaderboard" pushed the heading onto a third line on a
            // phone, and the trophy with the sort line below already says what the card is.
            new TextDisplayBuilder().setContent(`## ${titleEmoji} ${guildName}`)
        )
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`-# ${t('leaderboard.sortedBy', lang, { type: typeLabel })}`)
        )
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    // Only the top three carry an avatar. Ten identical rows gave the eye nothing to rank, and each one cost
    // three components (section + text + thumbnail): with ten players the card sat at about 34 of Discord's 40,
    // which is why the spacers between rows had to go. The podium plus one block for the rest costs about 15.
    for (let i = 0; i < Math.min(3, entries.length); i++) {
        const entry = entries[i];
        const level = calculateLevel(entry.xp);   // from XP, like /profile (the saved level can lag)
        const rankName = t(`gameui.ranks.${getRank(level).key}`, lang);

        let medal = `**${i + 1}.**`;
        if (i === 0) medal = resolveEmoji('crown', context) || '🥇';
        if (i === 1) medal = icon('medal', context);    // silver ic_medal, else 🥈
        if (i === 2) medal = icon('medal2', context);   // bronze ic_medal_2, else 🥉

        // Better Avatar Fetching (Cache first, then CDN)
        // A snowflake is past what a JS number holds exactly, so parseInt landed on an arbitrary remainder.
        // Discord's own formula for an account with no custom avatar is (id >> 22) % 6, on the whole id.
        let avatarUrl = `https://cdn.discordapp.com/embed/avatars/${defaultAvatarIndex(entry.id)}.png`;
        const cachedUser = context?.client?.users?.cache?.get(entry.id);
        if (cachedUser) {
            avatarUrl = cachedUser.displayAvatarURL({ extension: 'png', size: 128 });
        } else if (entry.avatar) {
            avatarUrl = `https://cdn.discordapp.com/avatars/${entry.id}/${entry.avatar}.png?size=128`;
        }

        const value = metricOf(entry, tKey);
        const credits = Number(entry.credits) || 0;
        // the credits only earn their place when the player has any: nine zeroes in a column say nothing
        const coins = (tKey !== 'credits' && credits > 0)
            ? ` · ${resolveEmoji('coins', context) || '🪙'} ${credits >= 1000 ? `${(credits / 1000).toFixed(1)}k` : credits}`
            : '';

        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(
                    `### ${medal} **${plain(entry.username, 24)}**\n**${metricText(value, tKey)}**\n-# ${rankName} · ${t('leaderboard.levelShort', lang, { level })}${coins}`
                ))
                .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl))
        );
    }

    // Places four and down: one code block, so the columns line up on a phone and on a desktop alike.
    // The reader's own row is marked with an arrow, since bold does nothing inside a code block.
    if (entries.length > 3) {
        const rest = entries.slice(3).map((entry, k) => {
            const n = String(k + 4).padStart(2, ' ');
            const mark = String(entry.id) === String(viewerId) ? '›' : ' ';
            const value = metricText(metricOf(entry, tKey), tKey);
            return `${mark}${n}. ${plain(entry.username, 18).padEnd(19, ' ')}${value.padStart(7, ' ')}`;
        }).join('\n');

        container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`\`\`\`\n${rest}\n\`\`\``));
    }

    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    
    const footerText = t('leaderboard.footer', lang, {
        rank: userRank,
        count: stats.count,
        avg: (stats.avg_level || 0).toFixed(1)
    });
    
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footerText}`));

    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

module.exports = {
    name: 'leaderboard',
    aliases: ['lb', 'top', 'classement', 'rich', 'richest', 'winners', 'gainers'],
    description: '🏆 See who is dominating the server.',
    category: 'LEVELING',
    usage: '.leaderboard [xp|credits|messages|streak|wins|voice]',
    cooldown: 8000,

    data: new SlashCommandBuilder().setName('leaderboard').setDescription('🏆 See who is dominating the server.')
        .addStringOption(o => o.setName('type').setDescription('Sort by').setRequired(false)
            .addChoices(
                { name: 'XP',          value: 'xp'       },
                { name: 'Credits',     value: 'credits'  },
                { name: 'Messages',    value: 'messages' },
                { name: 'Daily Streak',value: 'streak'   },
                { name: 'Games Won',   value: 'wins'     },
                { name: 'Voice time',  value: 'voice'    }
            )),

    run: async (client, message, args, db, serverSettings, usedCommand, lang) => {
        try {
            if (!message.guild) return message.reply(`${resolveEmoji('error', message)} Server only.`).catch(() => {});

            const { orderCol, tKey } = getSortType((args[0] || 'xp').toLowerCase(), lang);
            const guildName = message.guild.name?.toUpperCase() || 'ARCHON CG-223';

            const data = await getLeaderboardData(db, message.guild.id, orderCol, message.author.id, lang);
            
            if (!data) return message.reply(t('leaderboard.empty', lang)).catch(() => {});

            const card = buildV2Card(data, guildName, tKey, lang, message);
            await message.reply(card).catch(() => {});

        } catch(err) {
            console.error('[LEADERBOARD]', err);
            message.reply(`${resolveEmoji('error', message)} ${t('leaderboard.error', lang)}`).catch(() => {});
        }
    },

    execute: async (interaction, client) => {
        try {
            const lang = typeof client.detectLanguage === 'function' ? client.detectLanguage('leaderboard', interaction.guildId, interaction) : 'en';
            const { orderCol, tKey } = getSortType((interaction.options.getString('type') || 'xp').toLowerCase(), lang);
            const guildName = interaction.guild?.name?.toUpperCase() || 'ARCHON CG-223';

            const data = await getLeaderboardData(client.db, interaction.guild?.id, orderCol, interaction.user.id, lang);
            
            if (!data) return interaction.reply({ content: t('leaderboard.empty', lang), flags: MessageFlags.Ephemeral });

            const card = buildV2Card(data, guildName, tKey, lang, interaction);
            await interaction.reply(card);

        } catch(err) {
            console.error('[LEADERBOARD SLASH]', err);
            const lang = typeof client.detectLanguage === 'function' ? client.detectLanguage('leaderboard', interaction.guildId, interaction) : 'en';
            const errorMsg = { content: `${resolveEmoji('error', interaction)} ${t('leaderboard.error', lang)}`, flags: MessageFlags.Ephemeral };
            if (interaction.deferred || interaction.replied) await interaction.editReply(errorMsg).catch(() => {});
            else await interaction.reply(errorMsg).catch(() => {});
        }
    }
};

// The same card for other plugins (the Leaderboard button of /credit): null when the server has nobody ranked yet
module.exports.cardFor = async (client, guild, userId, type, lang, context) => {
    const { orderCol, tKey } = getSortType(type, lang);
    const data = await getLeaderboardData(client.db, guild.id, orderCol, userId, lang);
    return data ? buildV2Card(data, guild.name?.toUpperCase() || 'ARCHON CG-223', tKey, lang, context) : null;
};
