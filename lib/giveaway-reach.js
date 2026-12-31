'use strict';
// WHO CAN ENTER A GIVEAWAY, before it is launched: how many members already have the level the host asks for.
// A level that shuts out nearly everyone looks fine on the setup card and only shows two days later, with 0 entries.
// Same rule as the Enter button (plugins/giveaway.js): the level from the XP, a member who never wrote is level 1.
// Bots and the host are left out, since neither can enter.
const { trueLevel } = require('./games/progress');
const FEW = 0.2;   // warn when fewer than 1 member in 5 can enter

// The level of every member who could enter, or null when Discord doesn't give the whole list: no number rather than a wrong one
async function load(client, db, guild, hostId) {
    try {
        const members = await require('./info-cards').allMembers(guild);
        if (members.size < guild.memberCount - 5) return null;
        const saved = new Map(db.prepare('SELECT id, level, xp FROM users WHERE guild_id = ?').all(guild.id).map((r) => [r.id, r]));
        const levels = [];
        for (const m of members.values()) {
            if (m.user.bot || m.id === hostId) continue;
            levels.push(trueLevel(client.userDataCache?.get(`${m.id}:${guild.id}`) || saved.get(m.id)));   // the cache is ahead of the table
        }
        return levels;
    } catch (e) { console.error('[GIVEAWAY] who can enter:', e.message); return null; }
}

// For the level chosen: { can, all, few, instead }. instead = the level to offer when too few can enter, 0 for none at all:
// the highest one that lets 1 member in 5 enter, else level 2 when it helps (it still keeps brand new accounts out)
function look(levels, level) {
    if (!levels?.length) return null;
    const at = (n) => levels.filter((x) => x >= n).length;
    const all = levels.length, can = at(level), few = can / all < FEW;
    let instead = 0;
    if (few) {
        for (const n of [...new Set(levels)].sort((a, b) => b - a)) if (n > 1 && n < level && at(n) / all >= FEW) { instead = n; break; }
        if (!instead && level > 2 && at(2) > can) instead = 2;
    }
    return { can, all, few, instead, then: instead ? at(instead) : all };
}

module.exports = { load, look };
