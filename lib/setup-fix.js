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
//   unblock(guild, channel, feature)  the same repair on one channel (lib/express-setup.js, once the admin picked it, and /postcheck)
// The first two return { fixed, failed, missing } — failed carries a reason key (lang/<l>/setup.json, check.fix_why_*):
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

// Discord confirms an overwrite before the gateway tells discord.js about it, so the cached permissions can be a moment
// late: look again for up to two seconds before calling the channel still blocked.
async function settled(guild, channel, needed) {
    for (let n = 0; n < 10; n++) {
        if (canPost.diagnose(guild, channel, guild.members.me, needed).ok) return true;
        await new Promise((r) => setTimeout(r, 200));
    }
    return false;
}

// Opens one channel to ARCHON alone, for what `feature` needs. { ok: true } when ARCHON can use it (now or already),
// else { ok: false, why, missing }. why is null when there is nothing to repair (deleted, wrong type, timed out…).
// (feature: its name, or the list of permissions itself, for /postcheck on one channel)
async function unblock(guild, channel, feature) {
    const me = guild.members.me;
    const needed = Array.isArray(feature) ? feature : canPost.neededFor(feature);
    const before = canPost.diagnose(guild, channel, me, needed);
    if (before.ok) return { ok: true, already: true };
    // ARCHON's role itself lacks it: an overwrite can't help
    if (before.reason === 'missing_perm') return { ok: false, why: 'guild', missing: before.missing || [] };
    // Discord answers Missing Access to any edit of a channel ARCHON can't view: the overwrite would fail
    if (before.reason === 'private') return { ok: false, why: 'cantSee' };
    if (before.reason !== 'role_block') return { ok: false, why: null };
    // in a thread the permissions come from the parent channel
    const target = isThread(channel) ? channel.parent : channel;
    if (!target?.permissionOverwrites) return { ok: false, why: 'refused' };
    if (!mayEditPerms(guild, target)) return { ok: false, why: 'managePerms' };
    const allow = {};
    for (const [, bit] of needed) { const n = OW_NAME.get(bit); if (n) allow[n] = true; }
    if (isThread(channel)) allow.SendMessagesInThreads = true;
    try {
        await target.permissionOverwrites.edit(me.id, allow, { reason: REASON });
    } catch (e) {
        console.error(`[FIX] access ${Array.isArray(feature) ? 'postcheck' : feature} #${target.name}:`, e.message);
        return { ok: false, why: 'refused' };
    }
    return (await settled(guild, channel, needed)) ? { ok: true } : { ok: false, why: 'still' };
}

async function access(client, guild) {
    const fixed = [];
    const failed = [];
    const missing = new Set();
    for (const { key, channel, feature } of broken(client, guild)) {
        const r = await unblock(guild, channel, feature);
        if (r.already) continue;                                     // someone fixed it since the card was drawn
        if (r.ok) { fixed.push({ key, channel: channel.id }); continue; }
        for (const m of r.missing || []) missing.add(m);
        if (r.why) failed.push({ key, channel: channel.id, why: r.why });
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

// Why a channel couldn't be repaired, in one sentence that names it
function whyNot(channelId, why, lang) {
    const T = (key, vars) => require('./i18n').t('setup.check.' + key, lang, vars);
    return T('fix_failed', { channel: `<#${channelId}>`, why: T('fix_why_' + why) });
}

module.exports = { whyNot, access, modLog, broken, unblock, mayEditPerms };
