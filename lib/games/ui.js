// ═══════════════════════════════════════════════════════════════════════════
// GAME UI — the shared look for every ARCHON game
// Cards, buttons, the private answer box, countdowns and shared wording
// (lang/<locale>/gameui.json). Games keep only their own flavour text.
// ═══════════════════════════════════════════════════════════════════════════
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const i18n = require('../i18n');

// Central emoji registry with a per-call fallback.
// em('trophy','🏆') returns '<:trophy:...>' if configured, else '🏆'.
let EMOJI_REGISTRY = {};
try { EMOJI_REGISTRY = require('../../config/emojis'); } catch { EMOJI_REGISTRY = {}; }
const em = (key, fallback) => EMOJI_REGISTRY[key] || fallback;
// Button-shaped emoji: {id, name, animated} for .setEmoji() on ButtonBuilder.
// Falls back to the Unicode string when the key isn't in the registry.
// Buttons show the standard icon when one is given: a custom emoji on a button breaks the whole message when it is
// missing or not allowed, and looks different from server to server
const emObj = (key, fallback) => {
  const v = EMOJI_REGISTRY[key];
  if (!v) return fallback;
  const m = /^<(a?):(\w+):(\d+)>$/.exec(v);
  return m ? { id: m[3], name: m[2], animated: m[1] === 'a' } : fallback;
};


const LANGS = ['en', 'fr', 'zh', 'ar'];
const COLORS = { info: 0x00d4ff, success: 0x2ecc71, danger: 0xe74c3c, neutral: 0x95a5a6, gold: 0xffd700 };

// Bambara strings aren't written yet, so bm servers get French.
function pickLang(l) {
  if (l === 'bm') l = 'fr';
  return LANGS.includes(l) ? l : null;
}

// Server language when it's set, otherwise the user's Discord locale (slash) or the fallback (prefix).
function langFor(source, fallback) {
  const guildId = source?.guildId ?? source?.guild?.id;
  try {
    const v = source?.client?.getServerSettings?.(guildId)?.language;
    if (v && v !== 'auto' && pickLang(v)) return pickLang(v);
  } catch {}
  if (source?.locale) {
    try { const l = pickLang(i18n.slashLang?.(source)); if (l) return l; } catch {}
  }
  return pickLang(fallback) || 'en';
}

// t(lang)('key') reads the shared gameui strings; t(lang, 'cipher')('key') reads a game's own file.
const t = (lang, ns = 'gameui') => (key, vars) => i18n.t(`${ns}.${key}`, lang, vars);

const clean = (s, max = 32) => String(s ?? '').replace(/[*_`~|\\]/g, '').slice(0, max);
const countdown = (deadline) => `<t:${Math.floor(deadline / 1000)}:R>`; // Discord counts this down live
// Turn a registry emoji string like '<a:name:123>' into the object DJS wants
// for buttons/select options. Plain emoji (e.g. '🎉') pass through unchanged.
const parseEmoji = (s) => {
  if (!s) return undefined;
  const m = /^<(a?):(\w+):(\d+)>$/.exec(String(s));
  if (m) return { animated: m[1] === 'a', name: m[2], id: m[3] };
  return s;
};
// Discord sets consecutive application emojis side by side with no gap, so six pieces (round start, straight
// middle, round end, each filled or empty) read as one continuous bar. Eight segments is the most that fits a phone
// line next to a label and a counter: past that the line wraps and tears the bar in two. Characters remain the
// fallback, for an install where the pieces were never uploaded.
// The bar must never sit inside backticks: inline code shows the emoji as its raw <:name:id> text.
// prefix selects the set of six pieces, so the same drawing serves other colours: bar for the gold one, hp_ok,
// hp_low and hp_crit for a duel's health. An unknown or missing set falls back to characters rather than to holes.
const progressBar = (current, total, size = 8, prefix = 'bar') => {
  const filled = total > 0 ? Math.max(0, Math.min(size, Math.round((current / total) * size))) : 0;
  if (!EMOJI_REGISTRY[`${prefix}_s_on`]) return '▰'.repeat(filled) + '▱'.repeat(Math.max(0, size - filled));
  return Array.from({ length: size }, (_, i) =>
    EMOJI_REGISTRY[`${prefix}_${i === 0 ? 's' : i === size - 1 ? 'e' : 'm'}_${i < filled ? 'on' : 'off'}`]).join('');
};

// One consistent card: author line with the bot avatar, optional title/body/fields, footer, timestamp.
function card(client, { color = COLORS.info, author, title, description, fields, footer } = {}) {
  const e = new EmbedBuilder().setColor(color).setTimestamp();
  if (author) e.setAuthor({ name: author, iconURL: client?.user?.displayAvatarURL?.() });
  if (title) e.setTitle(title);
  if (description) e.setDescription(description);
  if (fields?.length) e.addFields(fields);
  return e.setFooter({ text: footer || 'ARCHON CG-223' });
}

function button(id, label, emoji, style = ButtonStyle.Secondary, disabled = false) {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  const e = require('../emoji-check').pick(emoji);   // a deleted custom emoji would make Discord refuse the whole message
  return e ? b.setEmoji(e) : b;
}
const row = (...components) => new ActionRowBuilder().addComponents(...components.flat().filter(Boolean));

// Standard Answer / Give up row used by solo games.
function answerRow(lang, prefix, enabled = true) {
  const T = t(lang);
  return row(
    button(`${prefix}_answer`, T('btnAnswer'), '🔓', ButtonStyle.Success, !enabled),
    button(`${prefix}_giveup`, T('btnGiveUp'), '🏳️', ButtonStyle.Secondary, !enabled),
  );
}

// Private one-line answer box. The game supplies the title; label and placeholder are shared.
function answerModal(lang, id, title, maxLength = 40) {
  const T = t(lang);
  return new ModalBuilder().setCustomId(id).setTitle(String(title).slice(0, 45)).addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('answer').setLabel(T('answerLabel')).setPlaceholder(T('answerPlaceholder'))
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(maxLength)),
  );
}

// "+25 credits · +8 XP" — what was actually paid.
const rewardText = (lang, { credits = 0, xp = 0 } = {}) => t(lang)(xp ? 'reward' : 'rewardCredits', { credits, xp });   // no "+0 XP" where leveling is off

// Leaderboard lines with medals; rows need { username, points, wins }.
function boardLines(lang, rows) {
  const T = t(lang);
  const medals = ['🥇', '🥈', '🥉'];
  return rows.map((r, i) => T('lbLine', { medal: medals[i] || `**${i + 1}.**`, name: clean(r.username) || T('unknown'), points: r.points, wins: r.wins }));
}

module.exports = {
  LANGS, COLORS, ButtonStyle,
  pickLang, langFor, t, clean, countdown, progressBar, em, emObj, parseEmoji,
  card, button, row, answerRow, answerModal, rewardText, boardLines,
};
