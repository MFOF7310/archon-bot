// ═══════════════════════════════════════════════════════
// ARCHON CG-223 — .leaveserver (owner only, prefix only)
// Takes ARCHON out of one named server, when its own owner is not going to do it and Discord will not let
// Moussa do it either: a member with Administrator still cannot remove a bot whose role sits above their own,
// and the Integrations page greys out the same option for the same reason. Only the server owner escapes it.
//
// This is not a power inside somebody's server — it does not moderate, read or change anything there. It
// stops providing a service, which is the bot owner's to decide.
//
// Deliberately prefix-only: ARCHON is near Discord's 100 global slash command limit, and this is used once
// in a blue moon. Confirmation is typed rather than clicked, so no component routing is needed in index.js:
//   .leaveserver <id>           → shows which server that is and asks
//   .leaveserver <id> confirm   → leaves it
// The home server and anything in GHOST_KEEP are refused, same as /ghostclean.
// Leaving fires GuildDelete, so the departure is recorded by the handler there like any other.
// ═══════════════════════════════════════════════════════
const isOwner = (id) => id === process.env.OWNER_ID;

const protectedIds = () => new Set(
    [process.env.GUILD_ID, ...String(process.env.GHOST_KEEP || '').split(',')]
        .map((s) => String(s || '').trim()).filter(Boolean)
);

module.exports = {
    name: 'leaveserver',
    aliases: ['partirserveur', 'quitserver'],
    description: 'Take ARCHON out of one server (owner only).',
    category: 'OWNER',
    usage: '.leaveserver <server id> [confirm]',
    cooldown: 3000,

    run: async (client, message, args) => {
        if (!isOwner(message.author.id)) return;

        const id = String(args[0] || '').trim();
        const say = async (text) => {
            // in DMs, so the name of another server is not read out in a public channel
            const sent = await message.author.send(text).catch(() => null);
            if (sent) message.react('📬').catch(() => {});
            else message.reply(text).catch(() => {});
        };

        if (!/^\d{17,20}$/.test(id)) {
            return say('Give me the server id: `.leaveserver 123456789012345678`\nLong-press the server in Discord → Copy Server ID (Developer Mode on).');
        }

        const guild = client.guilds.cache.get(id);
        if (!guild) return say(`I am not in a server with the id \`${id}\`.`);
        if (protectedIds().has(id)) return say(`\`${guild.name}\` is protected (home server or GHOST_KEEP). I am leaving that one alone.`);

        const members = guild.memberCount ?? '?';
        if (String(args[1] || '').toLowerCase() !== 'confirm') {
            return say(`Leave **${guild.name}** — ${members} members, id \`${id}\`?\n\nIf that is the right one, send:\n\`.leaveserver ${id} confirm\``);
        }

        try {
            await guild.leave();
            console.log(`[LEAVESERVER] left ${guild.name} (${id}) at the owner's request`);
            await say(`Done. ARCHON has left **${guild.name}**.\n\nIt can be invited back by anyone there who has Manage Server, so if you want it kept out, revoke the authorization from that server's Integrations page — which its own owner has to do.`);
        } catch (e) {
            console.error('[LEAVESERVER]', e.message);
            await say(`Could not leave **${guild.name}**: ${e.message}`);
        }
    },
};
