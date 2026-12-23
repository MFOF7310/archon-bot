// .broadcast — the owner's announcements to the servers ARCHON is in (lib/broadcast-ai.js). Everything is previewed first.
//   .broadcast <text> [image URL]   the AI turns the text into a French and an English card
//   .broadcast notes                the latest release notes, only to the servers that didn't get them
const { t } = require('../lib/i18n');

module.exports = {
    name: 'broadcast',
    aliases: ['announce', 'global', 'transmit', 'diffusion', 'annonce'],
    description: '📢 Send an announcement or the update notes to the servers, after a preview.',
    category: 'OWNER',
    cooldown: 10000,
    usage: '.broadcast <text> [image URL] | .broadcast notes',
    examples: ['.broadcast We will be offline for an hour on Sunday.', '.broadcast notes'],

    run: async (client, message, args, database, serverSettings, usedCommand, lang) => {
        if (!lang) lang = require('../lib/pick-lang').pickLang(client, message?.guild?.id, message, message?.author?.id);
        if (message.author.id !== process.env.OWNER_ID) return message.reply({ content: t('broadcast.restricted', lang) });
        const B = require('../lib/broadcast-ai');
        return args.length === 1 && /^notes?$/i.test(args[0]) ? B.runNotes(client, message, lang) : B.run(client, message, args, lang);
    },
};
