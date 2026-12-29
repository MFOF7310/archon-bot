'use strict';
// HOW LONG MEMBERS WAIT BEFORE A STAFF MEMBER TAKES THEIR TICKET (the Claim button), over the last 30 days.
// The middle value, not the average: one ticket forgotten for three days would hide forty answered in ten minutes.
// Read by the ticket panel (what members see) and the dashboard's numbers, so both always say the same thing.
function claimTime(db, gid) {
    const rows = db.prepare('SELECT claimed_at - created_at AS ms FROM tickets WHERE guild_id = ? AND claimed_at IS NOT NULL AND claimed_at >= created_at AND created_at >= ? ORDER BY ms').all(gid, Date.now() - 30 * 86400000);
    if (!rows.length) return { minutes: null, count: 0 };
    const half = rows.length >> 1;
    const ms = rows.length % 2 ? rows[half].ms : (rows[half - 1].ms + rows[half].ms) / 2;
    return { minutes: Math.round(ms / 60000), count: rows.length };
}

// For the panel: "40 min", "3 h", or null when there is nothing honest to say, with fewer than 3 tickets taken or more
// than a day of waiting. t: (key, values) → text
function promise(db, gid, t) {
    let c;
    try { c = claimTime(db, gid); } catch { return null; }
    if (c.count < 3 || c.minutes > 24 * 60) return null;
    const m = Math.max(1, c.minutes);
    const time = m < 10 ? t('panel_min', { n: m }) : m < 58 ? t('panel_min', { n: Math.round(m / 5) * 5 }) : t('panel_h', { n: Math.max(1, Math.round(m / 60)) });
    return t('panel_replies', { time });
}

module.exports = { claimTime, promise };
