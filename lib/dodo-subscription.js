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

// ── The queue of calls that did not go through ───────────────────────────────────────────────────────
// A pause that fails leaves the customer being charged for a bot that is gone; a cancel that fails at
// purge leaves a subscription nobody will ever close, and the departure row is deleted right after, so
// the attempt used to vanish with it. One line in the log was the whole recovery plan.
//
// Only what can succeed later is queued: a network error, a 429, a 5xx. A plain 4xx means Dodo will
// answer the same thing for ever — the id is wrong, or the subscription is not in a state that allows
// the change — and retrying it is noise, so it is logged and dropped.
//
// One row per server: a newer intent replaces an older one, because pause-then-resume is just resume.
// Attempts spread out on their own (15 min x tries, up to 6 h) and never stop. Money is involved, and a
// queue that gives up after an hour fails exactly the outage it exists for.
const RETRY_STEP_MS = 15 * 60 * 1000;
const RETRY_MAX_MS = 6 * 3600 * 1000;

function ensurePending(db) {
    db.prepare(`CREATE TABLE IF NOT EXISTS dodo_pending (
        guild_id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, status TEXT NOT NULL,
        since INTEGER NOT NULL, last_try INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 1, last_error TEXT
    )`).run();
}

const retriable = (why) => !/^http 4(?!29)/.test(String(why));

function queue(db, guildId, id, status, why) {
    try {
        ensurePending(db);
        const now = Date.now();
        const prev = db.prepare('SELECT since, tries, status FROM dodo_pending WHERE guild_id = ?').get(String(guildId));
        const tries = prev && prev.status === status ? prev.tries + 1 : 1;
        db.prepare('INSERT OR REPLACE INTO dodo_pending (guild_id, subscription_id, status, since, last_try, tries, last_error) VALUES (?,?,?,?,?,?,?)')
            .run(String(guildId), id, status, prev?.since || now, now, tries, String(why).slice(0, 200));
        console.warn(`[DODO] ${status} queued for retry (guild ${guildId}, attempt ${tries}): ${why}`);
    } catch (e) { console.error('[DODO] queue:', e.message); }
}

const unqueue = (db, guildId) => { try { db.prepare('DELETE FROM dodo_pending WHERE guild_id = ?').run(String(guildId)); } catch (_) {} };

// Walked on a timer from the boot sequence. Each row is tried again once its own wait has passed.
async function retryPending(db) {
    let rows = [];
    try { ensurePending(db); rows = db.prepare('SELECT * FROM dodo_pending').all(); } catch { return; }
    const now = Date.now();
    for (const r of rows) {
        if (now - r.last_try < Math.min(r.tries * RETRY_STEP_MS, RETRY_MAX_MS)) continue;
        const out = await call(r.subscription_id, r.status, r.guild_id);
        if (out.ok) {
            unqueue(db, r.guild_id);
            const waited = Math.round((now - r.since) / 60000);
            console.log(`[DODO] ${r.status} finally went through for guild ${r.guild_id} after ${r.tries} attempt(s), ${waited} min`);
        } else if (retriable(out.why)) {
            queue(db, r.guild_id, r.subscription_id, r.status, out.why);
        } else {
            unqueue(db, r.guild_id);
            console.error(`[DODO] ${r.status} for guild ${r.guild_id} given up: ${out.why} — Dodo will keep answering the same, this one needs a look by hand`);
        }
    }
}

// The bare HTTP call, shared by the first attempt and every retry.
async function call(id, status, guildId) {
    const key = process.env.DODO_API_KEY || '';
    if (!key) return { ok: false, why: 'no DODO_API_KEY' };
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

async function setStatus(db, guildId, status) {
    const id = subscriptionIdOf(db, guildId);
    if (!process.env.DODO_API_KEY) return { ok: false, why: 'no DODO_API_KEY' };
    if (!id) return { ok: false, why: 'no subscription id on file for this server' };
    const out = await call(id, status, guildId);
    if (out.ok) unqueue(db, guildId);
    else if (retriable(out.why)) queue(db, guildId, id, status, out.why);
    return out;
}

const pause = (db, guildId) => setStatus(db, guildId, 'paused');
const resume = (db, guildId) => setStatus(db, guildId, 'active');
const cancel = (db, guildId) => setStatus(db, guildId, 'cancelled');

module.exports = { pause, resume, cancel, subscriptionIdOf, billedByDodo, hasDodoSubscription, retryPending };
