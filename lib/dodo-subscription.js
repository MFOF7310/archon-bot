'use strict';
// ═══════════════════════════════════════════════════════════════════════════
//  DODO SUBSCRIPTION — pause, resume and cancel the subscription of one server.
//
//  Why this exists: nothing used to stop the billing when ARCHON was removed from a paying server. The
//  premium row stayed, Dodo kept charging, and the owner found out weeks later — which arrives as a refund
//  request, or as a chargeback.
//
//  Pause rather than cancel, because a removal is often a mistake: a pause stops the invoices the same day
//  and is undone with one call when ARCHON is invited back, with nothing for the customer to redo.
//  Cancelling is kept for a server that has not come back after CANCEL_AFTER_DAYS.
//
//  Dodo: PATCH /subscriptions/{id} with { status }. "paused" and "active" must travel ALONE in the body —
//  any other field with them is answered with a 422. "cancelled" has no such rule.
// ═══════════════════════════════════════════════════════════════════════════
const BASE = 'https://live.dodopayments.com';

// Where the subscription id lives, newest answer first:
//   1. premium.subscription_id — written by the webhook on every payment. The one to trust.
//   2. premium_sessions, skipping kind = 'checkout'. premium_sessions holds two different things under
//      one column: the checkout session the dashboard stores before payment, and the subscription id the
//      webhook stores after it. Reading the most recent row without looking at kind meant that a customer
//      who opened the payment page and closed it left a checkout id in front of their real subscription,
//      and every pause or cancel for that server went to an id Dodo does not know.
// Rows written before kind existed are NULL, so they are still read as before: no server loses its id.
function subscriptionIdOf(db, guildId) {
    try {
        const prem = db.prepare('SELECT subscription_id FROM premium WHERE guild_id = ?').get(String(guildId));
        if (prem?.subscription_id) return prem.subscription_id;
    } catch { /* the column arrives with the migration in index.js */ }
    try {
        const row = db.prepare("SELECT session_id FROM premium_sessions WHERE guild_id = ? AND (kind IS NULL OR kind != 'checkout') ORDER BY created_at DESC LIMIT 1").get(String(guildId));
        return row?.session_id || null;
    } catch { return null; }
}

// Premium given by a code, or granted by hand, has no subscription behind it. Nothing to pause or cancel,
// and nothing wrong either — this is what keeps that ordinary case out of the error log.
function billedByDodo(db, guildId) {
    try {
        const row = db.prepare('SELECT payment_method FROM premium WHERE guild_id = ?').get(String(guildId));
        return row?.payment_method === 'dodo';
    } catch { return false; }
}

// For the cancel at purge, billedByDodo() is not enough: it reads the premium row, and that row is gone
// by then in the very cases that matter — a subscription left on_hold, or one whose paid days ran out
// during the pause. The id on file is then the only trace of a subscription Dodo may still be holding.
function hasDodoSubscription(db, guildId) {
    if (!subscriptionIdOf(db, guildId)) return false;
    try {
        const row = db.prepare('SELECT payment_method FROM premium WHERE guild_id = ?').get(String(guildId));
        return !row || row.payment_method === 'dodo';
    } catch { return false; }
}

async function setStatus(db, guildId, status) {
    const key = process.env.DODO_API_KEY || '';
    const id = subscriptionIdOf(db, guildId);
    if (!key) return { ok: false, why: 'no DODO_API_KEY' };
    if (!id) return { ok: false, why: 'no subscription id on file for this server' };
    try {
        const res = await fetch(`${BASE}/subscriptions/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status }),          // alone in the body on purpose: see the header
        });
        if (res.ok) {
            console.log(`[DODO] subscription ${id} → ${status} (guild ${guildId})`);
            return { ok: true, id };
        }
        const body = await res.text();
        console.error(`[DODO] ${status} refused for ${id} (http ${res.status}): ${body.slice(0, 200)}`);
        return { ok: false, why: `http ${res.status}` };
    } catch (e) {
        console.error(`[DODO] ${status} failed for ${id}: ${e.message}`);
        return { ok: false, why: e.message };
    }
}

const pause = (db, guildId) => setStatus(db, guildId, 'paused');
const resume = (db, guildId) => setStatus(db, guildId, 'active');
const cancel = (db, guildId) => setStatus(db, guildId, 'cancelled');

module.exports = { pause, resume, cancel, subscriptionIdOf, billedByDodo, hasDodoSubscription };
