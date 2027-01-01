const { SlashCommandBuilder } = require('discord.js');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const { getQueue, ARCHON } = require('./music.js');
const { t } = require('../lib/i18n');
const { pickLang } = require('../lib/pick-lang');
const mention = require('../lib/mentions');
const v2 = require('../lib/games/v2');

const quiet = (client, lang) => t('music.not_playing', lang, { cmd_play: mention(client, 'music', 'play') });
const state = (q, lang) => t(q.loop ? 'music.loop_on' : 'music.loop_off', lang, { emoji: em('mc_loop', '🔁') });

module.exports = {
    name: 'loop',
    aliases: ['repeat', 'boucle'],
    description: '🔁 Toggle loop mode',
    category: 'MUSIC',
    cooldown: 2000,
    data: new SlashCommandBuilder()
        .setName('loop')
        .setDescription('🔁 Toggle loop mode for the current track'),

    run: async (client, message) => {
        const q = getQueue(message.guild?.id), lang = pickLang(client, message.guild?.id, message);
        if (!q) return message.reply(quiet(client, lang)).catch(() => {});
        q.loop = !q.loop;
        await message.reply(state(q, lang)).catch(() => {});
    },

    execute: async (interaction) => {
        const q = getQueue(interaction.guild?.id), lang = pickLang(interaction.client, interaction.guildId, interaction);
        if (!q) return interaction.reply({ content: quiet(interaction.client, lang), flags: 64 });
        q.loop = !q.loop;   // the player replays the track by itself (plugins/music.js): adding it to the queue too played it twice
        await interaction.reply(v2.card(q.loop ? ARCHON.green : ARCHON.orange, [{ text: state(q, lang) }]));
    },
};
