'use strict';
// ═══════════════════════════════════════════════════════════
// SERVER AUDIT — what ARCHON notices on its own, read only (nothing here changes the server)
//   roles(guild, s)        → the roles with real power (whatever their name), the risky permissions on @everyone,
//                            and the moderators who can't see the moderation log
//   foundChannel(guild, key) → an existing channel whose name fits a setting that isn't set yet
//                            ("J'ai trouvé #logs"), read the way a person reads it, styled letters included
//   matching(guild, key)     → all of them, top to bottom. Only channels ARCHON is in: since 16 November 2026 Discord
//                            names every other one "___hidden___" for a bot, so no name can be read there
// Used by lib/setup-checklist.js, so /setup and ARCHON say the same thing.
// ═══════════════════════════════════════════════════════════
const { PermissionFlagsBits: P, ChannelType } = require('discord.js');

// Powers that make a role "staff", whatever the role is called
const STAFF_POWERS = ['Administrator', 'ManageGuild', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages'];
// Powers @everyone should never have
const EVERYONE_RISKS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'BanMembers', 'KickMembers',
    'ManageMessages', 'MentionEveryone', 'ManageWebhooks'];
// The names used by lib/canPost localize()
const PRETTY = { Administrator: 'Administrator', ManageGuild: 'Manage Server', ManageRoles: 'Manage Roles', ManageChannels: 'Manage Channels',
    BanMembers: 'Ban Members', KickMembers: 'Kick Members', ModerateMembers: 'Timeout Members', ManageMessages: 'Manage Messages',
    MentionEveryone: 'Mention Everyone', ManageWebhooks: 'Manage Webhooks' };

const has = (perms, name) => { try { return !!perms?.has?.(P[name], false); } catch { return false; } };

function roles(guild, s = {}) {
    const all = [...(guild.roles?.cache?.values?.() || [])].filter((r) => r.id !== guild.id && !r.managed);
    const staff = all.filter((r) => STAFF_POWERS.some((p) => has(r.permissions, p)))
        .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
        .map((r) => ({ id: r.id, name: r.name, admin: has(r.permissions, 'Administrator') }));
    const everyone = guild.roles?.everyone;
    const everyoneRisks = everyone ? EVERYONE_RISKS.filter((p) => has(everyone.permissions, p)).map((p) => PRETTY[p]) : [];
    // moderators (not admins: they see everything) who can't open the moderation log
    let blindLog = [];
    const logId = s.mod_log_channel || null;
    const logCh = logId ? guild.channels?.cache?.get(String(logId)) : null;
    if (logCh?.permissionsFor) {
        blindLog = staff.filter((r) => !r.admin).filter((r) => {
            try { return !logCh.permissionsFor(r.id)?.has(P.ViewChannel); } catch { return false; }
        });
    }
    return { staff, everyoneRisks, blindLog, logId: logCh ? logCh.id : null };
}

// ── channel names read like a person reads them ──
const SMALL_CAPS = { 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l',
    'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ǫ': 'q', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z' };
function readableName(name) {
    let out = '';
    for (const chr of String(name || '').normalize('NFKC')) {
        const cp = chr.codePointAt(0);
        if (SMALL_CAPS[chr]) out += SMALL_CAPS[chr];
        else if (cp >= 0x1F170 && cp <= 0x1F189) out += String.fromCharCode(97 + cp - 0x1F170);
        else if (cp >= 0x1F150 && cp <= 0x1F169) out += String.fromCharCode(97 + cp - 0x1F150);
        else if (cp >= 0x1F1E6 && cp <= 0x1F1FF) out += String.fromCharCode(97 + cp - 0x1F1E6);
        else out += chr;
    }
    return out.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// False for a channel ARCHON isn't in: Discord sends "___hidden___" in place of its name
const nameKnown = (c) => !!c?.name && !/^_+hidden_+$/i.test(c.name);

// What a channel for each setting is usually called (several languages)
const HINTS = {
    rules: /(rule|regle|reglement|guideline|info|规则|قوانين|قواعد)/,
    welcome: /(welcome|bienvenue|accueil|arrive|hello|欢迎|ترحيب)/,
    // "logs", "mod-log", "serverlogs"… but not #changelog, #blog, #catalog or #login
    modlog: /(?<!(?:change|update|patch|dev) ?|cata|dia|back|pro|epi|b|v)logs?(?![a-z])|journal|audit|sanction|日志|سجل/,
    general: /(general|chat|discussion|lounge|main)/,
    goodbye: /(goodbye|bye|aurevoir|depart|leave|再见|وداع)/,
    levelup: /(level|niveau|rank|xp)/,
    updates: /(update|nouveaut|annonc|announc|news|changelog)/,
    daily: /(daily|quotidien|claim)/,
};
// The logs name members and quote deleted messages: only a channel hidden from @everyone fits them
const FITS = { modlog: (guild, c) => !require('./canPost').isPublic(guild, c) };
function matching(guild, key, fits = FITS[key]) {
    const re = HINTS[key];
    if (!re) return [];
    return [...(guild.channels?.cache?.values?.() || [])]
        .filter((c) => (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) && re.test(readableName(c.name)) && (!fits || fits(guild, c)))
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
}
const foundChannel = (guild, key) => matching(guild, key)[0]?.id || null;

module.exports = { roles, foundChannel, matching, readableName, nameKnown, STAFF_POWERS };
