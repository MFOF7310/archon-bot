// lib/status-rotator.js — ARCHON's Discord status follows the day in Bamako.
// Day and evening: online (green), with a status bubble that changes every minute.
// Night: idle (the moon). Only a look: ARCHON answers as usual.
// The status is the same on every server and Discord can't translate it, so it stays short and in English.
// Discord shows a bot only one activity at a time, so the minutes alternate: the status bubble (custom status),
// then a classic line under the name ("Watching 20 servers", "Playing /help"), then the next bubble, and so on.
module.exports = (client) => {
    const green = '\x1b[32m';
    const reset = '\x1b[0m';
    const servers = () => { const n = client.guilds.cache.size; return `${n.toLocaleString('en-US')} server${n === 1 ? '' : 's'}`; };
    const season = () => { try { return String(require('./weapons').getSeason().season || '').split('-')[0]; } catch { return ''; } };

    // Bamako is on UTC all year, so these are UTC hours
    const DAY = [
        { from: 0, to: 7, status: 'idle', bubbles: [
            () => '🌙 Bamako sleeps, ARCHON keeps watch',
            () => '💤 Still here: /help',
        ] },
        { from: 7, to: 12, status: 'online', bubbles: [
            () => '☀️ Good morning Bamako · /daily',
            () => '🦅 /help · archon223.com',
            () => '🌍 5 languages · /mylang',
        ] },
        { from: 12, to: 18, status: 'online', bubbles: [
            () => `🛡️ Guarding ${servers()}`,
            () => '🎫 Tickets answered by ARCHON AI',
            () => '🦅 /help · archon223.com',
        ] },
        { from: 18, to: 24, status: 'online', bubbles: [
            () => (season() ? `🎮 CODM ${season()} · /meta` : '🎮 CODM time · /meta'),
            () => '⚔️ Scrims tonight? /scrim',
            () => `🛡️ Guarding ${servers()}`,
        ] },
    ];
    // the classic lines, in turn with the bubbles (type 0 Playing, 2 Listening to, 3 Watching)
    const LINES = [
        () => ({ type: 3, name: servers() }),
        () => ({ type: 0, name: '/help · archon223.com' }),
        () => ({ type: 2, name: '/ask' }),
    ];
    let turn = 0;

    function rotateStatus() {
        if (!client.user) return;
        if (!client.ws?.shards?.size || client.ws.status !== 0) return; // gateway down: skip
        const hour = new Date().getUTCHours();
        const slot = DAY.find((s) => hour >= s.from && hour < s.to) || DAY[1];
        const n = Math.floor(turn / 2);
        const activity = turn % 2 === 0
            ? { name: 'Custom Status', type: 4, state: slot.bubbles[n % slot.bubbles.length]().slice(0, 128) }
            : LINES[n % LINES.length]();
        turn++;
        try {
            client.user.setPresence({ status: slot.status, activities: [activity] });
        } catch (e) { /* gateway mid-reconnect */ }
    }

// Runs once on ready: start-up tidying, then the status rotation
client.once('clientReady', async () => {
    // Auto-clean orphaned music panels on boot
    try { require('../plugins/music.js').autoCleanOldPanels(client); } catch(e) { console.error('[MUSIC CLEAN]', e.message); }
    // Ticket panels already posted get the current layout and texts (once, 20 s after start, when channels are cached)
    setTimeout(() => { require('../plugins/ticket.js').refreshPostedPanels(client).catch(e => console.error('[TICKET PANELS]', e.message)); }, 20000);
    // The bot's About Me can't be set from code: it is the application's Description in the Discord Developer Portal.

    // Start status rotation. Not right at 'ready': discord.js sends the presence without waiting, and for a moment
    // after start-up (or a resume) the gateway has no shard yet, which ends as "Shard 0 not found" in the error log.
    setTimeout(rotateStatus, 5000);
    setInterval(rotateStatus, 60 * 1000); // Every 60s
    client.on('shardResume', () => setTimeout(rotateStatus, 3000)); // presence drops on reconnect
    console.log(`${green}[STATUS]${reset} Status follows the day in Bamako (bubble and activity line in turn, every 60 s)`);
});

// ── Discord Login ──



};
