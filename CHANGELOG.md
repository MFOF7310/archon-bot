# Changelog

What changed in ARCHON CG-223, in plain language. These are the same notes `/changelog` shows in Discord
(in English, French, Chinese and Arabic). This file is generated from `config/changelog.json`: edit that file,
then run `node scripts/changelog-md.js`.

## 3.6.0 · 2026-12-23

_Rules and an AutoMod that fit your server_

**New**
- /rules: a new card that keeps your own layout, rules written with AI that say why, and a button to go back to the previous version.
- AutoMod: pick one of three levels, Essential, Community or Strict. Servers already set up keep their rules.
- Dashboard: a short list shows what isn't set up yet, next to what is broken.
- Level-up messages change with the moment: a first level, a new rank, several levels at once.

**Improved**
- AutoMod is gentler: outside Strict, a first fault is only a warning. Scams are still timed out at once.
- /setup is fully in Chinese and Arabic, and sends you a copy of your settings before a reset.
- /scrim: a new card, and dates written your way, like "9 PM" or "tomorrow".
- Giveaways are set up in a single form.

**Fixed**
- The streak shield really protects one missed day now.
- Replying to one of ARCHON AI's messages gets an answer again on every server.
- Ordinary links ending in .ml, .ga or .ru are no longer taken for scams.

## 3.5.0 · 2026-11-29

_ARCHON AI, free captcha and smarter tickets_

**New**
- Lydia is now ARCHON AI: /archon replaces /lydia.
- Captcha verification and raid protection are now free for every server.
- Tickets: ARCHON AI can answer first, right away or after 2, 5 or 10 minutes without staff (Premium, with a free trial), and the member gets the transcript.
- Appeals: a member sanctioned by ARCHON can appeal from their DMs.
- Server log: deleted and edited messages, and bans or kicks done outside ARCHON.

**Improved**
- /setup asks only what's missing and can restore a copy of your settings.
- /ban is simpler, /unban finds the person by name, and /warn fits on one record card.
- Vote leaderboard (this month or all time), and vote rewards show in /credit balance.
- /anime and /tts are gone: almost nobody used them.

**Fixed**
- /claim, /mute, /ban and /slowmode no longer show "The application did not respond".
- Games no longer give XP where levels are turned off.

## 3.4.0 · 2026-11-19

_Archon AI everywhere: in your DMs and on any message_

**New**
- Ask Archon: /ask a question anywhere, or long-press any message → Apps → Ask Archon. 20 answers a day per person.
- Add ARCHON to your account: /avatar, /lyrics, /translate, /define, /anime, /meme, /slap and more work in your DMs and in any server.
- New /rules: a panel that updates itself, a Translate button, an optional accept role, and icons in your rules. Archon can sum up the rules when asked.
- /global: your balance across servers and sending credits from one server to another (5 % fee).
- The raid shield can act on its own: time out, kick or ban new arrivals during a raid (dashboard; free for every server since 3.5.0).

**Improved**
- Fresh cards for /image, /lyrics, /quote, /use, /define, /calc, /youtube, /qr, /url, /contact, /autoreply, .pin and the server info commands. Their buttons no longer stop working after a minute.
- YouTube and TikTok alerts show more (viewers, length, views), reach every server that follows the channel, and catch new TikTok videos.
- More moderation settings in the dashboard: AutoMod allowed links, sensitivity, its log channel and what happens after warnings. Vote cards can go to a channel of your choice.
- A new server gets one reminder 24 hours after adding ARCHON if its basic setup is still missing.

**Fixed**
- /use: an item stays on the server where it was bought, and a double tap can’t spend it twice.
- Tic-tac-toe: both players bet when the challenge is accepted; a draw or an abandoned game gives the stakes back.
- /define, /calc functions (sqrt, round…), /autoreply clear and the pin archive’s Unpin button work again; .membercount shows real numbers.

## 3.3.0 · 2026-11-13

_Sending credits is now one tap away_

**New**
- /credit has a Send button: pick a member, type the amount, done. /transfer and .pay ask you to confirm first.
- Daily bonus reminders: tap Remind me tomorrow on /claim and you get one DM when it's ready.
- AutoMod appeals work from the button on the warning, in your language.

**Improved**
- New look for /claim, /credit, giveaways and appeals: one clear card, ARCHON gold.
- Your balance shows your place on the server and your last transfers, in the server's own currency.
- The daily bonus uses the amount set in the dashboard. AutoMod is gentler: 5 messages in 5 seconds before it steps in.

**Fixed**
- Credits earned just before a payment or a purchase are no longer lost.
- Nobody can win the same giveaway twice, and an empty giveaway gives the credits back.
- One spam burst gives one AutoMod strike instead of one per message.

## 3.2.0 · 2026-11-11

**New**
- /invest is now a card with Claim, Invest and Refresh buttons. Each stake grows up to +10 %.
- /mylang lets you pick your language in one tap, separately for each server and for DMs.
- Dashboard: a new Overview with a to-do list and your key numbers, plus ticket response times.
- Update announcements: pick an updates channel and new versions are posted there automatically.

**Improved**
- /bot activity shows the last 7 days with the trend and the top commands.
- The AutoMod daily summary arrives at 21:00 in your server's own time zone.
- Tickets keep their number after a restart, and categories accept custom emojis.
- /setloadout accepts every CODM weapon, with suggestions as you type.
- Telegram: downloads, games, economy and group moderation were redesigned.

**Fixed**
- Verification by DM answers again.
- One level-up announcement instead of two, and turning leveling off really stops XP.
- Lydia switches to another model when one is busy on free servers.
- The bot's audit log and activity counts are accurate again.

## 3.1.2 · 2026-10-10

**New**
- A redesigned welcome card with character art and a clickable /help link.
- Owners choose the channels where Lydia answers, right from the dashboard.

**Improved**
- The invite link asks only for the permissions ARCHON really uses.
- Removing ARCHON keeps your settings for 7 days, so inviting it back keeps your setup.

**Fixed**
- Premium status is shown correctly when it has lapsed.
- Missing Arabic, Bambara and Chinese translations were added.

## 3.1.0 · 2026-09-22

**New**
- Owners can now pick exactly which channels Lydia AI responds in, right from the Dashboard — no need to type commands in Discord.
- The invite link now asks for only the permissions ARCHON actually uses, instead of full Administrator access.

**Fixed**
- The welcome message now leads with CODM features (scrims, meta, builds, clan wars) and shows in French and English.
- `/verify status` and the Dashboard now correctly show when Premium has lapsed, instead of falsely saying verification is still active.
- Kicking ARCHON no longer wipes a server's settings instantly — there's now a 7-day grace period before cleanup, so re-inviting the bot keeps your setup.
- Role-verification errors now say exactly what's wrong with a role (e.g. "this role can mention @everyone") instead of a vague permissions message.
- Fixed several missing Arabic, Bambara, and Chinese translations across game, AFK, AI, and welcome messages.

**Improved**
- Bot status messages now highlight CODM features (scrims, meta, clan wars) instead of generic server stats.
