'use strict';
// ═══════════════════════════════════════════════════════════════════════
// SETUP CHECKLIST — what is set up on a server and what is left, computed from the real settings.
// One source of truth for /setup (the card admins see) and for Lydia (what she may tell an admin).
// Read only: nothing here changes a setting.
//   compute(client, guild) → { items: [{ key, level, done, problem, panel, feature }], doneCount, total, coreLeft }
//     level: 'core' (a new server needs it) · 'recommended' · 'optional'
//     problem: a short reason key when it is set but doesn't work (e.g. 'perm' = ARCHON can't post there)
//     panel: where to fix it: 'channels' · 'roles' · 'welcome' · 'language' · 'verify' · 'discord'
//   summaryText(result, lang) → plain lines for Lydia ("✓ Welcome card: #bienvenue")
// ═══════════════════════════════════════════════════════════════════════
const canPost = require('./canPost');
const { turnedOff } = require('./switches');

function row(db, gid) {
    try { return db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(gid) || {}; } catch { return {}; }
}

// a channel setting: { done, problem } — set, exists, and ARCHON can do there what the setting is for. The check is
// canPost's, the same one /postcheck and the dashboard show: what is ticked here is fine there too
function channelState(guild, setting, id) {
    const feature = canPost.featureOf(setting);
    if (!id) return { done: false, feature };
    const ch = guild.channels.cache.get(String(id));
    if (!ch) return { done: false, problem: 'gone', feature };
    const d = canPost.diagnose(guild, ch, guild.members.me, canPost.neededFor(feature));
    return d.ok ? { done: true, feature } : { done: false, problem: d.reason === 'private' ? 'private' : 'perm', feature };
}

function compute(client, guild) {
    const db = client.db;
    const s = row(db, guild.id);
    const items = [];
    // feature: what ARCHON needs in that channel (lib/canPost neededFor), so lib/setup-fix.js can repair its own access
    const add = (key, level, state, panel, detail) => items.push({ key, level, done: !!state.done, problem: state.problem || null, panel, detail: detail || null, feature: state.feature || null });

    // core: what every server needs on day one
    let low = null;
    try { low = require('./role-check').hierarchy(guild); } catch { /* no role check */ }
    add('botRole', 'core', { done: !low?.lowest, problem: low?.lowest ? 'low' : null }, 'discord');
    const rulesId = s.rules_channel || guild.rulesChannelId || null;
    add('rules', 'core', channelState(guild, 'rules_channel', rulesId), 'channels', rulesId);
    const welcomeOn = s.welcome_enabled !== 0;
    const w = channelState(guild, 'welcome_channel', s.welcome_channel);
    add('welcome', 'core', welcomeOn ? w : { done: false, problem: 'off' }, 'welcome', s.welcome_channel);
    let roles = {};
    try { roles = require('./role-rules').readSlots(db, guild.id); } catch { roles = {}; }
    const auto = roles.autorole ? guild.roles.cache.get(String(roles.autorole)) : null;
    let autoProblem = roles.autorole && !auto ? 'gone' : null;
    if (auto) { try { if (require('./role-rules').checkRole(guild, auto, 'grant', null)) autoProblem = 'unsafe'; } catch { /* checked elsewhere */ } }
    add('memberRole', 'core', { done: !!auto && !autoProblem, problem: autoProblem }, 'roles', roles.autorole);
    add('modlog', 'core', channelState(guild, 'mod_log_channel', s.mod_log_channel), 'channels', s.mod_log_channel);

    // recommended: makes the server feel alive
    add('general', 'recommended', channelState(guild, 'general_channel', s.general_channel), 'channels', s.general_channel);
    add('goodbye', 'recommended', s.goodbye_enabled === 0 ? { done: false, problem: 'off' } : channelState(guild, 'goodbye_channel', s.goodbye_channel), 'welcome', s.goodbye_channel);
    add('levelup', 'recommended', channelState(guild, 'levelup_channel', s.levelup_channel), 'channels', s.levelup_channel);
    // no language item: 'auto' (each member's own language) is a real choice and the default, so there is nothing to fix
    const amOn = s.automod_enabled === 1 || s.automod_enabled === '1';
    const amLog = s.automod_log_channel || s.mod_log_channel;
    const off = (col) => ({ done: false, problem: turnedOff(s, col) ? 'byTeam' : 'notOn' });   // the team's choice needs no fixing
    add('automod', 'recommended', !amOn ? off('automod_enabled') : amLog && !guild.channels.cache.has(String(amLog)) ? { done: false, problem: 'logGone' } : { done: true }, 'automod');
    add('raid', 'recommended', (s.raid_enabled === 1 || s.raid_enabled === '1') ? { done: true } : off('raid_enabled'), 'automod');
    add('staff', 'recommended', { done: !!roles.staff && guild.roles.cache.has(String(roles.staff)) }, 'roles', roles.staff);

    // optional
    add('daily', 'optional', channelState(guild, 'daily_channel', s.daily_channel), 'channels', s.daily_channel);
    add('updates', 'optional', channelState(guild, 'updates_channel', s.updates_channel), 'channels', s.updates_channel);
    {   // captcha verification is free for every server now: always part of the list
        // on: the gate really works (its roles exist and are safe, verify.js gateActive) and its panel channel still exists
        let state = { done: false };
        if (s.verify_enabled) {
            let works = false;
            try { works = require('../plugins/verify.js').gateActive(guild, db); } catch { works = false; }
            const panelGone = s.verify_panel_channel_id && !guild.channels.cache.has(String(s.verify_panel_channel_id));
            state = !works ? { done: false, problem: 'verifyRoles' } : panelGone ? { done: false, problem: 'verifyPanel' } : { done: true };
        }
        add('verify', 'optional', state, 'verify');
    }

    // what ARCHON noticed on its own (lib/server-audit.js): a channel that already fits a setting left empty,
    // and the roles: who has real power, what @everyone may do, moderators who can't see the log
    let roleAudit = null;
    try {
        const audit = require('./server-audit');
        for (const i of items) {
            if (i.done || ['perm', 'private', 'off', 'notOn', 'byTeam'].includes(i.problem)) continue;
            const id = audit.foundChannel(guild, i.key);
            if (id && id !== String(i.detail || '')) i.found = id;
        }
        roleAudit = audit.roles(guild, s);
    } catch (e) { console.error('[SETUP] audit:', e.message); }

    const doneCount = items.filter((i) => i.done).length;
    return { items, doneCount, total: items.length, coreLeft: items.filter((i) => i.level === 'core' && !i.done).length, roleAudit };
}

// Plain lines for Lydia: what is set, what is missing, where to fix it. Never IDs of private things beyond mentions.
function summaryText(result, lang) {
    const { t } = require('./i18n');
    const L = (k, v) => t(`setup.check.${k}`, lang, v || {});
    const lines = result.items.map((i) => {
        const where = L(`panel_${i.panel}`);
        const state = i.done ? '✓' : i.problem ? `! ${L(`problem_${i.problem}`)}` : `✗ ${L('notSet')}`;
        return `${state} · ${L(`item_${i.key}`)} (${L(`level_${i.level}`)})${i.done ? '' : ` → ${where}`}${i.found ? ` · ${L('found', { channel: `<#${i.found}>`, where })}` : ''}`;
    });
    const ra = result.roleAudit;
    if (ra) {
        lines.push(ra.staff.length ? `✓ · ${L('roles_staff', { list: ra.staff.map((r) => `@${r.name}`).join(', ') })}` : `! ${L('roles_noStaff')}`);
        lines.push(ra.everyoneRisks.length ? `! ${L('roles_everyone', { perms: ra.everyoneRisks.join(', ') })}` : `✓ · ${L('roles_everyoneOk')}`);
        if (ra.blindLog.length && ra.logId) lines.push(`! ${L('roles_blindLog', { roles: ra.blindLog.map((r) => `@${r.name}`).join(', '), channel: `<#${ra.logId}>` })}`);
    }
    return lines.join('\n');
}

module.exports = { compute, summaryText };
