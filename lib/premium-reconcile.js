'use strict';
// ═══════════════════════════════════════════════════════════════════════════
//  PREMIUM RECONCILE — catch up on the arrivals and departures Discord never told us about.
//
//  Why this exists: GuildDelete and GuildCreate only arrive while ARCHON is connected. A server that
//  removes ARCHON during a restart (the deploy webhook restarts it on every push) or during an outage
//  sends nothing: Discord does not replay those events on reconnect. The subscription was never paused,
//  no departure was recorded, so the purge never cancels it either — and every renewal quietly extends
//  the premium of a server ARCHON is not in. The customer keeps paying, forever, until they notice.
//
//  So on every boot the paying servers on file are compared with the servers ARCHON is actually in:
//    · on file, not in the server  → pause the subscription and open the same 7-day grace as a real kick
//    · in the server, grace open   → ARCHON was invited back while offline: resume and close the grace
//
//  Safety rail: if a large share of the paying servers look absent at once, that is a bad connection,
//  not customers leaving. Nothing is paused and the case is logged loudly instead — a wrong pause costs
//  a customer their service, and we would not learn about it until they complain.
// ═══════════════════════════════════════════════════════════════════════════
const MAX_ABSENT_SHARE = 0.5;   // over half the paying servers missing → do nothing
const MAX_ABSENT_COUNT = 5;     // or more than five at once on a small fleet

function ensureDepartures(db) {
    db.prepare('CREATE TABLE IF NOT EXISTS guild_departures (guild_id TEXT PRIMARY KEY, left_at INTEGER)').run();
    try { db.exec('ALTER TABLE guild_departures ADD COLUMN paused_by_us INTEGER'); } catch { /* already there */ }
}

async function sweep(client, db) {
    if (!client?.isReady?.()) return;
    const inCache = client.guilds.cache;
    if (!inCache.size) { console.warn('[PREMIUM RECONCILE] no guild in cache — skipped'); return; }

    const dodo = require('./dodo-subscription');
    const { isPremium } = require('../plugins/premium.js');
    ensureDepartures(db);

    let paying;
    try { paying = db.prepare('SELECT guild_id FROM premium').all().map((r) => String(r.guild_id)); }
    catch (e) { console.error('[PREMIUM RECONCILE]', e.message); return; }
    if (!paying.length) return;

    // Either side is enough: a current premium row, or a subscription id still on file with no premium
    // left. The second is the dangling case — a subscription that stopped renewing and would otherwise sit
    // in the customer's account with nothing ever closing it.
    const absent = paying.filter((id) => !inCache.has(id) && (isPremium(db, id) || dodo.hasDodoSubscription(db, id)));
    const cap = Math.max(MAX_ABSENT_COUNT, Math.floor(paying.length * MAX_ABSENT_SHARE));
    if (absent.length > cap) {
        console.error(`[PREMIUM RECONCILE] ${absent.length} of ${paying.length} paying servers look absent — that reads as a bad connection, nothing paused`);
        return;
    }

    for (const id of absent) {
        const already = db.prepare('SELECT 1 FROM guild_departures WHERE guild_id = ?').get(id);
        if (already) continue;                       // the departure was seen, the purge will take it from here
        // Dated from now rather than from the unknown moment of the kick: it gives the customer the whole
        // grace period, and a server that comes back inside it is resumed with nothing for them to redo.
        if (!dodo.billedByDodo(db, id)) {
            db.prepare('INSERT OR REPLACE INTO guild_departures (guild_id, left_at, paused_by_us) VALUES (?, ?, ?)').run(id, Date.now(), 0);
            console.log(`[PREMIUM RECONCILE] ${id} left while ARCHON was off — premium from a code, no subscription to pause`);
            continue;
        }
        const r = await dodo.pause(db, id);
        // Only a pause we performed is undone on return, so the answer is written with the row.
        db.prepare('INSERT OR REPLACE INTO guild_departures (guild_id, left_at, paused_by_us) VALUES (?, ?, ?)').run(id, Date.now(), r.ok ? 1 : 0);
        console.log(`[PREMIUM RECONCILE] ${id} left while ARCHON was off → subscription ${r.ok ? 'paused' : 'NOT paused: ' + r.why}`);
    }

    // The other direction: invited back while ARCHON was off, so GuildCreate never ran.
    let open = [];
    try { open = db.prepare('SELECT guild_id, paused_by_us FROM guild_departures').all(); } catch { /* table just made */ }
    for (const row of open) {
        const id = String(row.guild_id);
        if (!inCache.has(id)) continue;
        db.prepare('DELETE FROM guild_departures WHERE guild_id = ?').run(id);
        // Resumed even if the paid days ran out during the pause: Dodo's next invoice extends the premium,
        // and leaving it paused would hand the customer the free tier plus a dead subscription. Only a
        // pause ARCHON performed is undone, never one the customer made in their own portal.
        if (row.paused_by_us !== 1 || !dodo.hasDodoSubscription(db, id)) continue;
        const r = await dodo.resume(db, id);
        console.log(`[PREMIUM RECONCILE] ${id} came back while ARCHON was off → subscription ${r.ok ? 'resumed' : 'NOT resumed: ' + r.why}`);
    }
}

module.exports = { sweep };
