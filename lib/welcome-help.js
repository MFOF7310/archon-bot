'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// WELCOME HELP — the private "getting started" card behind the Help button
// A button works for everyone who can see the message, even in channels where
// members cannot use commands (a clickable /help mention does not).
// Texts: lang/<locale>/welcome.json (help_card_*) and lang/<locale>/index.json (guardian_*).
// ═══════════════════════════════════════════════════════════════════════════
const { MessageFlags } = require('discord.js');
const v2 = require('./games/v2');
const { t } = require('./i18n');
const E = require('../config/emojis');

const LANGS = ['en', 'fr', 'zh', 'ar'];
const pick = (l) => (LANGS.includes(l) ? l : l === 'bm' ? 'fr' : 'en'); // Bambara is not written yet: French for now
const clean = (s, max = 60) => String(s ?? '').replace(/[*_`~|\\<>@]/g, '').trim().slice(0, max);

// name → the line that describes it. The name is what the caller hides by, so this list is the only place that
// knows which line belongs to which command.
const COMMANDS = [
  ['help', 'guardian_help'],
  ['profile', 'guardian_profile'],
  ['daily', 'guardian_daily'],
  ['shop', 'guardian_shop'],
  ['lydia', 'guardian_lydia'],   // not a command: the @Archon mention, hidden when the server's AI is off
];

// `hidden` holds the names this server has switched off; the caller works them out, since it is the one holding the
// bot and the settings. `currency` is the server's own name for its money, `channelId` the channel where members can
// actually type — the card itself is shown in the welcome channel, which is usually read-only.
function buildWelcomeHelp({ lang, prefix, guildName, hidden = new Set(), currency = null, channelId = null }) {
  const L = pick(lang);
  const p = prefix || '.';
  const W = (key, vars = {}) => t(`welcome.${key}`, L, vars);
  const I = (key, vars = {}) => t(`index.${key}`, L, { prefix: p, ...vars });
  const server = clean(guildName) || W('help_card_server');
  const money = clean(currency, 24);
  const line = ([name, key]) => (name === 'daily' && money ? I('guardian_daily_named', { currency: money }) : I(key));
  const commands = COMMANDS.filter(([name]) => !hidden.has(name)).map(line).join('\n');

  // A channel mention stays tappable even where the member cannot post: it navigates, it does not run anything.
  const how = channelId
    ? W('help_card_how_channel', { prefix: p, channel: `<#${channelId}>` })
    : W('help_card_how', { prefix: p });

  const body = [{ text: `## ${W('help_card_title')}\n${I('guardian_welcome', { server })}` }];
  if (commands) body.push({ rule: true }, { text: `**${I('guardian_cmds_label')}**\n${commands}` });
  body.push({ rule: true }, { text: [E.ic_info || E.hubInfo, how].filter(Boolean).join(' ') });

  const card = v2.card(0x2ecc71, body);
  return { ...card, flags: MessageFlags.IsComponentsV2 | 64 }; // 64 = only the person who tapped sees it
}

module.exports = { buildWelcomeHelp };
