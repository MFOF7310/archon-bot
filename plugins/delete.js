// .dlt — remove one message: reply to it, or give its ID.
// A number or a member goes to .clear, so both commands follow the same rules (pinned messages stay, same permission for
// everyone, one line in the sanctions history). Before, ".dlt <ID>" always answered "a number between 1 and 100".
const M = require('../lib/mod-core');
const { t } = require('../lib/i18n');
const { icon } = require('../lib/ui/icons');

module.exports = {
    name: 'dlt',
    aliases: ['delete', 'remove', 'erase', 'supprimer'],
    description: 'Delete one message (reply to it), or the last ones',
    category: 'MODERATION',
    cooldown: 3000,
    usage: '.dlt [message ID / 10 / @member], or reply to a message with .dlt',
    examples: ['.dlt', '.dlt 10', '.dlt @member'],

    run: async (client, message, args, db, serverSettings) => {
        const lang = M.langFor(client, message);
        if (!message.guild) return message.reply({ content: t('server_only', lang) }).catch(() => {});
        // what ARCHON answers here leaves by itself, like the message it was about
        const say = async (content, seconds = 6) => {
            const sent = await message.channel.send({ content, allowedMentions: { parse: [] } }).catch(() => null);
            if (sent) setTimeout(() => Promise.resolve(sent.delete?.()).catch(() => {}), seconds * 1000);
        };

        const no = require('../lib/access').deny(message.member, 'messages', lang);
        if (no) return say(no);

        // What is typed wins over the reply. The member is read from the text, never from message.mentions: a reply
        // mentions its author there too, and ".dlt" on one message used to delete ten of that member's messages
        const number = args.some((a) => /^\d{1,16}$/.test(a)), member = args.some((a) => /^<@!?\d+>$/.test(a));
        const id = number || member ? null : args.find((a) => /^\d{17,20}$/.test(a)) || message.reference?.messageId;
        if (!id) {
            if (number || member) return require('./clear').run(client, message, number ? args : [...args, '10']);
            await message.delete().catch(() => {});
            return say(`${icon('clear', message)} ${t('delete.help', lang, { cmd: `${serverSettings?.prefix || '.'}dlt` })}`, 15);
        }

        const target = await message.channel.messages.fetch(id).catch(() => null);
        if (!target) { await message.delete().catch(() => {}); return say(`${icon('search', message)} ${t('delete.notFound', lang)}`); }
        try { await target.delete(); } catch (e) {
            console.error('[DLT]', e.message);
            return say(require('../lib/botPerms').explainError(e, message, 'clear', lang) || `${icon('warn', message)} ${t('delete.failed', lang)}`);
        }
        await message.delete().catch(() => {});
        await say(`${icon('round_ok', message)} **${t('delete.done', lang)}**`, 3);
        await M.toModLog(message.guild, client.db, M.card({
            look: 'clear', title: t('delete.done', lang), ctx: message,
            lines: [
                [M.T('l_channel', lang), `<#${message.channel.id}>`],
                [M.T('l_from', lang), `<@${target.author.id}>`],
                [M.T('l_moderator', lang), `<@${message.author.id}>`],
            ],
        }));
    },
};
