'use strict';

const { EmbedBuilder, SlashCommandBuilder, PermissionsBitField, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { progressBar } = require('../lib/games/ui');
const { icon } = require('../lib/ui/icons');
const { t } = require('../lib/i18n');
const { pickLang } = require('../lib/pick-lang');
let axios = null;
try { axios = require('axios'); }
catch (e) { console.warn('[LYDIA] axios not installed — AI/web features degraded, but /lydia still registers. Fix: npm i axios'); }


// Lydia's parts live in lib/lydia/ (config, language, prompt, safety, search, models, memory, format)
const { isPremium, getGuildModel, CFG, C, detectTheme } = require('../lib/lydia/config');
const { detectUserLanguage, LANG_NAMES } = require('../lib/lydia/language');
const { SETUP_QUESTION, RULES_QUESTION, buildSystemPrompt } = require('../lib/lydia/prompt');
// The checklist as this admin last saw it in a setup answer (guild:user → { state: { item: done }, at }), so a follow-up
// knows what changed in between: "the updates channel is set now", not "I was wrong, it was already set".
const setupSeen = new Map();
const { scrubSecrets, validateResponse } = require('../lib/lydia/safety');
const { webSearch } = require('../lib/lydia/search');
const { MODEL_POOL, PREMIUM_MODEL, generateAIResponse } = require('../lib/lydia/models');
const { parseAndStoreMemory, parseAndScheduleReminder, handleMemorySubcommand, forgetMemories } = require('../lib/lydia/memory');
const { buildEmbed } = require('../lib/lydia/format');
const { extractFiles, stripFakeLinks } = require('../lib/lydia/files');

const lydiaActions = require('./lydia-actions');
const { isElevated: _isElevated } = (() => { try { return require('./automod'); } catch { return { isElevated: () => false }; } })();

// Short acknowledgements: "ok", "merci", "thanks", "d'accord", "cool", "👍", "haha"… alone, without a question
// In an autonomous support channel she hears every message, so this keeps ordinary chatter away from the model:
// no API call for "lol", "gg" or two members talking to each other. Deliberately generous — the model itself makes
// the real decision and can still stay quiet. A question mark alone is enough to let a message through.
const SUPPORT_WORDS = /\b(archon|bot|commande?s?|setup|config(?:uration)?|premium|ticket|captcha|automod|dashboard|niveaux?|level|welcome|bienvenue|invit(?:e|ation)|aide|help|bug|erreurs?|errors?|probl[eè]mes?|problems?|marche|work(?:s|ing)?|comment|pourquoi|why|how)\b/i;
// A greeting is a closed, stable set of words, unlike support vocabulary, so it is worth listing. Kept short on
// purpose: "salut" is a greeting, "salut, le premium coute combien ?" is a question that happens to open politely.
const GREETING = /^(?:salut|bonjour|bonsoir|coucou|cc|slt|yo|hey|hi+|hello|hola|howdy|wassup|sup|good\s+(?:morning|evening|afternoon)|\u4f60\u597d|\u006d\u0061rhaba|\u0645\u0631\u062d\u0628\u0627|\u0627\u0644\u0633\u0644\u0627\u0645)\b/i;
const isGreeting = (text) => {
  const said = String(text || '').trim();
  return said.length <= 32 && GREETING.test(said);
};

function looksLikeSupport(text) {
  const said = String(text || '').trim();
  if (said.length < 8 || said.length > 1200) return false;
  return said.includes('?') || SUPPORT_WORDS.test(said);
}

const SHORT_ACK = /^(?:ok(?:ay|i|ey)?|d'?accord|dac|merci(?: beaucoup| bien)?|thanks?(?: you)?|thx|ty|cool|super|nice|parfait|top|g[eé]nial|great|good|bien|yes|oui|ouais|yep|yup|lol|mdr|ha(?:ha)+|ah+|oh+|wow|bravo|gg|noted|not[eé]|compris|got it|[\p{Extended_Pictographic}\u200d\ufe0f]+)(?:[\s,!.…]+(?:ok|merci|thanks|chef|boss|bro|frr?|[\p{Extended_Pictographic}\u200d\ufe0f]+))*[\s!.…]*$/iu;



// ─── Plan limits (free: CFG.FREE_* · Premium: none) ─────────────────────────
let _usageReady = false;
function usageTable(db) {
  if (_usageReady || !db) return;
  db.prepare('CREATE TABLE IF NOT EXISTS lydia_usage (user_id TEXT, guild_id TEXT, day TEXT, n INTEGER DEFAULT 0, PRIMARY KEY (user_id, guild_id, day))').run();
  _usageReady = true;
}
const usageDay = () => new Date().toISOString().slice(0, 10);   // UTC: resets at midnight UTC
function usageOf(db, guildId, userId) {
  try {
    usageTable(db);
    const day = usageDay();
    const me = userId ? db.prepare('SELECT n FROM lydia_usage WHERE user_id = ? AND guild_id = ? AND day = ?').get(userId, guildId, day)?.n || 0 : 0;
    const server = db.prepare('SELECT COALESCE(SUM(MIN(n, ?)), 0) AS n FROM lydia_usage WHERE guild_id = ? AND day = ?').get(CFG.FREE_DAILY_LIMIT, guildId, day).n;
    return { me, server };
  } catch { return { me: 0, server: 0 }; }
}
// The server's active channels, the first switched on first (the free plan answers in the first CFG.FREE_CHANNELS)
function activeChannels(client, guild) {
  const ids = Object.keys(client.lydiaChannels || {}).filter((id) => guild.channels.cache.has(id));
  if (ids.length < 2) return ids;
  const since = {};
  try {
    for (const r of client.db.prepare(`SELECT channel_id, updated_at FROM lydia_agents WHERE is_active = 1 AND channel_id IN (${ids.map(() => '?').join(',')})`).all(...ids)) since[r.channel_id] = r.updated_at || 0;
  } catch { /* keep the order found */ }
  return ids.sort((a, b) => (since[a] || 0) - (since[b] || 0));
}
function answeringChannels(client, guild) {
  const all = activeChannels(client, guild);
  return isPremium(client.db, guild.id) ? all : all.slice(0, CFG.FREE_CHANNELS);
}
const serverNoticeDay = new Map();   // guild → the day the "server limit reached" notice was sent

let isLydiaInitialized = false;
const userCooldowns = new Map();
const channelCooldowns = new Map();
const messageProcessingLocks = new Set();

// ═══════════════════════════════════════════════════════════════════════════════
// ANSI COLORS
// ═══════════════════════════════════════════════════════════════════════════════






// ═══════════════════════════════════════════════════════════════════════════════
// BOT NAME DETECTOR
// ═══════════════════════════════════════════════════════════════════════════════

function getBotName(message) {
  return message.guild?.members?.me?.displayName
    || message.client?.user?.displayName
    || message.client?.user?.username
    || 'Archon';
}





// ═══════════════════════════════════════════════════════════════════════════════
// EMBED BUILDER (Updated — multi-embed support, no truncation)
// ═══════════════════════════════════════════════════════════════════════════════

// UI language for the bot's own messages: the server's setting when set (bm -> fr), else the person's language
function _uiLang(client, message, personLang) {
    // Force pickLang to look up the user's mylang preference
    const userId = message.author?.id || message.user?.id;
    const guildId = message.guild?.id || message.guildId;
    return pickLang(client, guildId, message, userId) || personLang || 'en';
}


// ═══════════════════════════════════════════════════════════════════════════════
// MESSAGE HANDLER (Updated — uses new buildEmbed which returns array)
// ═══════════════════════════════════════════════════════════════════════════════


async function handleLydiaMessage(message, client, database) {
  if (!message.guild || message.author.bot) return;

  // Check if Lydia AI is enabled for this server
  const lydiaSettings = client.getServerSettings?.(message.guild.id);
  if (lydiaSettings?.ai_enabled === 0 || lydiaSettings?.aiEnabled === false) return;

  const key = `${message.id}-${message.author.id}`;
  if (messageProcessingLocks.has(key)) return;

  const now = Date.now();
  if (now - (userCooldowns.get(message.author.id) || 0) < CFG.COOLDOWN_TIME) return;
  if (channelCooldowns.has(message.channel.id) && now - channelCooldowns.get(message.channel.id) < CFG.CHANNEL_COOLDOWN) return;
  if (!client.lydiaChannels?.[message.channel.id]) return;
  // A prefix command (".ask …", ".8ball …") is for that command: Lydia doesn't answer it too
  {
    const _prefix = String(lydiaSettings?.prefix || '.');
    const _txt = String(message.content || '');
    if (_prefix && _txt.startsWith(_prefix)) {
      const _cmd = _txt.slice(_prefix.length).trim().split(/\s+/)[0]?.toLowerCase();
      if (_cmd && (client.commands?.get(_cmd) || client.commands?.find?.((c) => Array.isArray(c.aliases) && c.aliases.includes(_cmd)))) return;
    }
  }
  // Only messages addressed to the bot start the cooldowns (any chat in the channel used to block the next real question)
  {
    const _name = (getBotName(message) || 'Archon').toLowerCase();
    const _c = (message.content || '').toLowerCase().trim();
    // Called by name only when it's clearly said TO the bot: the name, then punctuation ("archon, …", "archon?")
    // or a real sentence (3 words or more). "archon bot" said about it to someone else no longer wakes it.
    const _rest = _c.startsWith(_name) ? _c.slice(_name.length) : null;
    const _called = _rest !== null && !/^[\p{L}\p{N}]/u.test(_rest)
      && (/^\s*[,:!?]/.test(_rest) || _rest.trim().split(/\s+/).filter(Boolean).length >= 3);
    // In an autonomous channel she listens to everything; the support gate further down decides whether she speaks.
    if (!(_called || message.mentions?.has(client.user) || client.lydiaAuto?.[message.channel.id])) return;
  }

  // Free plan: she answers in the first CFG.FREE_CHANNELS channels switched on, quietly ignores the others
  if (!answeringChannels(client, message.guild).includes(message.channel.id)) return;

  messageProcessingLocks.add(key);
  userCooldowns.set(message.author.id, now);
  channelCooldowns.set(message.channel.id, now);

  let thinkingMsg = null;
  let searchUsed = false;
  let searchSources = [];

  // The member's own language when the message shows it, else their /mylang or the server language
  const uiLang = _uiLang(client, message, 'en');
  const lang = detectUserLanguage(message.content || '') || uiLang || 'en';

  try {
    const botName = (getBotName(message) || 'Archon').toLowerCase();
    const userName = message.member?.displayName || message.author?.username || 'Unknown';
    // Trimmed, like the gate further up. That one works on the trimmed text and this one did not, so a message
    // opening with a space passed the first and failed here: no answer, and the cooldowns had already been set
    // against the member, which blocked their next question too.
    const raw = (message.content || '').trim();
    const content = raw.toLowerCase();

    const autoHere = !!client.lydiaAuto?.[message.channel.id];
    const addressed = content.startsWith(botName) || message.mentions?.has(client.user);
    // Replying to one of her messages counts as a mention for Discord. That is fine for waking her, but it must not
    // pass for someone actually calling her: in an autonomous channel a reply is just the normal way to go on talking.
    const calledOut = content.startsWith(botName) || !!message.mentions?.has(client.user, { ignoreRepliedUser: true });
    if (!addressed && !autoHere) { messageProcessingLocks.delete(key); return; }
    // Autonomous channel, no explicit call: plain chatter never costs an API call, replies included.
    if (autoHere && !calledOut && !looksLikeSupport(raw)) { messageProcessingLocks.delete(key); return; }
    // Called by name, but with nothing to answer — a greeting or a thank-you. Handled here rather than by the model,
    // which kept greeting back however firmly the instruction was written: her own character prompt tells her to be
    // a warm presence and not a helpdesk, and that wins on a friendly "hi". A short acknowledgement gets silence,
    // anything else gets the one line saying what this channel is for.
    if (autoHere && calledOut && (!looksLikeSupport(raw) || isGreeting(raw.replace(/<@!?\d+>/g, '').trim()))) {
      messageProcessingLocks.delete(key);
      const bare = raw.replace(/<@!?\d+>/g, '').trim();
      if (SHORT_ACK.test(bare)) return;
      await message.reply({
        components: buildEmbed(t('lydia.auto_scope', lang), message, { theme: detectTheme('hello'), lang }),
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return;
    }

    let userPrompt = raw;
    if (content.startsWith(botName)) {
      // "Archon, what time is it?" → the comma belongs to the way she was called, not to the question.
      // Only , and : are dropped: "Archon?" is a whole question on its own and keeps its mark.
      const afterName = raw.slice(botName.length);
      userPrompt = afterName.replace(/^\s*[,:]+\s*/, '').trim() || afterName.trim();
    } else {
      userPrompt = raw.replace(new RegExp(`<@!?${client.user.id}>`), '').trim();
    }

    const theme = detectTheme(userPrompt || 'hello');
    // What the person actually typed, before the quoted message is added below (used to spot a short "ok" / "merci")
    const said = userPrompt.trim();

    // Called directly, she says she is thinking. In an autonomous channel she might end up staying quiet, so she
    // shows nothing until she has something to say: no "thinking" card left behind on a message she ignores.
    if (!autoHere || calledOut) thinkingMsg = await message.reply({
      components: [buildEmbed(null, message, { isThinking: true, theme, lang: uiLang })],
      allowedMentions: { repliedUser: false },
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);
    // Not called: "ARCHON is typing" instead, the same as the ticket assistant. It tells the member an answer is
    // coming, and it fades by itself if she ends up staying quiet, leaving nothing behind in the channel.
    else await message.channel.sendTyping().catch(() => {});

    console.log(`${C.cyan}[LYDIA]${C.reset} ${userName} [${lang}]: ${message.content?.substring(0, 50)} | ${theme.name}`);

    let imageUrl = null;
    if (message.attachments?.size > 0) {
      const att = message.attachments.first();
      if (att.contentType?.startsWith('image/')) imageUrl = att.url;
    }
    // A reply: she reads the message it answers (its words and its picture, ARCHON's own cards included)
    if (message.reference?.messageId) {
      const ref = await message.fetchReference().catch(() => null);
      if (ref) {
        const card = require('../lib/message-text').cardText(ref);
        const quotedText = [String(ref.content || '').trim(), card.text].filter(Boolean).join('\n').replace(/\s+/g, ' ').slice(0, 800);
        if (!imageUrl) imageUrl = [...(ref.attachments?.values?.() || [])].find((a) => /^image\//.test(a.contentType || ''))?.url || card.image || null;
        const who = ref.author ? `${ref.author.globalName || ref.author.username}${ref.author.bot ? ' (a bot)' : ''}` : 'someone';
        if (quotedText || imageUrl) userPrompt = `[Replying to ${who}: "${quotedText || '(a picture)'}"${imageUrl ? ' — the picture is attached' : ''}]\n${userPrompt}`;
      }
    }

    if (!userPrompt.trim()) {
      const staticMsg = t(lang === 'fr' ? 'lydia.greeting_fr' : 'lydia.greeting_en', lang, { user: userName });
      const staticEmbeds = buildEmbed(staticMsg, message, { isError: false, theme, lang });
      if (thinkingMsg) await thinkingMsg.edit({ components: staticEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      else await message.reply({ components: staticEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      messageProcessingLocks.delete(key);
      return;
    }

    let memories = [];
    try {
      memories = database.prepare(`
        SELECT memory_key, memory_value FROM lydia_memory
        WHERE user_id = ? AND guild_id = ? ORDER BY updated_at DESC LIMIT ?
      `).all(message.author.id, message.guild.id, CFG.MAX_MEMORY_PER_USER);   // only what they told her on THIS server
    } catch (e) {}

    // Only ARCHON's owner is "the developer" and sees the owner-only commands. Every server owner used to be
    // introduced as the developer, and the owner was looked up with two Discord API calls on every message.
    const envOwnerId = process.env.OWNER_ID || process.env.DEVELOPER_ID || process.env.BOT_OWNER;
    const isOwner = envOwnerId && message.author.id === envOwnerId ? 'dev' : message.author.id === message.guild.ownerId ? 'server' : null;
    // Free plan: CFG.FREE_DAILY_LIMIT messages per member and CFG.FREE_SERVER_DAILY per server each day.
    // One short notice when a limit is reached, then silence until midnight UTC.
    if (isOwner !== 'dev' && !isPremium(database, message.guild.id)) {
      const day = usageDay();
      const { me, server } = usageOf(database, message.guild.id, message.author.id);
      let notice = null, blocked = false;
      if (me >= CFG.FREE_DAILY_LIMIT) {
        blocked = true;
        if (me === CFG.FREE_DAILY_LIMIT) notice = t('lydia.daily_limit', lang, { n: CFG.FREE_DAILY_LIMIT });
        try { database.prepare('UPDATE lydia_usage SET n = n + 1 WHERE user_id = ? AND guild_id = ? AND day = ?').run(message.author.id, message.guild.id, day); } catch {}
      } else if (server >= CFG.FREE_SERVER_DAILY) {
        blocked = true;
        if (serverNoticeDay.get(message.guild.id) !== day) {
          serverNoticeDay.set(message.guild.id, day);
          notice = t('lydia.server_limit', lang, { n: CFG.FREE_SERVER_DAILY });
        }
      }
      if (blocked) {
        if (thinkingMsg) {
          if (notice) await thinkingMsg.edit({ components: buildEmbed(notice, message, { theme, lang }), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
          else await thinkingMsg.delete().catch(() => {});
        }
        messageProcessingLocks.delete(key);
        return;
      }
      try { database.prepare('INSERT INTO lydia_usage (user_id, guild_id, day, n) VALUES (?, ?, ?, 1) ON CONFLICT(user_id, guild_id, day) DO UPDATE SET n = n + 1').run(message.author.id, message.guild.id, day); } catch {}
    }

    const serverPrefix = client.getServerSettings?.(message.guild.id)?.prefix || process.env.PREFIX || '.';

    let history = [];
    try {
      const rawHistory = database.prepare(`
        SELECT role, content, user_name FROM lydia_conversations
        WHERE channel_id = ? AND guild_id = ? ORDER BY timestamp DESC LIMIT ?
      `).all(message.channel.id, message.guild.id, CFG.MAX_HISTORY);

      rawHistory.reverse();
      // Les messages des membres portent leur nom, mais les réponses d'ARCHON n'en portaient aucun : le modèle ne
      // pouvait pas savoir à qui il avait répondu, et rattachait ses propres propos à la personne qui parle
      // maintenant. Le destinataire se déduit — une réponse suit toujours le message auquel elle répond.
      let destinataire = null;
      for (const turn of rawHistory) {
        const cleanRole = turn.role === 'assistant' ? 'assistant' : 'user';
        if (cleanRole === 'user') destinataire = turn.user_name;
        const cleanContent = cleanRole === 'user'
          ? `${turn.user_name}: ${turn.content}`
          : (destinataire ? `(réponse à ${destinataire}) ${turn.content}` : turn.content);
        if (history.length > 0 && history[history.length - 1].role === cleanRole) {
          history[history.length - 1].content += `\n${cleanContent}`;
        } else {
          history.push({ role: cleanRole, content: cleanContent });
        }
      }
    } catch (e) {
      console.log(`${C.yellow}[HISTORY ERR]${C.reset} ${e.message}`);
    }

    // The commands whose signatures go into the prompt are matched against the last few turns, not only this
    // message. Picked per message, a command named a moment ago fell out of the prompt as soon as the follow-up
    // question did not repeat its name — and the rule that forbids guessing a signature then made ARCHON take
    // back an answer that was right. Her own previous reply carries the command she suggested, so matching on it
    // keeps the signature in view for as long as the subject lasts. setupTalk and rulesTalk below already read
    // history.slice(-4) for the same reason.
    const cmdMatchText = [...history.slice(-4).map((h) => String(h.content || '')), message.content || ''].join(' ');

    const systemPrompt = buildSystemPrompt(botName, userName, message.guild, isOwner, theme, serverPrefix, lang, client.commands?.size || 0, cmdMatchText, client.commands, !!(message.guild?.id && isPremium(database, message.guild.id)),
      // the same totals as the restart card (plugins loaded, slash commands), so Archon never quotes a different number
      client.moduleStats ? { ...client.moduleStats, total: client.commands?.size || client.moduleStats.total, slash: client._slashCount || client.moduleStats.slash } : null);

    let fullSystem = memories.length > 0
      ? `${systemPrompt}\n\n[Your memories about this user]:\n${memories.map(m => `\u2022 ${m.memory_key}: ${m.memory_value}`).join('\n')}`
      : systemPrompt;

    try {
      database.prepare(`
        INSERT INTO lydia_conversations (channel_id, guild_id, user_id, user_name, role, content, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(message.channel.id, message.guild.id, message.author.id, userName, 'user', userPrompt, Math.floor(Date.now() / 1000));
    } catch (dbError) {
      console.log(`${C.yellow}[DB WRITE ERR]${C.reset} Failed to save user message: ${dbError.message}`);
    }

    let searchResults = null;
    // Web search only for questions about the world, not about ARCHON itself (that's in the prompt already).
    // Whole words: "update" used to match "updated", "find" matched "finder", and each one cost a paid search.
    const searchTriggers = /\b(search|google|look up|who is|what is|latest|news|weather|price|today|tonight|this week|score|météo|actualités?|prix|qui est|c'est quoi|aujourd'hui)\b/i;
    const aboutBot = /\b(archon|lydia|command|commande|prefix|préfixe|dashboard|slash)\b|^[./!]/i.test(userPrompt);
    const braveKey = process.env.BRAVE_API_KEY;
    if (braveKey && !aboutBot && searchTriggers.test(userPrompt)) {
      const searchData = await webSearch(userPrompt, braveKey);
      if (searchData) {
        searchResults = searchData.formatted;
        searchSources = searchData.sources;
        searchUsed = true;
      }
    }

    const finalPrompt = searchResults
      ? `[Web search results \u2014 cite sources using [1], [2], etc. when referencing]:\n${searchResults}\n\n[User question]: ${userPrompt}`
      : userPrompt;

    // This server's live facts (lib/lydia-context.js): modules, commands turned off, public channels, Premium, and the
    // asker's own numbers; server managers also get AutoMod, Premium end and open tickets. Nothing from other servers.
    const isManager = !!message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);
    try {
      const ctx = require('../lib/lydia-context');
      fullSystem += `\n\n${ctx.build(client, message.guild, message.member)}`;
      if (isManager) fullSystem += `\n${ctx.forManagers(client, message.guild)}`;
    } catch (e) { console.error('[LYDIA] server facts:', e.message); }

    // Setup questions ("what's left to set up?"): server managers get this server's checklist (lib/setup-checklist.js,
    // the same list /setup shows), read only and without channel or role names. Other members get no configuration.
    // It stays for the follow-up messages too (the last turns were about setup), so Lydia never answers a follow-up
    // without the data and then takes back an answer that was right.
    const setupTalk = SETUP_QUESTION.test(message.content || '') || history.slice(-4).some((h) => SETUP_QUESTION.test(String(h.content || '')));
    if (setupTalk) {
      if (isManager) {
        try {
          const list = require('../lib/setup-checklist');
          const result = list.compute(client, message.guild);
          fullSystem += `\n\n[SERVER SETUP — live data, checked by ARCHON for this very message. It is real and current: rely on it, and never say you can't see the server's setup. Read only: you cannot change any setting and must never say you did. The person asking manages this server. Tell them what is done and what is left, most important first, and for each missing item name the place after the arrow where they fix it. /setup shows the same list with buttons. If it differs from what you said earlier in this conversation, the server changed since: give the current state plainly ("the updates channel is set now"), without apologising or saying you were wrong.]\n${list.summaryText(result, lang)}`;
          // what changed since this admin's previous setup answer (last hour): said first, as progress
          const seenKey = `${message.guild.id}:${message.author.id}`;
          const now = Object.fromEntries(result.items.map((i) => [i.key, i.done]));
          const before = setupSeen.get(seenKey);
          if (before && Date.now() - before.at < 3600_000) {
            const { t } = require('../lib/i18n');
            const name = (k) => t(`setup.check.item_${k}`, lang);
            const fixed = Object.keys(now).filter((k) => now[k] && before.state[k] === false).map(name);
            const broke = Object.keys(now).filter((k) => !now[k] && before.state[k] === true).map(name);
            if (fixed.length || broke.length) {
              const mins = Math.max(1, Math.round((Date.now() - before.at) / 60000));
              fullSystem += `\n[CHANGES since your previous setup answer ${mins} min ago, made by the server's staff in the meantime. Your earlier answer was right at that time.${fixed.length ? ` Now done: ${fixed.join(', ')}.` : ''}${broke.length ? ` No longer done: ${broke.join(', ')}.` : ''} Start by acknowledging these changes briefly (e.g. "Nice, the updates channel is set"), then say what is left.]`;
            }
          }
          setupSeen.set(seenKey, { state: now, at: Date.now() });
          if (setupSeen.size > 500) setupSeen.delete(setupSeen.keys().next().value);
        } catch (e) { console.error('[LYDIA] setup checklist:', e.message); }
      } else {
        fullSystem += `\n\n[The person asking does not manage this server. Do not describe how the server is configured (channels, roles, verification, logs); suggest they ask a server admin, who can see everything with /setup.]`;
      }
    }

    // Rules questions ("sum up the rules"): the server's real rules, from /rules set or the rules channel
    // (lib/rules-text.js). Public to members, so anyone gets them. Kept for follow-ups like the setup checklist.
    const rulesTalk = RULES_QUESTION.test(message.content || '') || history.slice(-4).some((h) => RULES_QUESTION.test(String(h.content || '')));
    if (rulesTalk && message.guild) {
      try {
        const rules = await require('../lib/rules-text').get(client, message.guild);
        fullSystem += rules
          ? `\n\n[SERVER RULES — the real text of this server's rules, read by ARCHON just now from ${rules.where}. Rely on it and never say you can't see the rules. When asked for a summary, give the main points in a few short lines in the member's language, without adding rules that aren't there. Quote a rule only if they ask about a specific one.]\n${rules.text}`
          : `\n\n[This server has no rules ARCHON can read (none saved with /rules set, and no readable rules channel). Say so plainly; an admin can add them with /rules set or set a rules channel in /channels.]`;
      } catch (e) { console.error('[LYDIA] rules:', e.message); }
    }

    // A short acknowledgement ("ok", "merci", "👍") gets a short answer: one line, no new topic.
    // A real question or a longer message keeps the normal length.
    if (SHORT_ACK.test(said)) {
      fullSystem += `\n\n[This message is only a short acknowledgement. Answer in one short sentence (15 words at most), in the same tone and language. Don't bring back earlier topics, don't explain, don't list anything.]`;
    }

    // Autonomous support channel. The scope below holds whether or not she was called: in Discord's eyes replying
    // to one of her messages is a mention, so letting a mention lift the scope would have reopened the channel.
    if (autoHere) {
      // Only the hand-written facts here: the prompt above already carries the command list and the recent changes
      // (lib/lydia/prompt.js). The whole sheet belongs to the ticket assistant, which has no such base knowledge.
      try {
        fullSystem += `\n\n${require('../lib/archon-facts').text}`;
      } catch (e) { console.error('[LYDIA] ARCHON facts:', e.message); }
      // Written as an override, not as an addition. BOT_KNOWLEDGE opens with "You are not a helpdesk bot. You are a
      // sharp, warm presence", so a polite instruction appended at the end loses: she greeted back and offered to
      // keep chatting. In this one channel that framing has to be replaced outright, and said to be replaced.
      fullSystem += `\n\n[CHANNEL OVERRIDE — this takes precedence over the role described above, wherever the two disagree.
You are in ARCHON's support channel. Here you are a support desk and nothing else, whatever that role says about not being a helpdesk bot.
You only ever talk about ARCHON itself: what it does, one of its commands, a setting, Premium, something of ARCHON's that is not working.
Never greet back, never say how you are, never ask a social question, never offer to carry on chatting. No small talk at all, not even when someone greets you first, speaks to you by name or is friendly.
Use only the verified facts about ARCHON. If the answer is not among them, say the staff will confirm rather than guessing.
This channel's history is shared by everyone, so the messages before this one may be other people talking to each other or reacting to you. Your own past replies are marked "(réponse à NAME)": that reply was addressed to NAME, not to whoever is speaking now. Never apologise to one member for something you said to another, and never bring up what you told someone else unless the current member asks about it. Judge the message in front of you on its own: it is a follow-up only if it asks something further about ARCHON. A tease, a greeting, a reaction to you ("nothing to say?", "ok", "lol"), or a remark meant for another member is not a question about ARCHON.
When you do answer: 2 to 4 short sentences, in the language of the member's message, no headers, and nothing after the answer.
${calledOut
  ? 'This member called you by name, so never leave them without a word. If their message is not about ARCHON, including a greeting, reply with one short sentence saying that here you only answer questions about ARCHON, and stop there.'
  : 'Nobody called you, so you also decide whether to speak at all. When you should not answer, reply with exactly SILENCE and nothing else.'}]`;
    }

    const aiResult = await generateAIResponse(fullSystem, finalPrompt, history, imageUrl, theme, message.guild?.id ?? null);

    if (!aiResult) {
      const errorMsg = !process.env.OPENROUTER_API_KEY ? t('lydia.ai_no_key', lang) : t('lydia.ai_unavailable', lang);
      const errorEmbeds = buildEmbed(errorMsg, message, { isError: true, theme, lang });
      if (thinkingMsg) await thinkingMsg.edit({ components: errorEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      else await message.reply({ components: errorEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      messageProcessingLocks.delete(key);
      return;
    }

    let { content: aiReply, model, latency, tokens } = aiResult;
    // Le marqueur "(réponse à NOM)" ne sert qu'à l'historique. Si le modèle le recopie, on l'enlève ici, avant le
    // test SILENCE et avant l'envoi : sinon il s'afficherait sur la carte et masquerait le mot SILENCE.
    if (typeof aiReply === 'string') aiReply = aiReply.replace(/^[ \t]*\(réponse à [^\n]*?\)[ \t]*/gim, '');

    // She judged the message was not for her. Anything starting with SILENCE counts, even when the model adds its
    // reasons: in this channel, quiet wins. Called directly, she is never left mute — she says what this channel is for.
    if (autoHere && /^\s*SILENCE\b/i.test(String(aiReply || ''))) {
      if (!calledOut) {
        console.log(`${C.cyan}[LYDIA AUTO]${C.reset} silent in #${message.channel?.name || message.channel.id}`);
        messageProcessingLocks.delete(key);
        return;
      }
      aiReply = t('lydia.auto_scope', lang);
    }

    const validation = validateResponse(aiReply, lang);
    let safeReply = validation.cleaned;
    if (validation.ok !== false && message.guild && typeof safeReply === 'string') {
      try {
        safeReply = await lydiaActions.handleIntent({ reply: safeReply, message, client, db: database, isPremium, isElevated: _isElevated, lang: uiLang });
      } catch (e) { console.log('[LYDIA ACTION] error:', e.message); }
    }
    if (!validation.ok) {
      console.log(`${C.yellow}[HALLUCINATION REPLACED]${C.reset} Reason: ${validation.reason}`);
    }

    safeReply = scrubSecrets(safeReply);



    const cleanReply = safeReply
      .replace(/\[MEMORY:\s*[^|]+?\s*\|\s*[^\]]+?\s*\]/g, '')
      .replace(/\[REMIND:[^\]]*\]/g, '')
      .trim();

    try {
      database.prepare(`
        INSERT INTO lydia_conversations (channel_id, guild_id, user_id, user_name, role, content, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(message.channel.id, message.guild.id, client.user.id, botName, 'assistant', safeReply, Math.floor(Date.now() / 1000));
    } catch (e) {}

    parseAndStoreMemory(safeReply, message.author.id, database, message.guild.id);   // memories belong to this server
    // The tags are read from the reply before they are stripped (they were stripped first, so no reminder was ever set)
    parseAndScheduleReminder(safeReply, message.author.id, message.channel.id, client, database, message.guild.id);
    // Files asked for: [FILE:name] + code block become real attachments; invented download links lose their link
    const { text: withoutFiles, files } = extractFiles(cleanReply);
    const finalReply = stripFakeLinks(withoutFiles);

    // NEW — buildEmbed now returns array of embeds (multi-embed support)
    const finalEmbeds = buildEmbed(finalReply, message, {
      isError: false, theme, model, latency, tokens, sources: searchSources, lang
    });
    const { AttachmentBuilder, FileBuilder } = require('discord.js');
    const attachments = files.map((f) => new AttachmentBuilder(Buffer.from(f.content, 'utf8'), { name: f.name }));
    const fileParts = files.map((f) => new FileBuilder().setURL(`attachment://${f.name}`));   // V2 shows files through File parts
    const payload = { components: [...finalEmbeds, ...fileParts], files: attachments, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
    if (files.length) console.log(`[LYDIA] guild=${message.guild?.id} sent ${files.length} file(s): ${files.map((f) => f.name).join(', ')}`);

    if (thinkingMsg) await thinkingMsg.edit(payload);
    else await message.reply(payload);

    if (client.botStats && message.guild) {
      client.botStats.onLydiaChatProcessed?.(database, message.guild.id);
    }

  } catch (err) {
    console.error(`${C.red}[LYDIA]${C.reset} ${err.message}`);
    const errorEmbeds = buildEmbed(t('lydia.ai_error', lang), message, { isError: true });
    if (thinkingMsg) await thinkingMsg.edit({ components: errorEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
    else await message.reply({ components: errorEmbeds, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
  } finally {
    messageProcessingLocks.delete(key);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// PRUNE
// ═══════════════════════════════════════════════════════════════════════════════

function pruneOldConversations(database) {
  try {
    const result = database.prepare(`
      DELETE FROM lydia_conversations WHERE timestamp < ?
    `).run(Math.floor(Date.now() / 1000) - (7 * 86400));
    if (result.changes > 0) console.log(`${C.green}[LYDIA]${C.reset} ${result.changes} old messages pruned`);
  } catch (e) {}
}

// ═══════════════════════════════════════════════════════════════════════════════
// TOGGLE HANDLER
// ═══════════════════════════════════════════════════════════════════════════════

// ─── The /lydia card: state here, active channels, plan and today's use, with buttons ───
function statusCard(client, guild, channelId, userId, member, lang, notice) {
  const L = (k, v) => t('lydia.' + k, lang, v || {});
  const where = guild.channels.cache.get(channelId) || guild;
  const I = (k) => icon(k, where);
  const ss = client.getServerSettings?.(guild.id) || {};
  const serverOff = ss.ai_enabled === 0 || ss.aiEnabled === false;
  const premium = isPremium(client.db, guild.id);
  const active = activeChannels(client, guild);
  const answering = premium ? active : active.slice(0, CFG.FREE_CHANNELS);
  const on = active.includes(channelId);
  const auto = !!client.lydiaAuto?.[channelId];
  // The autonomous button exists on ARCHON's own support server only; no other server can see or press it.
  const supportServer = (() => { try { return require('../lib/archon-facts').isSupportServer(guild.id); } catch { return false; } })();
  const bot = guild.members.me?.displayName || client.user?.username || 'Archon';
  const chName = guild.channels.cache.get(channelId)?.name;

  let state;
  if (serverOff) state = `${I('warn')} ${L('c_server_off')}`;
  else if (on && !answering.includes(channelId)) state = `${I('warn')} ${L('c_not_answering', { n: CFG.FREE_CHANNELS, list: answering.map((id) => `<#${id}>`).join(', ') })}`;
  else if (on && auto) state = `${I('on')} ${L('c_auto')}\n-# ${L('c_auto_desc')}`;
  else if (on) state = `${I('on')} ${L('c_on')}\n-# ${L('how_mention', { bot })}`;
  else state = `${I('off')} ${L('c_off')}`;

  const head = [
    notice ? `-# ${notice}` : null,
    `-# ${guild.name}${chName ? ` · #${chName}` : ''}`,
    `## ${I('sparkle')} ARCHON AI`,
    state,
  ].filter(Boolean).join('\n');

  const list = active.length ? active.slice(0, 10).map((id) => `<#${id}>`).join(', ') + (active.length > 10 ? '…' : '') : L('c_none');
  const lines = [`${I('ch_title')} **${L('c_channels')}** · ${list}${premium ? '' : ` ${L('c_count', { n: Math.min(active.length, CFG.FREE_CHANNELS), max: CFG.FREE_CHANNELS })}`}`];
  if (premium) {
    let model = PREMIUM_MODEL.name;
    try { const m = getGuildModel(client.db, guild.id); if (m && m !== 'auto') model = MODEL_POOL.find((x) => x.id === m)?.name || model; } catch {}
    lines.push(`${I('star')} **${L('c_premium')}** · ${L('c_premium_desc', { model })}`);
  } else {
    const use = usageOf(client.db, guild.id, userId);

    lines.push(`${I('gift')} **${L('c_free')}** · ${L('c_free_desc', { n: CFG.FREE_DAILY_LIMIT })}`);
    lines.push(`${L('c_today', { used: Math.min(use.server, CFG.FREE_SERVER_DAILY), max: CFG.FREE_SERVER_DAILY })}\n${progressBar(use.server, CFG.FREE_SERVER_DAILY, 8)}`);
    lines.push(`-# ${L('c_reset', { me: Math.min(use.me, CFG.FREE_DAILY_LIMIT), max: CFG.FREE_DAILY_LIMIT })}`);
  }

  const row = new ActionRowBuilder();
  if (member && require('../lib/access').can(member, 'settings').ok) {
    row.addComponents(on
      ? new ButtonBuilder().setCustomId(`lyd:toggle:${channelId}`).setStyle(ButtonStyle.Danger).setLabel(L('btn_off_here')).setEmoji(I('off'))
      : new ButtonBuilder().setCustomId(`lyd:toggle:${channelId}`).setStyle(ButtonStyle.Success).setLabel(L('btn_on_here')).setEmoji(I('on')));
  }
  if (supportServer && on && member && require('../lib/access').can(member, 'settings').ok) {
    row.addComponents(new ButtonBuilder().setCustomId(`lyd:auto:${channelId}`)
      .setStyle(auto ? ButtonStyle.Danger : ButtonStyle.Primary)
      .setLabel(L(auto ? 'btn_auto_off' : 'btn_auto_on'))
      .setEmoji(I(auto ? 'off' : 'sparkle')));
  }
  row.addComponents(
    new ButtonBuilder().setCustomId('lyd:mem').setStyle(ButtonStyle.Secondary).setLabel(L('btn_memory')).setEmoji(I('brain')),
    new ButtonBuilder().setCustomId('lyd:forget').setStyle(ButtonStyle.Secondary).setLabel(L('btn_forget')).setEmoji(I('clear')),
  );
  const items = [{ text: head }, { rule: true }, { text: lines.join('\n') }, { row }];
  if (!premium) items.push({ text: `-# ${L('c_upsell')}` });
  return require('../lib/games/v2').card(serverOff ? 0xBA7517 : on ? 0x1D9E75 : 0x95a5a6, items);
}

// Switches autonomous mode on or off in one channel: there she answers support questions without being called.
// Only ARCHON's own support server can reach this (the button is not drawn anywhere else).
function setAuto(client, guild, channelId, on, lang) {
  const L = (k, v) => t('lydia.' + k, lang, v || {});
  if (!client.lydiaAuto) client.lydiaAuto = {};
  if (!!client.lydiaAuto[channelId] === !!on) return null;
  // The database decides, not the card. This used to set the map and report success whatever the write did, so a
  // write that changed no row still looked like it had worked — until the next restart reloaded the map from the
  // database and the channel was quietly back to normal, with nothing on screen ever having said so.
  let saved = false;
  try {
    const r = client.db?.prepare('UPDATE lydia_agents SET auto_reply = ?, updated_at = ? WHERE channel_id = ?')
      .run(on ? 1 : 0, Date.now(), channelId);
    saved = !!r && r.changes > 0;
    if (!saved) console.error(`[LYDIA] auto_reply: no row for channel ${channelId}, nothing saved`);
  } catch (e) { console.error('[LYDIA] auto_reply write:', e.message); }
  if (!saved) return { error: L('auto_failed') };
  if (on) client.lydiaAuto[channelId] = true; else delete client.lydiaAuto[channelId];
  return { ok: L(on ? 'auto_on' : 'auto_off') };
}

// Switches her on or off in one channel. Returns the notice to show, or null when nothing changed.
function setChannel(client, guild, channelId, on, lang) {
  const L = (k, v) => t('lydia.' + k, lang, v || {});
  if (!client.lydiaChannels) client.lydiaChannels = {};
  if (on) {
    if (client.lydiaChannels[channelId]) return null;
    if (!isPremium(client.db, guild.id)) {
      const active = activeChannels(client, guild);
      if (active.length >= CFG.FREE_CHANNELS) return { error: L('n_limit_channels', { n: CFG.FREE_CHANNELS, list: active.map((id) => `<#${id}>`).join(', ') }) };
    }
    client.lydiaChannels[channelId] = true;
    try { client.db?.prepare('INSERT OR REPLACE INTO lydia_agents (channel_id, agent_key, is_active, updated_at) VALUES (?, ?, 1, ?)').run(channelId, 'default', Math.floor(Date.now() / 1000)); } catch {}
    return { ok: L('n_on') };
  }
  if (!client.lydiaChannels[channelId]) return null;
  delete client.lydiaChannels[channelId];
  // Autonomous mode goes with it: switching the channel back on later must not quietly bring it back.
  if (client.lydiaAuto) delete client.lydiaAuto[channelId];
  try { client.db?.prepare('UPDATE lydia_agents SET is_active = 0, auto_reply = 0 WHERE channel_id = ?').run(channelId); } catch {}
  return { ok: L('n_off') };
}

// .lydia on/off/status (prefix) — kept for those who type it
async function handleLydiaToggle(client, channelId, guildId, userId, action, respondFn = null) {
  const lang = pickLang(client, guildId, null, userId) || 'en';
  const guild = client.guilds.cache.get(guildId);
  if (!guild || !guild.channels.cache.has(channelId)) {
    if (respondFn) await respondFn({ content: t('lydia.lydia_channel_missing', lang), flags: 64 });
    return;
  }
  const member = await guild.members.fetch(userId).catch(() => null);
  let notice = null;
  if (action === 'on' || action === 'off') {
    const r = setChannel(client, guild, channelId, action === 'on', lang);
    notice = !r ? `${icon('info', guild)} ${t(action === 'on' ? 'lydia.lydia_on_already' : 'lydia.lydia_off_already', lang)}`
      : r.error ? `${icon('no', guild)} ${r.error}` : `${icon('ok', guild)} ${r.ok}`;
  }
  if (respondFn) await respondFn(statusCard(client, guild, channelId, userId, member, lang, notice));
}

// Buttons on the card: lyd:toggle:<channel> (admins), lyd:mem, lyd:forget
async function handleComponent(ix, client) {
  if (!ix.guild) return;
  const lang = pickLang(client, ix.guildId, ix, ix.user.id) || 'en';
  const [, act, channelId] = ix.customId.split(':');
  if (act === 'mem') return handleMemorySubcommand(ix, client.db, true, client);
  if (act === 'forget') return forgetMemories(ix, client.db, client);
  if (act === 'auto') {
    const no = require('../lib/access').deny(ix.member, 'settings', lang);
    if (no) return ix.reply({ content: no, flags: 64, allowedMentions: { parse: [] } });
    // Checked again here: a button from an older card must not switch this on anywhere else.
    let allowed = false;
    try { allowed = require('../lib/archon-facts').isSupportServer(ix.guild.id); } catch {}
    if (!allowed || !client.lydiaChannels?.[channelId]) return ix.update(statusCard(client, ix.guild, channelId, ix.user.id, ix.member, lang, null));
    const r = setAuto(client, ix.guild, channelId, !client.lydiaAuto?.[channelId], lang);
    const notice = r?.error ? `${icon('no', ix)} ${r.error}` : r?.ok ? `${icon('ok', ix)} ${r.ok}` : null;
    return ix.update(statusCard(client, ix.guild, channelId, ix.user.id, ix.member, lang, notice));
  }
  if (act === 'toggle') {
    const no = require('../lib/access').deny(ix.member, 'settings', lang);
    if (no) return ix.reply({ content: no, flags: 64, allowedMentions: { parse: [] } });
    const on = !!client.lydiaChannels?.[channelId];
    const r = setChannel(client, ix.guild, channelId, !on, lang);
    const notice = r?.error ? `${icon('no', ix)} ${r.error}` : r?.ok ? `${icon('ok', ix)} ${r.ok}` : null;
    return ix.update(statusCard(client, ix.guild, channelId, ix.user.id, ix.member, lang, notice));
  }
}


// ═══════════════════════════════════════════════════════════════════════════════
// SETUP
// ═══════════════════════════════════════════════════════════════════════════════

function setupLydia(client, database) {
  if (!client || !database || isLydiaInitialized) return;
  isLydiaInitialized = true;

  try {
    database.prepare(`
      CREATE TABLE IF NOT EXISTS lydia_keys (
        guild_id TEXT NOT NULL, service TEXT NOT NULL,
        api_key TEXT NOT NULL, set_by TEXT,
        set_at INTEGER DEFAULT (strftime('%s', 'now')),
        PRIMARY KEY (guild_id, service)
      )
    `).run();

    database.prepare(`
      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_tag TEXT,
        guild_id TEXT, channel_id TEXT NOT NULL, message TEXT NOT NULL,
        execute_at INTEGER NOT NULL, delivered INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (strftime('%s', 'now'))
      )
    `).run();

    try {
      const cols = database.prepare('PRAGMA table_info(reminders)').all().map(c => c.name);
      if (!cols.includes('user_tag')) {
        database.prepare('ALTER TABLE reminders ADD COLUMN user_tag TEXT').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Added user_tag to reminders`);
      }
      if (!cols.includes('guild_id')) {
        database.prepare('ALTER TABLE reminders ADD COLUMN guild_id TEXT').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Added guild_id to reminders`);
      }
      if (!cols.includes('delivered')) {
        database.prepare('ALTER TABLE reminders ADD COLUMN delivered INTEGER DEFAULT 0').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Added delivered to reminders`);
      }
      if (!cols.includes('created_at')) {
        database.prepare('ALTER TABLE reminders ADD COLUMN created_at INTEGER DEFAULT (strftime("%s", "now"))').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Added created_at to reminders`);
      }
      if (cols.includes('status') && !cols.includes('delivered')) {
        console.log(`${C.yellow}[MIGRATION]${C.reset} Old reminders schema detected \u2014 migrating...`);
        database.prepare('ALTER TABLE reminders RENAME TO reminders_old').run();
        database.prepare(`
          CREATE TABLE reminders (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_tag TEXT,
            guild_id TEXT, channel_id TEXT NOT NULL, message TEXT NOT NULL,
            execute_at INTEGER NOT NULL, delivered INTEGER DEFAULT 0,
            created_at INTEGER DEFAULT (strftime('%s', 'now'))
          )
        `).run();
        database.prepare(`
          INSERT INTO reminders (id, user_id, channel_id, message, execute_at, delivered)
          SELECT id, user_id, channel_id, message, execute_at,
            CASE WHEN status = 'completed' THEN 1 ELSE 0 END
          FROM reminders_old
        `).run();
        database.prepare('DROP TABLE reminders_old').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Reminders table migrated successfully`);
      }
    } catch (migrateErr) {
      console.log(`${C.yellow}[MIGRATION]${C.reset} Reminders migration check: ${migrateErr.message}`);
    }

    database.prepare(`
      CREATE TABLE IF NOT EXISTS lydia_memory (
        user_id TEXT, guild_id TEXT NOT NULL DEFAULT '', memory_key TEXT, memory_value TEXT, updated_at INTEGER,
        PRIMARY KEY (user_id, guild_id, memory_key)
      )
    `).run();

    database.prepare(`
      CREATE TABLE IF NOT EXISTS lydia_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT, guild_id TEXT, user_id TEXT, user_name TEXT,
        role TEXT, content TEXT, timestamp INTEGER
      )
    `).run();

    database.prepare(`
      CREATE TABLE IF NOT EXISTS lydia_agents (
        channel_id TEXT PRIMARY KEY, agent_key TEXT,
        is_active INTEGER DEFAULT 0, auto_reply INTEGER DEFAULT 0, updated_at INTEGER
      )
    `).run();

    // auto_reply: in this channel she answers support questions without being called. Only ARCHON's own support
    // server can switch it on (the button is hidden everywhere else). Added here for databases made before it existed.
    try {
      const acols = database.prepare('PRAGMA table_info(lydia_agents)').all().map((c) => c.name);
      if (!acols.includes('auto_reply')) database.exec('ALTER TABLE lydia_agents ADD COLUMN auto_reply INTEGER DEFAULT 0');
    } catch (e) { console.error('[LYDIA] auto_reply column:', e.message); }

    // Memories are kept per server (they used to follow a member everywhere, so what they told Lydia on one server
    // could come up on another). Older rows keep guild_id '': listed in the member's memory card, never used in answers.
    try {
      const mcols = database.prepare('PRAGMA table_info(lydia_memory)').all().map(c => c.name);
      if (!mcols.includes('guild_id')) {
        database.exec(`
          CREATE TABLE lydia_memory_v2 (user_id TEXT, guild_id TEXT NOT NULL DEFAULT '', memory_key TEXT, memory_value TEXT, updated_at INTEGER DEFAULT 0, PRIMARY KEY (user_id, guild_id, memory_key));
          INSERT OR IGNORE INTO lydia_memory_v2 (user_id, guild_id, memory_key, memory_value, updated_at) SELECT user_id, '', memory_key, memory_value, updated_at FROM lydia_memory;
          DROP TABLE lydia_memory;
          ALTER TABLE lydia_memory_v2 RENAME TO lydia_memory;`);
        console.log(`${C.green}[MIGRATION]${C.reset} Lydia memories are now kept per server`);
      }
    } catch (e) { console.error(`${C.red}[MIGRATION]${C.reset} lydia_memory:`, e.message); }

    try {
      const cols = database.prepare('PRAGMA table_info(lydia_conversations)').all().map(c => c.name);
      if (!cols.includes('guild_id')) {
        database.prepare('ALTER TABLE lydia_conversations ADD COLUMN guild_id TEXT').run();
        console.log(`${C.green}[MIGRATION]${C.reset} Added guild_id to lydia_conversations`);
      }
    } catch (e) {}

    client.lydiaChannels = {};
    const active = database.prepare('SELECT channel_id FROM lydia_agents WHERE is_active = 1').all();
    for (const ch of active) client.lydiaChannels[ch.channel_id] = true;

    // The channels where she speaks without being called. Empty on every server but ARCHON's own support server.
    client.lydiaAuto = {};
    try {
      for (const ch of database.prepare('SELECT channel_id FROM lydia_agents WHERE is_active = 1 AND auto_reply = 1').all()) {
        client.lydiaAuto[ch.channel_id] = true;
      }
      const _n = Object.keys(client.lydiaAuto).length;
      if (_n) console.log(`${C.cyan}[LYDIA]${C.reset} ${_n} autonomous channel(s) loaded`);
    } catch (e) { console.error('[LYDIA] autonomous channels:', e.message); }

    // Reminders are delivered by plugins/reminder.js tick() (every 30 s)

    setInterval(() => pruneOldConversations(database), 86400000);

    console.log(`${C.green}[LYDIA]${C.reset} ${active.length} channels restored. ${Object.keys(LANG_NAMES).length} languages supported. Ready!`);
  } catch (err) {
    console.error(`${C.red}[LYDIA INIT]${C.reset} ${err.message}`);
    isLydiaInitialized = false;
    return;
  }

  client.on('messageCreate', async (message) => {
    if (!message || message.author?.bot) return;
    try {
      await handleLydiaMessage(message, client, database);
    } catch (eventErr) {
      console.error(`${C.red}[LYDIA]${C.reset} ${eventErr.message}`);
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMMAND HANDLERS
// ═══════════════════════════════════════════════════════════════════════════════

async function runLydiaCommand(client, message, args, database, serverSettings, usedCommand) {
    const guildId = message.guild?.id ?? 'DM';
  if (!message.guild) return;
  const lang = serverSettings?.language && serverSettings.language !== 'auto' ? serverSettings.language : 'en';
  const sub = args[0]?.toLowerCase() || 'status';
  if (sub === 'memory') return await handleMemorySubcommand(message, database, false, client);
  if (sub === 'forget') return await forgetMemories(message, database, client);
  // switching Lydia on or off is a server setting: Manage Server (lib/access); the card itself is for everyone
  if (sub === 'on' || sub === 'off') { const _no = require('../lib/access').deny(message.member, 'settings', lang); if (_no) return message.reply({ content: _no, allowedMentions: { parse: [] } }).catch(() => {}); }


  if (!['on', 'off', 'status'].includes(sub)) return;
  await handleLydiaToggle(client, message.channel.id, message.guild.id, message.author.id, sub, async (payload) => message.reply(payload));
}

const slashCommand = new SlashCommandBuilder()
  .setName('archon')
  .setDescription('\u{2728} ARCHON AI in this channel: state, limits, your memory')
  .setDescriptionLocalizations({ fr: '\u{2728} L\u2019IA Archon dans ce salon : \u00e9tat, limites, ta m\u00e9moire' });

// /lydia: the card, privately. Admins get the switch for this channel; everyone gets their memory buttons.
async function executeSlashCommand(interaction, client) {
  const lang = pickLang(client, interaction.guildId, interaction, interaction.user.id) || 'en';
  if (!interaction.guild) return interaction.reply({ content: t('lydia.no_guild', lang), flags: 64 });
  return interaction.reply({ ...statusCard(client, interaction.guild, interaction.channelId, interaction.user.id, interaction.member, lang), flags: MessageFlags.IsComponentsV2 | 64 });
}

// ═══════════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

module.exports = {
  name: 'lydia',
  aliases: ['archon', 'ai', 'neural'],
  description: '\u{1F9E0} Friendly AI assistant \u2014 multilingual, remembers facts, web-enabled',
  category: 'AI',
  cooldown: 5000,
  run: runLydiaCommand,
  MODEL_POOL,
  execute: executeSlashCommand,
  data: slashCommand,
  handleComponent,
  setChannel,
  activeChannels,
  usageOf,
  CFG,
  setupLydia,
  webSearch,
  generateAIResponse,
  detectUserLanguage,
  validateResponse,
  scrubSecrets,
};

console.log(`${C.green}[LYDIA]${C.reset} AI Engine v2.6 loaded — Beautiful formatting | Anti-hallucination | ${Object.keys(LANG_NAMES).length} languages | Model fallback | Response cache`);
