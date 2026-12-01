const path = require('path');
const fs = require('fs');
const { SlashCommandBuilder } = require('discord.js');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };

const BG_DIR = path.join(__dirname, '../assets/backgrounds');
// The 5 ready-made anime backgrounds were removed (art ARCHON doesn't own). Without an image of their own, members get
// ARCHON's background (plugins/profile.js, drawArchonBackground). Anyone who had picked a preset falls back to it.

const RESPONSES = {
    saved: [
        em('ic_ok', '✅') + ' Looking sharp! Background saved — run `.profile` to see it.',
        '🎨 Done! Your profile just got an upgrade. Try `.profile`.',
        '💾 Saved. Run `.profile` and see the magic.',
        em('ic_ok', '✅') + ' Background locked in. `.profile` to preview.',
    ],
    presetGone: [
        'The ready-made backgrounds are gone: your card now uses the ARCHON background by default. Attach your own image to change it, or `.setbg reset`.',
    ],
    reset: [
        '🔄 Background cleared — back to your default.',
        em('ic_ok', '✅') + ' Reset done. Your profile is back to its original look.',
    ],
    noInput: [
        '📎 Send an image with this command to set it as your background.',
        '🖼️ Attach an image to use it as your background. Back to the ARCHON background anytime with `.setbg reset`.',
    ],
    failed: [
        em('ic_off', em('ic_off', '❌')) + ' Could not save that image — make sure it\'s a valid jpg, png, or webp.',
        em('ic_warn', em('ic_warn', '⚠️')) + ' Something went wrong grabbing that image. Try again with another image.',
    ],
    badUrl: [
        em('ic_off', em('ic_off', '❌')) + ' That doesn\'t look like a valid image URL.',
        em('ic_warn', em('ic_warn', '⚠️')) + ' Couldn\'t read that URL. Attach the image directly instead.',
    ],
};

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

async function downloadToFile(url, dest) {
    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; ARCHON-Bot/2.0)',
            'Accept': 'image/*,*/*'
        }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) throw new Error(`Not an image: ${ct}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 1000) throw new Error('File too small — likely not a valid image');
    fs.writeFileSync(dest, buffer);
    return dest;
}

function getUserBgPath(userId, guildId) {
    const dir = path.join(BG_DIR, 'users', guildId);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${userId}.jpg`);
}

function clearOldBg(userId, guildId) {
    const dest = getUserBgPath(userId, guildId);
    if (fs.existsSync(dest)) {
        try { fs.unlinkSync(dest); } catch(e) {}
    }
}

function saveBgToDB(db, userId, guildId, bgPath) {
    // Try UPDATE first, then INSERT OR IGNORE as fallback
    const updated = db.prepare(
        'UPDATE users SET profile_bg = ? WHERE id = ? AND guild_id = ?'
    ).run(bgPath, userId, guildId);
    if (updated.changes === 0) {
        // User row doesn't exist — insert minimal row
        db.prepare(
            'INSERT OR IGNORE INTO users (id, guild_id, username, xp, credits, level, profile_bg) VALUES (?, ?, ?, 0, 0, 1, ?)'
        ).run(userId, guildId, userId, bgPath);
    }
}

async function handleSetBg(client, message, args, db) {
    try {
        const guildId = message.guild?.id || 'DM';
        const userId = message.author.id;
        const attachment = message.attachments?.first();
        const urlArg = args[0]?.trim();

        // No input at all
        if (!attachment && !urlArg) {
            return message.reply(pick(RESPONSES.noInput)).catch(() => {});
        }

        // Reset
        if (urlArg === 'reset') {
            clearOldBg(userId, guildId);
            saveBgToDB(db, userId, guildId, null);
            return message.reply(pick(RESPONSES.reset)).catch(() => {});
        }

        // The old preset numbers (1-5): those backgrounds are gone
        if (urlArg && /^[1-5]$/.test(urlArg)) return message.reply(pick(RESPONSES.presetGone)).catch(() => {});

        // Custom image — attachment takes priority over URL arg
        let srcUrl = null;
        if (attachment) {
            // Validate it's an image
            const ct = attachment.contentType || '';
            if (!ct.startsWith('image/') && !attachment.name?.match(/\.(jpg|jpeg|png|webp|gif)$/i)) {
                return message.reply(pick(RESPONSES.badUrl)).catch(() => {});
            }
            srcUrl = attachment.url;
        } else if (urlArg?.startsWith('http')) {
            srcUrl = urlArg;
        } else {
            return message.reply(pick(RESPONSES.badUrl)).catch(() => {});
        }

        await message.react('⏳').catch(() => {});

        // Clear old file first
        clearOldBg(userId, guildId);

        const dest = getUserBgPath(userId, guildId);
        await downloadToFile(srcUrl, dest);

        saveBgToDB(db, userId, guildId, dest);

        await message.reply(pick(RESPONSES.saved)).catch(() => {});
    } catch(err) {
        console.error('[SETBG]', err.message);
        message.reply(pick(RESPONSES.failed)).catch(() => {});
    }
}

module.exports = {
    name: 'setbg',
    aliases: ['profilebg', 'setbackground', 'bg'],
    description: '🖼️ Set your profile card background image.',
    category: 'PROFILE',
    usage: '.setbg + attach an image, or .setbg reset',
    cooldown: 10000,
    data: new SlashCommandBuilder()
        .setName('setbg')
        .setDescription('Set your profile card background image')
        .addStringOption(opt =>
            opt.setName('reset')
                .setDescription('Type reset to go back to the ARCHON background')
                .setRequired(false))
        .addAttachmentOption(opt =>
            opt.setName('image')
                .setDescription('Upload a custom image (jpg, png, webp)')
                .setRequired(false)),


    run: async (client, message, args, db) => {
        await handleSetBg(client, message, args, db);
    },

    execute: async (interaction, client) => {
        try {
            const guildId = interaction.guild?.id || 'DM';
            const userId = interaction.user.id;
            const db = client.db;
            // the option is named "reset" (it used to be read as "action", so /setbg reset never worked)
            const action = String(interaction.options.getString('reset') || '').trim().toLowerCase();
            const attachment = interaction.options.getAttachment('image');

            await interaction.deferReply({ flags: 64 });

            // Reset
            if (action === 'reset') {
                clearOldBg(userId, guildId);
                saveBgToDB(db, userId, guildId, null);
                return interaction.editReply(pick(RESPONSES.reset));
            }

            // Custom attachment
            if (attachment) {
                const ct = attachment.contentType || '';
                if (!ct.startsWith('image/')) {
                    return interaction.editReply(pick(RESPONSES.badUrl));
                }
                clearOldBg(userId, guildId);
                const dest = getUserBgPath(userId, guildId);
                await downloadToFile(attachment.url, dest);
                saveBgToDB(db, userId, guildId, dest);
                return interaction.editReply(pick(RESPONSES.saved));
            }

            // Nothing provided
            return interaction.editReply(pick(RESPONSES.noInput));
        } catch(err) {
            console.error('[SETBG SLASH]', err);
            interaction.editReply(pick(RESPONSES.failed)).catch(() => {});
        }
    }
};
