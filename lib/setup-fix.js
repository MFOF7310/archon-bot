'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// SETUP FIX — the two repairs /setup can make in one tap. Both only add permissions, never remove any.
//   access(client, guild)  ARCHON's own access: for every channel the checklist marks "ARCHON can't post there",
//                          one overwrite for ARCHON alone in that channel, allowing exactly what the feature
//                          needs. A member overwrite wins over every role deny, so this is what unblocks it.
//                          Nothing members see changes: the overwrite names ARCHON, not a role.
//                          A channel ARCHON cannot SEE is left out: Discord answers Missing Access to every edit of
//                          a channel you can't view, so no button can open that door — only a human can.
//   modLog(client, guild)  the moderators the audit found blind to the moderation log: View Channel and Read Message
//                          History for each of those roles on that channel. They read the log; they still don't write.
// Both return { fixed, failed, missing } — failed carries a reason key (lang/<l>/setup.json, check.fix_why_*):
//   guild     the permission is missing on ARCHON's own role, so no overwrite can help
//   managePerms  ARCHON may not edit that channel's permissions (Manage Roles)
//   cantSee   ARCHON can't see the channel at all, so Discord refuses every edit to it
//   refused   Discord refused the change
//   still     the overwrite went through and the channel is still blocked (a category or a thread above it)
// ═══════════════════════════════════════════════════════════════════════════
const { PermissionFlagsBits: P } = require('discord.js');
const canPost = require('./canPost');
const audit = require('./server-audit');

// bit → the name discord.js wants in a permission overwrite ({ ViewChannel: true })
const OW_NAME = new Map(Object.entries(P).map(([name, bit]) => [bit, name]));
const REASON = 'ARCHON setup: one-tap fix asked for by an admin';

const needsOf = (feature) => (feature === 'see' ? [canPost.PERMS.view] : canPost.neededFor(feature));
const isThread = (ch) => (typeof ch?.isThread === 'function' ? ch.isThread() : [10, 11, 12].includes(ch?.type));
const mayEditPerms = (guild, ch) => { try { return !!ch?.permissionsFor?.(guild.members.me)?.has(P.ManageRoles); } catch { return false; } };

// What the checklist found broken and this file can repair: a channel that is set, still there, and that ARCHON can
// see but not use. 'private' (ARCHON can't see it) is NOT here on purpose — see the header.
function broken(client, guild) {
    let items = [];
    try { items = require('./setup-checklist').compute(client, guild).items; } catch (e) { console.error('[FIX] checklist:', e.message); return []; }
    return items
        .filter((i) => i.problem === 'perm' && i.detail && i.feature)
        .map((i) => ({ key: i.key, channel: guild.channels.cache.get(String(i.detail)), feature: i.feature }))
        .filter((i) => !!i.channel);
}

async function access(client, guild) {
    const me = guild.members.me;
    const fixed = [];
    const failed = [];
    const missing = new Set();
    for (const { key, channel, feature } of broken(client, guild)) {
        const needed = needsOf(feature);
        const before = canPost.diagnose(guild, channel, me, needed);
        if (before.ok) continue;                                     // someone fixed it since the card was drawn
        if (before.reason === 'missing_perm') {                      // ARCHON's role itself lacks it: an overwrite can't help
            for (const m of before.missing || []) missing.add(m);
            failed.push({ key, channel: channel.id, why: 'guild' });
            continue;
        }
        // Discord answers Missing Access to any edit of a channel ARCHON can't view: the overwrite would fail
        if (before.reason === 'private') { failed.push({ key, channel: channel.id, why: 'cantSee' }); continue; }
        if (before.reason !== 'role_block') continue;   // deleted, wrong type, timed out…
        // in a thread the permissions come from the parent channel
        const target = isThread(channel) ? channel.parent : channel;
        if (!target?.permissionOverwrites) { failed.push({ key, channel: channel.id, why: 'refused' }); continue; }
        if (!mayEditPerms(guild, target)) { failed.push({ key, channel: channel.id, why: 'managePerms' }); continue; }
        const allow = {};
        for (const [, bit] of needed) { const n = OW_NAME.get(bit); if (n) allow[n] = true; }
        if (isThread(channel)) allow.SendMessagesInThreads = true;
        try {
            await target.permissionOverwrites.edit(me.id, allow, { reason: REASON });
        } catch (e) {
            console.error(`[FIX] access ${key} #${target.name}:`, e.message);
            failed.push({ key, channel: channel.id, why: 'refused' });
            continue;
        }
        const after = canPost.diagnose(guild, channel, me, needed);
        if (after.ok) fixed.push({ key, channel: channel.id });
        else failed.push({ key, channel: channel.id, why: 'still' });
    }
    console.log(`[FIX] access guild=${guild.id}: fixed ${fixed.length}, failed ${failed.length}`);
    return { fixed, failed, missing: [...missing] };
}

async function modLog(client, guild) {
    let s = {};
    try { s = client.db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch { s = {}; }
    const ra = audit.roles(guild, s);
    const ch = ra.logId ? guild.channels.cache.get(String(ra.logId)) : null;
    const fixed = [];
    const failed = [];
    if (!ch || !ra.blindLog.length) return { fixed, failed, missing: [] };
    if (!mayEditPerms(guild, ch)) return { fixed, failed: [{ why: 'managePerms' }], missing: [] };
    for (const r of ra.blindLog) {
        try {
            await ch.permissionOverwrites.edit(r.id, { ViewChannel: true, ReadMessageHistory: true }, { reason: REASON });
            fixed.push({ id: r.id, name: r.name });
        } catch (e) {
            console.error(`[FIX] mod log @${r.name}:`, e.message);
            failed.push({ id: r.id, name: r.name, why: 'refused' });
        }
    }
    console.log(`[FIX] modlog guild=${guild.id}: fixed ${fixed.length}, failed ${failed.length}`);
    return { fixed, failed, missing: [], channel: ch.id };
}

module.exports = { access, modLog, broken };
