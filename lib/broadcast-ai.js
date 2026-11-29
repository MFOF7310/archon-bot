'use strict';
// AI BROADCAST
// The owner writes the idea in plain words. The AI turns it into a French and an English card using ARCHON's own app
// emojis. The owner sees both cards and how many servers will get them before anything is sent.
// Each server gets the card in its own language, in its updates channel, or else its log channel. Servers with
// neither are left alone, and nobody is ever pinged: it is a note for the admins, never an ad in someone's chat.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { card } = require('./games/v2');
const { icon } = require('./ui/icons');

const GOLD = 0xE6A817;
const MAX_CHARS = 1500;

// The emojis that belong to the ARCHON application: they show in every server, even without the server's own emojis
async function appEmojis(client) {
    try {
        const col = await client.application.emojis.fetch();
        return [...col.values()].map((e) => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`).slice(0, 60);
    } catch { return []; }
}

function systemPrompt(emojis) {
    return [
        'You turn the raw announcement written by the owner of ARCHON (a Discord bot built in Bamako, Mali) into two polished Discord announcements: one in French, one in English.',
        'Rules:',
        '- Keep every fact. Invent nothing: no features, dates, prices, numbers or links that are not in the text.',
        '- Professional but warm and human, in plain sentences. No hype words, no corporate phrases.',
        "- Discord markdown only: one first line starting with '## ' as the title, then short paragraphs, **bold** for key words, '- ' bullets only for real lists.",
        `- At most ${MAX_CHARS - 300} characters each.`,
        emojis.length
            ? `- Use 3 to 6 emojis, chosen ONLY from this list and copied exactly as written: ${emojis.join(' ')}`
            : '- Use 3 to 6 standard emojis, never at the end of every line.',
        '- Never write @everyone or @here.',
        'Reply with JSON only, nothing before or after: {"fr": "...", "en": "..."}',
    ].join('\n');
}

// The JSON the model sent back, even wrapped in ```json fences; null when it is not usable
function parseAnswer(raw) {
    const s = String(raw || '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    const chunk = s.slice(a, b + 1);
    let o = null;
    try { o = JSON.parse(chunk); } catch {
        // Models often put real line breaks inside the JSON strings: read the two values directly
        const m = chunk.match(/"fr"\s*:\s*"([\s\S]*?)"\s*,\s*"en"\s*:\s*"([\s\S]*?)"\s*}\s*$/);
        const un = (x) => { try { return JSON.parse('"' + x.replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t') + '"'); } catch { return null; } };
        if (m) o = { fr: un(m[1]), en: un(m[2]) };
    }
    if (!o || typeof o.fr !== 'string' || typeof o.en !== 'string' || !o.fr.trim() || !o.en.trim()) return null;
    return { fr: o.fr.trim(), en: o.en.trim() };
}

// Only the app's real emojis survive, mentions are neutralised, the text fits in a card
function clean(text, emojis) {
    const ok = new Set(emojis);
    return String(text)
        .replace(/<a?:\w{2,32}:\d{15,25}>/g, (m) => (ok.has(m) ? m : ''))
        .replace(/@(everyone|here)/g, '@​$1')
        .replace(/[ \t]+\n/g, '\n')
        .trim()
        .slice(0, MAX_CHARS);
}

async function style(client, raw) {
    const emojis = await appEmojis(client);
    const { tryModel, PREMIUM_MODEL, generateAIResponse } = require('./lydia/models');
    const messages = [{ role: 'system', content: systemPrompt(emojis) }, { role: 'user', content: String(raw).slice(0, 3000) }];
    // The best model for the owner's announcements (rare, so the cost stays tiny); the usual pool if it is down
    let res = await tryModel(PREMIUM_MODEL, messages, 45000, null, 2500).catch(() => null);
    if (!res) res = await generateAIResponse(systemPrompt(emojis), String(raw).slice(0, 3000), [], null, undefined, null);
    const out = parseAnswer(res?.content);
    if (!out) return null;
    return { fr: clean(out.fr, emojis), en: clean(out.en, emojis) };
}

// A button to the server's dashboard. Sent to a server, it goes through archon223.com/go/broadcast,
// so the owner page Arrivals counts how many admins clicked (the preview links straight to the dashboard)
const SITE = (process.env.DASHBOARD_URL || 'https://archon223.com').replace(/\/+$/, '');
function broadcastCard(text, imageUrl, lang, guildId = null) {
    const items = [{ text }];
    if (imageUrl) items.push({ media: [imageUrl] });
    const url = /^\d{15,25}$/.test(String(guildId || '')) ? `${SITE}/go/broadcast?to=dash&guild=${guildId}` : `${SITE}/dashboard`;
    items.push({ row: new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url)
        .setLabel(lang === 'fr' ? 'Ouvrir le dashboard' : 'Open the dashboard').setEmoji(icon('dashboard'))) });
    items.push({ text: `-# ${lang === 'fr' ? "ARCHON · un message de l'équipe pour les admins du serveur" : 'ARCHON · a message from the team for the server admins'}` });
    return card(GOLD, items);
}

// Where a server gets the announcement: its updates channel, else its log channel, else nowhere
function targetChannel(client, guild) {
    let row = {};
    try { row = client.db.prepare('SELECT updates_channel, log_channel FROM server_settings WHERE guild_id = ?').get(guild.id) || {}; } catch {}
    for (const id of [row.updates_channel, row.log_channel]) {
        if (!id) continue;
        const ch = guild.channels.cache.get(String(id));
        if (!ch?.isTextBased?.()) continue;
        try {
            const d = require('./canPost').diagnose(guild, ch, guild.members.me);
            if (d && d.ok === false) continue;
        } catch {}
        return ch;
    }
    return null;
}

// For servers with no updates or log channel, when the owner asks for it. Channel names are read the way a person
// reads them, even written in styled letters (ᴀɴɴᴏɴᴄᴇs, 𝐍𝐄𝐖𝐒, 🅰🅽🅽🅾🅽🅲🅴🆂, ⓘⓝⓕⓞ...). In this order:
// a staff channel (the admins read it), the system channel, an announcements channel, a bot channel. Never the general chat.
const SMALL_CAPS = { 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l',
    'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ǫ': 'q', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z' };
function readableName(name) {
    let out = '';
    for (const chr of String(name || '').normalize('NFKC')) {
        const cp = chr.codePointAt(0);
        if (SMALL_CAPS[chr]) out += SMALL_CAPS[chr];
        else if (cp >= 0x1F170 && cp <= 0x1F189) out += String.fromCharCode(97 + cp - 0x1F170);   // 🅰-🆉
        else if (cp >= 0x1F150 && cp <= 0x1F169) out += String.fromCharCode(97 + cp - 0x1F150);   // 🅐-🅩
        else if (cp >= 0x1F1E6 && cp <= 0x1F1FF) out += String.fromCharCode(97 + cp - 0x1F1E6);   // 🇦-🇿
        else out += chr;
    }
    return out.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const STAFF = /\b(staff|admins?|mods?|moderat\w*|logs?|owner|team|equipe)\b/;
const NEWS = /(annonc|announc|news|nouveau|update|info|actu)/;
const BOT = /\b(bots?|commands?|cmds?|commandes?)\b/;
const GENERAL = /\b(general|chat|main|discussion|lounge|global)\b/;

function fallbackChannel(guild) {
    const me = guild.members.me;
    const okFor = (ch) => {
        if (!ch?.isTextBased?.() || ch.isThread?.()) return false;
        try { const d = require('./canPost').diagnose(guild, ch, me); return !(d && d.ok === false); } catch { return true; }
    };
    const isGeneral = (c) => { const n = readableName(c.name); return GENERAL.test(n) && !STAFF.test(n); };   // "staff-chat" is fine
    const text = [...guild.channels.cache.values()].filter((c) => okFor(c) && !isGeneral(c));
    const named = (re) => text.find((c) => re.test(readableName(c.name)));
    return named(STAFF) || (okFor(guild.systemChannel) && !isGeneral(guild.systemChannel) ? guild.systemChannel : null) || named(NEWS) || named(BOT) || null;
}

function plan(client, wide = false) {
    const { pickLang } = require('./pick-lang');
    const list = [];
    const skippedNames = [];
    let viaFallback = 0;
    for (const guild of client.guilds.cache.values()) {
        let ch = targetChannel(client, guild);
        if (!ch && wide) { ch = fallbackChannel(guild); if (ch) viaFallback++; }
        if (!ch) { skippedNames.push(guild.name); continue; }
        let lang = 'en';
        try { lang = pickLang(client, guild.id, null) === 'fr' ? 'fr' : 'en'; } catch {}
        list.push({ guild, ch, lang });
    }
    return { list, skipped: skippedNames.length, skippedNames, viaFallback, wide };
}

const nameList = (names) => {
    const shown = names.slice(0, 15).map((n) => `\`${String(n).replace(/`/g, "'").slice(0, 40)}\``).join(', ');
    return shown + (names.length > 15 ? ` +${names.length - 15}` : '');
};

function controlCard(p, state, lang) {
    const fr = lang === 'fr';
    const nFr = p.list.filter((x) => x.lang === 'fr').length, nEn = p.list.length - nFr;
    const where = p.wide
        ? (fr ? `dans leur salon nouveautés ou de logs, sinon leur salon système (${p.viaFallback})` : `in their updates or log channel, else their system channel (${p.viaFallback})`)
        : (fr ? 'dans leur salon nouveautés ou de logs' : 'in their updates or log channel');
    const lines = {
        preview: fr
            ? `## 📢 Aperçu de l'annonce\n**${p.list.length}** serveurs la recevront (**${nFr}** en français, **${nEn}** en anglais), ${where}.\n-# Personne n'est mentionné.`
            : `## 📢 Announcement preview\n**${p.list.length}** servers will get it (**${nFr}** in French, **${nEn}** in English), ${where}.\n-# Nobody is pinged.`,
        sending: fr ? '## 📤 Envoi en cours…' : '## 📤 Sending…',
        cancelled: fr ? "## ✖️ Annonce annulée\nRien n'a été envoyé." : '## ✖️ Announcement cancelled\nNothing was sent.',
        timeout: fr ? "## ⏱️ Aperçu expiré\nRien n'a été envoyé." : '## ⏱️ Preview expired\nNothing was sent.',
    };
    const items = [{ text: typeof state === 'string' && lines[state] ? lines[state] : state }];
    if (p.skippedNames.length && (state === 'preview' || !lines[state])) {
        items.push({ text: `-# ${fr ? 'Ignorés' : 'Skipped'} (${p.skippedNames.length}) : ${nameList(p.skippedNames)}` });
    }
    if (state === 'preview') {
        items.push({ row: new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('bcai_send').setLabel(fr ? 'Envoyer' : 'Send').setStyle(ButtonStyle.Success).setEmoji(icon('send')).setDisabled(!p.list.length),
            new ButtonBuilder().setCustomId('bcai_redo').setLabel(fr ? 'Réécrire' : 'Rewrite').setStyle(ButtonStyle.Secondary).setEmoji(icon('refresh')),
            new ButtonBuilder().setCustomId('bcai_cancel').setLabel(fr ? 'Annuler' : 'Cancel').setStyle(ButtonStyle.Danger).setEmoji(icon('no')),
        ) });
        items.push({ row: new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('bcai_wide')
                .setLabel(p.wide ? (fr ? 'Seulement nouveautés et logs' : 'Updates and log channels only') : (fr ? 'Inclure les serveurs ignorés' : 'Include skipped servers'))
                .setStyle(p.wide ? ButtonStyle.Primary : ButtonStyle.Secondary).setEmoji(icon('users')),
        ) });
    }
    return card(GOLD, items);
}

// Previews and the control card leave the channel by themselves once the job is done
const removeLater = (msgs, ms) => setTimeout(() => { for (const m of msgs) m?.delete?.().catch(() => {}); }, ms);

// .broadcast <text> [image URL]
async function run(client, message, args, lang) {
    lang = lang === 'fr' ? 'fr' : 'en';
    const fr = lang === 'fr';
    let text = args.join(' ').trim();
    const url = (text.match(/https?:\/\/\S+\.(?:png|jpe?g|gif|webp)(?:\?\S*)?/i) || [])[0] || null;
    if (url) text = text.replace(url, '').trim();
    if (!text) return message.reply({ content: fr ? "Écris le texte de l'annonce après la commande." : 'Write the announcement text after the command.' });

    const wait = await message.reply({ content: fr ? '✍️ Je mets ton annonce en forme…' : '✍️ Styling your announcement…' });
    let styled = await style(client, text);
    if (!styled) return wait.edit({ content: fr ? "❌ L'IA n'a pas pu mettre l'annonce en forme. Réessaie dans un instant." : "❌ The AI couldn't style the announcement. Try again in a moment." }).catch(() => {});
    await wait.delete().catch(() => {});

    const prevFr = await message.channel.send(broadcastCard(styled.fr, url, 'fr'));
    const prevEn = await message.channel.send(broadcastCard(styled.en, url, 'en'));
    let wide = false;
    let p = plan(client, wide);
    const control = await message.channel.send(controlCard(p, 'preview', lang));

    const collector = control.createMessageComponentCollector({ time: 15 * 60 * 1000 });
    collector.on('collect', async (i) => {
        if (i.user.id !== message.author.id) return i.reply({ content: '⛔', flags: 64 }).catch(() => {});
        if (i.customId === 'bcai_cancel') {
            collector.stop('done');
            await i.update(controlCard(p, 'cancelled', lang)).catch(() => {});
            return removeLater([prevFr, prevEn, control], 5000);
        }
        if (i.customId === 'bcai_wide') {
            wide = !wide;
            p = plan(client, wide);
            return i.update(controlCard(p, 'preview', lang)).catch(() => {});
        }
        if (i.customId === 'bcai_redo') {
            await i.deferUpdate().catch(() => {});
            const again = await style(client, text);
            if (again) {
                styled = again;
                await prevFr.edit(broadcastCard(styled.fr, url, 'fr')).catch(() => {});
                await prevEn.edit(broadcastCard(styled.en, url, 'en')).catch(() => {});
            }
            p = plan(client, wide);
            return control.edit(controlCard(p, 'preview', lang)).catch(() => {});
        }
        if (i.customId === 'bcai_send') {
            collector.stop('done');
            await i.update(controlCard(p, 'sending', lang)).catch(() => {});
            removeLater([prevFr, prevEn], 0);
            let ok = 0, failed = 0;
            for (const { guild, ch, lang: l } of p.list) {
                await ch.send(broadcastCard(l === 'fr' ? styled.fr : styled.en, url, l, guild.id))
                    .then(() => ok++)
                    .catch((e) => { failed++; console.log(`[BROADCAST AI] ${guild.name}: ${e.message}`); });
                await new Promise((r) => setTimeout(r, 1200));
            }
            console.log(`[BROADCAST AI] sent to ${ok} server(s), ${failed} failed, ${p.skipped} skipped`);
            await control.edit(controlCard(p, fr
                ? `## ✅ Annonce envoyée\n**${ok}** serveur(s) l'ont reçue.${failed ? ` ${failed} envoi(s) ont échoué.` : ''}\n-# Ce message disparaîtra dans une minute.`
                : `## ✅ Announcement sent\n**${ok}** server(s) got it.${failed ? ` ${failed} failed.` : ''}\n-# This message will disappear in a minute.`, lang)).catch(() => {});
            return removeLater([control], 60000);
        }
    });
    collector.on('end', (_, reason) => {
        if (reason === 'time') {
            control.edit(controlCard(p, 'timeout', lang)).catch(() => {});
            removeLater([prevFr, prevEn, control], 10000);
        }
    });
}

module.exports = { run, style, parseAnswer, clean, plan, targetChannel, fallbackChannel, readableName };
