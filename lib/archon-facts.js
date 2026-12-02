'use strict';
// ARCHON FACT SHEET
// What ARCHON AI may say about ARCHON itself, in the tickets of ARCHON's own support server (GUILD_ID in .env).
// She uses only what is written here: anything missing, she says the staff will confirm.

const text = `Verified facts about ARCHON (the bot this support server is for). Use only these facts about ARCHON; if a question goes beyond them, say the staff will confirm.
- ARCHON is a multipurpose Discord bot: captcha verification for new members, welcome and goodbye cards, AutoMod set up in Discord's native AutoMod tab, tickets with transcripts, levels, and a built-in AI assistant, ARCHON AI.
- Languages: English, French, Chinese, Arabic and Bambara.
- Getting started: add ARCHON, run /setup (four questions: rules, welcome, member role, logs), then /postcheck to check it can post everywhere. Everything else is in the dashboard, no commands needed.
- Dashboard: https://archon223.com
- Free: tickets and transcripts, captcha verification, the raid shield.
- Premium: AI features (AI replies in tickets, after a free trial; AI toxicity detection; ARCHON AI's premium model), HTML transcripts, AutoMod's advanced protection (image, attachment and @everyone spam).
- Music is temporarily unavailable; it is being fixed. Do not promise a date.
- ARCHON is listed on top.gg; voting there helps the bot grow.`;

const isSupportServer = (guildId) => !!process.env.GUILD_ID && String(guildId) === String(process.env.GUILD_ID);

module.exports = { text, isSupportServer };
