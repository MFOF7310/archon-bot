<p align="center">
  <img src=".github/readme/header.png" alt="ARCHON, the all-in-one Discord bot built in Bamako" width="100%">
</p>

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1472707869257367676&permissions=2253174491966710&scope=bot%20applications.commands"><img src=".github/readme/btn-add.png" alt="Add ARCHON to Discord" width="32%"></a>
  <a href="https://top.gg/bot/1472707869257367676/vote"><img src=".github/readme/btn-vote.png" alt="Vote on Top.gg" width="32%"></a>
  <a href="https://archon223.com"><img src=".github/readme/btn-dashboard.png" alt="Open the dashboard" width="32%"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-3.5.0-E6A817?style=flat-square" alt="Version 3.5.0">
  <img src="https://img.shields.io/badge/languages-EN%20%C2%B7%20FR%20%C2%B7%20ZH%20%C2%B7%20AR-E6A817?style=flat-square" alt="English, French, Chinese, Arabic">
  <img src="https://img.shields.io/badge/license-MIT-lightgrey?style=flat-square" alt="MIT licence">
</p>

<p align="center">
  <b>One bot for your whole Discord server: tickets, captcha, welcome cards, AI chat, levels and Call of Duty Mobile tools.</b><br>
  Free for every server. Built and run from a phone in Bamako, Mali 🇲🇱
</p>

---

## Start in three steps

1. **[Add ARCHON](https://discord.com/oauth2/authorize?client_id=1472707869257367676&permissions=2253174491966710&scope=bot%20applications.commands)** to your server.
2. Run **`/setup`**. It checks your server and asks only what's missing.
3. Run **`/postcheck all:True`** to make sure ARCHON can post in every channel it uses.

Everything else is on the [dashboard](https://archon223.com), with no commands to learn. Stuck? Ask on [Archon Support](https://discord.gg/NFSMFJajp9).

---

## What it does

<p align="center"><img src=".github/readme/tickets.png" alt="Tickets: one live setup card in Discord" width="100%"></p>

**Tickets.** Members open a ticket with a button and staff claim it. When it closes, you get a transcript and a 5-star rating. ARCHON AI can answer first while your staff is away.

<p align="center"><img src=".github/readme/verify.png" alt="Captcha verification, free for every server" width="100%"></p>

**Verification and AutoMod.** New members solve a captcha before they see the server. Raid detection, spam, link, invite and mass-mention filters run in the background, at one of three levels: Essential, Community or Strict. A first fault is usually just a warning, and members can appeal a sanction from their DMs.

<p align="center"><img src=".github/readme/levels.png" alt="Level cards in the Mali, Night and Neon themes" width="100%"></p>

**Levels.** Members earn XP by chatting, climb five ranks and get the roles you choose. Pick one of nine card themes or use your own colours.

<p align="center"><img src=".github/readme/welcome.png" alt="Welcome and goodbye cards" width="100%"></p>

**Welcome and goodbye.** A card shows who joined, who invited them and how old their account is, with buttons to your rules and channels. When someone leaves, a short card says how long they stayed.

<p align="center"><img src=".github/readme/ai.png" alt="ARCHON AI, the built-in assistant" width="100%"></p>

**ARCHON AI.** Mention it and it answers in the member's language. It remembers what members ask it to, sets reminders and searches the web.

<details>
<summary><b>Call of Duty Mobile, votes, economy and more</b></summary>
<br>
<p align="center"><img src=".github/readme/codm.png" alt="Call of Duty Mobile weapon meta" width="100%"></p>

**Call of Duty Mobile.** Weapon tier lists, loadouts, scrims and clan wars, made with players from a Malian CODM community.

<p align="center"><img src=".github/readme/votes.png" alt="Votes, streaks and credits" width="100%"></p>

**Votes and economy.** Credits, daily rewards, a shop, investments, giveaways and leaderboards, separate for each server. Voting on Top.gg pays credits, doubled on weekends.

- **Moderation:** warnings, timeouts, kicks, bans and a server log
- **Alerts** for YouTube uploads, YouTube lives and TikTok posts
- **Extras:** birthdays, polls, reminders and mini-games
- **Telegram:** a companion bot for groups

</details>

---

## Free and Premium

| | Free | Premium |
|---|---|---|
| Captcha, raid detection, AutoMod | ✅ | ✅ |
| Extra AutoMod: image, attachment and `@everyone` spam | | ✅ |
| Welcome cards, levels, economy, CODM, dashboard | ✅ | ✅ |
| Ticket categories | 3 | 8 |
| Ticket transcripts | ✅ | ✅ + web page |
| ARCHON AI chat | 2 channels, 30 messages a day per member (200 per server) | No limit |
| ARCHON AI answers in tickets | 10 a month | 50 a day |
| Choose the AI model, change settings by chatting | | ✅ |
| Support | Community | Priority |

Premium is **$3.40 per server per month**. [See the details](https://archon223.com/premium).

---

## For developers

<details>
<summary><b>Run it yourself</b></summary>
<br>

You need Node.js 18 or later and a Discord application ([developer portal](https://discord.com/developers/applications)).

```bash
git clone https://github.com/MFOF7310/archon-bot.git
cd archon-bot
npm install
cp .env.example .env      # fill in DISCORD_TOKEN, CLIENT_ID and OWNER_ID
npm start
```

Only those three values are required. Every other line of `.env.example` turns on an optional feature and explains itself (AI keys, Top.gg, Telegram, the dashboard API, payments).

To keep it running on a server:

```bash
npm install -g pm2
pm2 start index.js --name Architect-CG223
pm2 save && pm2 startup
```

On Android, install the tools in Termux first: `pkg update && pkg install nodejs git python ffmpeg`.

**Optional:** ffmpeg and yt-dlp for media features, and an OpenRouter key (`OPENROUTER_API_KEY`) for ARCHON AI. The dashboard lives in its own repository and reads the bot's API.

</details>

<details>
<summary><b>Project layout</b></summary>
<br>

| Folder | What's in it |
|---|---|
| `plugins/` | One file per command or module |
| `lib/` | Shared code: settings, i18n, cards, handlers |
| `lang/` | Every text the bot shows, one folder per language |
| `telegram/` | The Telegram bot and its plugins |
| `config/` | Changelog, emoji map (`emojis.example.js`) |
| `scripts/` | Command deploy and database backup |

</details>

**Translations.** English, French, Chinese and Arabic are complete. Bambara is started and needs native speakers: [TRANSLATING.md](TRANSLATING.md).

**Contributing.** Bug reports and ideas are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately: [SECURITY.md](SECURITY.md).

---

ARCHON is written by **Moussa Fofana** ([@MFOF7310](https://github.com/MFOF7310)) in Bamako. It isn't a fork: it was built from scratch on a Samsung Galaxy Z Fold, through Termux and SSH.

<p align="center">MIT licence · see <a href="LICENSE">LICENSE</a></p>
