'use strict';
// ═══ AUTOMOD'S THREE LEVELS ═══
// One question for the admin instead of ten: how strict? A level is a list of rules, two limits, and what happens to
// someone who breaks a rule. /setup picks the first one (start), /automod changes it.
//   essential   scams, floods, mass mentions, raids: what no server wants       warning · 10 min · 1 h · 24 h
//   community   + invites, hate and sexual content: a public server             warning · 1 h · 24 h · 7 days
//   strict      + swear words, capitals, emoji, unknown links: school, brand    1 h · 24 h · 7 days · ban
// A scam is never a simple fault: 1 h, then a ban, at every level (SCAM).
// Ticking or unticking a rule makes the list the team's own ("custom"); the punishments stay those of the level picked last.
//
// In server_settings: automod_level and automod_rules (a comma list). Raids, invites and links keep the switch they always
// had (OWN), so /automod, the dashboard and ARCHON AI change the same thing.
const switches = require('./switches');

const BAN = -1;   // steps are minutes of timeout; 0 is a warning
const SCAM = [60, BAN];
const OWN = { raid: 'raid_enabled', invites: 'invite_filter_enabled', links: 'link_filter_enabled' };
// In the order the cards show them. ai (toxic messages, read by the AI) only works, and only shows, with Premium
const BASE = ['scam', 'flood', 'mentions', 'raid', 'ai'];
const PUBLIC = [...BASE, 'invites', 'hate'];
const RULES = [...PUBLIC, 'swear', 'caps', 'emoji', 'links'];
const LEVELS = {
    essential: { rules: BASE, spam: 8, mentions: 10, steps: [0, 10, 60, 1440] },
    community: { rules: PUBLIC, spam: 6, mentions: 10, steps: [0, 60, 1440, 10080] },
    strict: { rules: RULES, spam: 5, mentions: 6, steps: [60, 1440, 10080, BAN] },
};

// row: the server's line in server_settings. AutoMod on without a level (an old copy put back): the mildest one
const levelOf = (row) => (LEVELS[row?.automod_level] ? row.automod_level : 'essential');
const isOn = (v) => v === 1 || v === '1';
function rulesOf(row) {
    const list = row?.automod_rules == null ? BASE : String(row.automod_rules).split(',');
    return RULES.filter((r) => (OWN[r] ? isOn(row?.[OWN[r]]) : list.includes(r)));
}
const stepsOf = (level) => (LEVELS[level] || LEVELS.essential).steps;
// The level whose rules are exactly these, else 'custom'. Without Premium, ai is left out of the comparison
function nameOf(level, rules, premium) {
    const want = (LEVELS[level] || LEVELS.essential).rules;
    return RULES.every((r) => (r === 'ai' && !premium) || rules.includes(r) === want.includes(r)) ? level || 'essential' : 'custom';
}

// One step in a few characters (never cut between the number and its unit), and the whole ladder: "warning · 10 min · 1 h · 24 h".
// T reads lang/<l>/automod_cards.json
const short = (step, T) => (step === BAN ? T('ban') : step === 0 ? T('warning') : step < 60 ? T('min', { n: step }) : step < 2880 ? T('h', { n: step / 60 }) : T('d', { n: step / 1440 })).replace(/ /g, '\u00a0');
const ladder = (steps, T) => steps.map((s) => short(s, T)).join(' · ');

function write(db, guildId, rules, more = {}) {
    const cols = { automod_rules: rules.filter((r) => !OWN[r]).join(','), invite_filter_enabled: +rules.includes('invites'), link_filter_enabled: +rules.includes('links'), ...more };
    const names = Object.keys(cols);
    db.prepare(`UPDATE server_settings SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE guild_id = ?`).run(...names.map((n) => cols[n]), String(guildId));
    switches.save(db, guildId, 'raid_enabled', rules.includes('raid'));
}
// An admin picks a level: its rules, its limits, its punishments
function setLevel(db, guildId, level) {
    const L = LEVELS[level];
    write(db, guildId, L.rules, { automod_level: level, spam_threshold: L.spam, mention_limit: L.mentions });
}
// An admin ticks and unticks: the list as it is, everything else stays
const setRules = (db, guildId, rules) => write(db, guildId, RULES.filter((r) => rules.includes(r)));
// Is there a rule in this list that does something? (ai needs Premium)
function anyWorks(db, guildId, rules) {
    let pro = false;
    try { pro = !!require('../plugins/premium').isPremium(db, String(guildId)); } catch { /* no Premium */ }
    return rules.some((r) => r !== 'ai' || pro);
}
// AutoMod turned on for the first time: the level that fits the server. A raid shield the team turned off stays off.
// Turned on again, it has the rules the team left; when they had switched off every one, those of its level are back. was: it was on
// already (the dashboard saves the whole page), so nothing is turned on and nothing comes back
function start(db, guild, was = false) {
    const row = db.prepare('SELECT * FROM server_settings WHERE guild_id = ?').get(String(guild.id));
    if (!row) return;
    if (row.automod_level) { if (!was && !anyWorks(db, guild.id, rulesOf(row))) setRules(db, guild.id, LEVELS[levelOf(row)].rules); return; }
    const level = guild.features?.includes?.('COMMUNITY') ? 'community' : 'essential', L = LEVELS[level];
    write(db, guild.id, L.rules.filter((r) => r !== 'raid' || !switches.turnedOff(row, 'raid_enabled')), { automod_level: level, spam_threshold: L.spam, mention_limit: L.mentions });
}

// For ARCHON AI: the level, what it stops and what a fault costs, in plain English
function facts(row, premium) {
    const T = (k, v) => require('./i18n').t(`automod_cards.${k}`, 'en', v), level = levelOf(row), rules = rulesOf(row);
    return `${T(nameOf(level, rules, premium))} level (stops ${rules.filter((r) => premium || r !== 'ai').map((r) => T(`s_${r}`)).join(', ')}; faults: ${ladder(stepsOf(level), T)}; scams: ${ladder(SCAM, T)})`;
}

module.exports = { BAN, SCAM, RULES, LEVELS, levelOf, rulesOf, stepsOf, nameOf, short, ladder, facts, setLevel, setRules, anyWorks, start };
