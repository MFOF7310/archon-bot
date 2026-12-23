'use strict';
// AutoMod and the raid shield: turned off by someone, or never turned on? Both start off, so a 0 alone doesn't say.
// Going from on to off leaves a mark (automod_off, raid_off), turning it on again clears it: /setup fills in what nobody
// chose and leaves what the team turned off alone.
const MARK = { automod_enabled: 'automod_off', raid_enabled: 'raid_off' };

// Everything that turns one of them on or off saves it here: /automod, the dashboard, ARCHON AI
function save(db, guildId, column, on) {
    const v = on ? 1 : 0, mark = MARK[column];
    // SQL reads every old value before writing the new ones: "column = 1" still means "it was on until now"
    db.prepare(`UPDATE server_settings SET ${mark} = CASE WHEN ? = 1 THEN NULL WHEN ${column} = 1 THEN 1 ELSE ${mark} END,
        ${column} = ?, updated_at = strftime('%s','now') WHERE guild_id = ?`).run(v, v, String(guildId));
}

// row: the server's line in server_settings
const turnedOff = (row, column) => row?.[MARK[column]] === 1;

module.exports = { MARK, save, turnedOff };
