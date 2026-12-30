'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// WHAT TO FIX, for /postcheck all: lib/health-route lists every setting, this groups them by cause.
// One permission missing on ARCHON's role can stop ten channels: that is one thing to fix, not ten lines.
//   causes(guild, h, lang, cmd) → [{ level: 'no' | 'warn' | 'info', title, affects, fix, icon? }], the most far-reaching first
//   (cmd: a command's name → its clickable mention)
// Texts: the "cause" part of lang/<locale>/postcheck.json.
// ═══════════════════════════════════════════════════════════════════════════
const cp = require('./canPost');
const i18n = require('./i18n');

const MAX = 10;   // names shown in one list, then "and 6 more"
const clean = (s, n = 40) => { const x = String(s ?? '').replace(/[*_~`|<>\\\n]/g, ''); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
const uniq = (list) => [...new Set(list.filter(Boolean))];

// The command that changes a setting, or null: the dashboard. Read from /channels and /roles themselves, so a setting added there is known here
function commandFor(setting) {
    const own = { youtube_channel: 'livestream set', tiktok_channel: 'tiktok set', ticket_panel_channel: 'ticket panel', verify_panel_channel_id: 'verify', verify_role_id: 'verify', verify_unverified_role_id: 'verify' };
    if (own[setting]) return own[setting];
    try { if (require('../plugins/channels').SLOTS.some((s) => s.col === setting)) return 'channels view'; } catch { /* the dashboard, then */ }
    try { if (require('./role-rules').SLOTS.some((s) => s.col === setting)) return 'roles view'; } catch { /* the dashboard, then */ }
    return null;
}

function causes(guild, h, lang, cmd) {
    const T = (key, vars) => i18n.t('postcheck.' + key, lang, vars);
    const C = (key, vars) => T('cause.' + key, vars);
    const me = guild.members.me;
    const bot = clean(me?.roles?.botRole?.name || me?.displayName || 'ARCHON');
    const label = (setting) => { const s = T('settings.' + setting); return s === 'postcheck.settings.' + setting ? setting : s; };
    const named = (c) => label(c.setting) + (c.detail ? ` (${clean(c.detail)})` : '');
    const cut = (list, sep) => { const all = uniq(list); return all.slice(0, MAX).join(sep) + (all.length > MAX ? ` ${C('more', { n: all.length - MAX })}` : ''); };
    const places = (list) => cut(list.map((c) => c.channelId && `<#${c.channelId}>`), ' ');
    const affects = (list, features = []) => {
        const what = [places(list), cut([...list.filter((c) => !c.channelId).map((c) => c.name), ...features], ', ')].filter(Boolean).join(' · ');
        return what ? C('affects', { what }) : null;
    };
    const perms = (list) => uniq(list.flatMap((c) => cp.localize(c.missing || [], lang))).join(', ');
    const count = (key, n, vars) => C(n === 1 ? key + 'One' : key, { n, ...vars });
    const by = (list, key) => { const m = new Map(); for (const x of list) m.set(key(x), [...(m.get(key(x)) || []), x]); return [...m.entries()]; };
    // "Rules, Shop: pick another one with /channels", one line per command
    const pick = (list, key) => by(list, (c) => commandFor(c.setting)).map(([name, group]) =>
        `${cut(group.map(named), ', ')}${C('colon')}${C(key, { where: name ? C('withCmd', { cmd: cmd(name) }) : C('inDashboard') })}`).join('\n');

    // What failed lately is checked again now. Still blocked: it joins the causes below. Fine since: it's only reported.
    const bad = h.channels.filter((c) => c.status !== 'ok');
    const lately = [];
    for (const f of h.failures || []) {
        if (f.channelId && bad.some((c) => c.channelId === String(f.channelId))) continue;   // already in the list
        const channel = f.channelId ? guild.channels.cache.get(String(f.channelId)) : null;
        const needed = cp.neededFor(f.feature);
        const off = needed.filter(([, bit]) => !me?.permissions?.has?.(bit)).map(([name]) => name);
        const d = f.channelId ? cp.diagnose(guild, channel, me, needed) : off.length ? { ok: false, reason: 'missing_perm', missing: off } : { ok: true };
        // a channel gone since may simply have been replaced in the settings
        if (d.ok || d.reason === 'gone' || d.reason === 'wrong_type') lately.push({ ...f, fine: d.ok && !d.unverified && f.reason !== 'refused' });
        else bad.push({ status: 'blocked', reason: d.reason, missing: d.missing, role: d.role, self: cp.isSelf(me, d.blocker), channelId: f.channelId ? String(f.channelId) : null, name: f.label });
    }
    const blocked = (reason) => bad.filter((c) => c.status === 'blocked' && c.reason === reason);
    const out = [];
    const add = (level, title, what, fix) => out.push({ level, title, affects: what || null, fix: fix || null });

    // 1. ARCHON itself: one place to fix, everything comes back
    const out1 = blocked('timeout');
    if (out1.length) add('no', C('timeout'), affects(out1), C('timeoutFix', { bot }));
    const role = blocked('missing_perm'), server = h.permissions.filter((p) => !p.ok);
    if (role.length || server.length) {
        const missing = uniq([perms(role), ...server.map((p) => p.name)].join(', ').split(', ')).join(', ');
        add('no', C('perm', { perms: missing }), affects(role, server.map((p) => T('features.' + p.feature))), C('permFix', { bot }));
    }
    const above = h.roles.filter((r) => r.status === 'above'), low = h.hierarchy?.lowest;
    if (above.length || low) {
        const list = cut(above.length ? above.map((r) => '@' + clean(r.roleName)) : (h.hierarchy.topAbove || []).map((n) => '@' + clean(n)), ', ');
        add(above.length ? 'no' : 'warn', low ? C('lowest') : count('above', above.length), low ? C('lowestWhat') : C('aboveWhat', { roles: list }),
            low ? C(list ? 'lowestFix' : 'lowestFixPlain', { bot, roles: list }) : count('aboveFix', above.length, { bot }));
    }

    // 2. The channels' own permissions
    for (const [who, list] of by(blocked('role_block'), (c) => (c.self ? '' : c.role || T('someRole')))) {   // '': turned off for ARCHON itself
        // channels that follow their category are fixed there, all at once
        const channels = uniq(list.map((c) => c.channelId)).map((id) => guild.channels.cache.get(id));
        const parent = channels[0]?.parent;
        const together = channels.length > 1 && parent && channels.every((c) => c?.parentId === parent.id && c.permissionsLocked === true);
        add('no', who ? C('block', { role: clean(who), perms: perms(list) }) : count('off', perms(list).split(', ').length, { perms: perms(list) }), affects(list),
            together ? C('categoryFix', { category: clean(parent.name), bot }) : count('blockFix', channels.length, { bot }));
    }
    const hidden = blocked('private');
    if (hidden.length) {
        const n = uniq(hidden.map((c) => c.channelId)).length;
        add('no', count('private', n), places(hidden), count('privateFix', n, { bot, perms: perms(hidden) }));
    }

    // 3. Settings pointing to something that's gone
    const gone = bad.filter((c) => c.status === 'missing');
    if (gone.length) add('no', count('gone', uniq(gone.map((c) => c.channelId)).length), null, pick(gone, 'pickChannel'));
    const wrong = bad.filter((c) => c.status === 'not_text');
    if (wrong.length) add('no', count('type', uniq(wrong.map((c) => c.channelId)).length), places(wrong), pick(wrong, 'pickChannel'));
    const lost = h.roles.filter((r) => r.status === 'missing');
    if (lost.length) add('no', count('roleGone', lost.length), null, pick(lost, 'pickRole'));

    // 4. It works, with limits
    // one block per permission; permissions off in exactly the same channels share theirs
    const limited = new Map(h.channels.filter((c) => c.status === 'ok' && c.soft?.length && !bad.some((b) => b.channelId === c.channelId)).map((c) => [c.channelId, c]));
    const groups = new Map();
    for (const [name, bit] of Object.values(cp.PERMS)) {
        const where = [...limited.values()].filter((c) => c.soft.includes(name));
        if (!where.length) continue;
        const onRole = !me?.permissions?.has?.(bit);   // off on ARCHON's role itself, or in these channels only
        const key = onRole ? 'role' : where.map((c) => c.channelId).join();
        const g = groups.get(key) || { onRole, where: [], names: [] };
        g.where = uniq([...g.where, ...where]);
        g.names.push(name);
        groups.set(key, g);
    }
    for (const g of groups.values()) {
        const list = cp.localize(g.names, lang).join(', '), n = g.where.length;
        const loses = g.names.map((name) => cp.LOSES[name]).filter(Boolean).map((k) => C(k));
        const byHand = g.onRole ? C('permFix', { bot }) : g.where.every((c) => mayEdit(guild, c.channelId)) ? null : count('blockFix', n, { bot });   // else the green button does it
        add('warn', g.onRole ? C('perm', { perms: list }) : count(g.names.length > 1 ? 'limits' : 'limit', n, { perms: list }), places(g.where), [...loses, byHand].filter(Boolean).join('\n'));
    }
    if (h.roleGaps?.length) add('warn', count('gaps', h.roleGaps.length), null, pick(h.roleGaps, 'pickRole'));
    if (lately.length) {
        // all of it fine now: nothing is left to do, the next message confirms it
        add(lately.every((f) => f.fine) ? 'info' : 'warn', C('lately'), lately.slice(0, 5).map((f) => [clean(f.label), f.channelId && `<#${f.channelId}>`, T('failureLine', { count: f.count, when: `<t:${Math.floor(f.lastAt / 1000)}:R>` }), f.fine && C('fineNow')]
            .filter(Boolean).join(' · ')).join('\n') + (lately.length > 5 ? `\n${C('more', { n: lately.length - 5 })}` : ''));
    }
    // the rules and the general chat are only linked to: said once, so a red card on that channel alone is no surprise
    const quiet = uniq(h.channels.filter((c) => c.readOnly && !bad.some((b) => b.channelId === c.channelId)).map((c) => c.channelId));
    if (quiet.length) out.push({ level: 'info', icon: 'info', title: count('readOnly', quiet.length), affects: places(quiet.map((channelId) => ({ channelId }))), fix: C('readOnlyWhy') });
    // anything else keeps the full sentences of the check
    const known = new Set(['timeout', 'missing_perm', 'role_block', 'private']);
    for (const c of bad.filter((x) => x.status === 'blocked' && !known.has(x.reason))) out.unshift({ level: 'no', title: named(c), affects: affects([c]), fix: c.why || null });
    return ['no', 'warn', 'info'].flatMap((level) => out.filter((c) => c.level === level));
}

const mayEdit = (guild, id) => require('./setup-fix').mayEditPerms(guild, guild.channels.cache.get(String(id)));

// The channels ARCHON can open to itself (lib/setup-fix): it sees them, a permission is turned off there, and it may edit
// their permissions. Each one also gets the other permissions off there, so one tap doesn't turn a red channel orange. → { can: [[channelId, [feature…]]…], cannot: how many only lack Manage Roles }
function fixable(guild, h) {
    const me = guild.members.me;
    const can = new Map();
    const cannot = new Set();
    const blocked = h.channels.filter((c) => c.status === 'blocked' && c.reason === 'role_block').map((c) => ({ id: c.channelId, feature: c.feature || cp.featureOf(c.setting) }));
    for (const f of h.failures || []) {
        const ch = f.channelId && guild.channels.cache.get(String(f.channelId));
        if (ch && cp.diagnose(guild, ch, guild.members.me, cp.neededFor(f.feature)).reason === 'role_block') blocked.push({ id: ch.id, feature: f.feature });
    }
    // what this channel turns off and ARCHON's role has (a permission missing on the role can't be given back here)
    const offHere = (id) => cp.missingIn(guild, guild.channels.cache.get(String(id))).filter(([, bit]) => me?.permissions?.has?.(bit));
    for (const c of h.channels) if (c.status === 'ok' && c.soft?.length && offHere(c.channelId).length) blocked.push({ id: c.channelId, feature: null });
    for (const b of blocked) {
        if (!mayEdit(guild, b.id)) cannot.add(b.id);
        else can.set(b.id, uniq([...(can.get(b.id) || []), b.feature]));
    }
    for (const [id, features] of can) if (offHere(id).length) features.push(offHere(id));
    return { can: [...can], cannot: cannot.size };
}

module.exports = { causes, commandFor, fixable };
