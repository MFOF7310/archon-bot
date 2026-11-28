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

function broadcastCard(text, imageUrl, lang) {
    const items = [{ text }];
    if (imageUrl) items.push({ media: [imageUrl] });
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

function plan(client) {
    const { pickLang } = require('./pick-lang');
    const list = [];
    let skipped = 0;
    for (const guild of client.guilds.cache.values()) {
        const ch = targetChannel(client, guild);
        if (!ch) { skipped++; continue; }
        let lang = 'en';
        try { lang = pickLang(client, guild.id, null) === 'fr' ? 'fr' : 'en'; } catch {}
        list.push({ guild, ch, lang });
    }
    return { list, skipped };
}

function controlCard(p, state, lang) {
    const fr = lang === 'fr';
    const nFr = p.list.filter((x) => x.lang === 'fr').length, nEn = p.list.length - nFr;
    const lines = {
        preview: fr
            ? `## 📢 Aperçu de l'annonce\n**${p.list.length}** serveurs la recevront (**${nFr}** en français, **${nEn}** en anglais), dans leur salon nouveautés ou de logs.\n-# ${p.skipped} serveur(s) sans l'un de ces salons seront ignorés. Personne n'est mentionné.`
            : `## 📢 Announcement preview\n**${p.list.length}** servers will get it (**${nFr}** in French, **${nEn}** in English), in their updates or log channel.\n-# ${p.skipped} server(s) with neither channel will be skipped. Nobody is pinged.`,
        sending: fr ? '## 📤 Envoi en cours…' : '## 📤 Sending…',
        cancelled: fr ? '## ✖️ Annonce annulée\nRien n\'a été envoyé.' : '## ✖️ Announcement cancelled\nNothing was sent.',
        timeout: fr ? '## ⏱️ Aperçu expiré\nRien n\'a été envoyé.' : '## ⏱️ Preview expired\nNothing was sent.',
    };
    const items = [{ text: typeof state === 'string' && lines[state] ? lines[state] : state }];
    if (state === 'preview') {
        items.push({ row: new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('bcai_send').setLabel(fr ? 'Envoyer' : 'Send').setStyle(ButtonStyle.Success).setEmoji(icon('send')).setDisabled(!p.list.length),
            new ButtonBuilder().setCustomId('bcai_redo').setLabel(fr ? 'Réécrire' : 'Rewrite').setStyle(ButtonStyle.Secondary).setEmoji(icon('refresh')),
            new ButtonBuilder().setCustomId('bcai_cancel').setLabel(fr ? 'Annuler' : 'Cancel').setStyle(ButtonStyle.Danger).setEmoji(icon('no')),
        ) });
    }
    return card(GOLD, items);
}

// .broadcast <text> [image URL]
async function run(client, message, args, lang) {
    lang = lang === 'fr' ? 'fr' : 'en';
    const fr = lang === 'fr';
    let text = args.join(' ').trim();
    const url = (text.match(/https?:\/\/\S+\.(?:png|jpe?g|gif|webp)(?:\?\S*)?/i) || [])[0] || null;
    if (url) text = text.replace(url, '').trim();
    if (!text) return message.reply({ content: fr ? 'Écris le texte de l\'annonce après la commande.' : 'Write the announcement text after the command.' });

    const wait = await message.reply({ content: fr ? '✍️ Je mets ton annonce en forme…' : '✍️ Styling your announcement…' });
    let styled = await style(client, text);
    if (!styled) return wait.edit({ content: fr ? "❌ L'IA n'a pas pu mettre l'annonce en forme. Réessaie dans un instant." : "❌ The AI couldn't style the announcement. Try again in a moment." }).catch(() => {});
    await wait.delete().catch(() => {});

    const prevFr = await message.channel.send(broadcastCard(styled.fr, url, 'fr'));
    const prevEn = await message.channel.send(broadcastCard(styled.en, url, 'en'));
    let p = plan(client);
    const control = await message.channel.send(controlCard(p, 'preview', lang));

    const collector = control.createMessageComponentCollector({ time: 15 * 60 * 1000 });
    collector.on('collect', async (i) => {
        if (i.user.id !== message.author.id) return i.reply({ content: '⛔', flags: 64 }).catch(() => {});
        if (i.customId === 'bcai_cancel') {
            collector.stop('done');
            return i.update(controlCard(p, 'cancelled', lang)).catch(() => {});
        }
        if (i.customId === 'bcai_redo') {
            await i.deferUpdate().catch(() => {});
            const again = await style(client, text);
            if (again) {
                styled = again;
                await prevFr.edit(broadcastCard(styled.fr, url, 'fr')).catch(() => {});
                await prevEn.edit(broadcastCard(styled.en, url, 'en')).catch(() => {});
            }
            p = plan(client);
            return control.edit(controlCard(p, 'preview', lang)).catch(() => {});
        }
        if (i.customId === 'bcai_send') {
            collector.stop('done');
            await i.update(controlCard(p, 'sending', lang)).catch(() => {});
            let ok = 0, failed = 0;
            for (const { guild, ch, lang: l } of p.list) {
                await ch.send(broadcastCard(l === 'fr' ? styled.fr : styled.en, url, l))
                    .then(() => ok++)
                    .catch((e) => { failed++; console.log(`[BROADCAST AI] ${guild.name}: ${e.message}`); });
                await new Promise((r) => setTimeout(r, 1200));
            }
            console.log(`[BROADCAST AI] sent to ${ok} server(s), ${failed} failed, ${p.skipped} skipped`);
            return control.edit(controlCard(p, fr
                ? `## ✅ Annonce envoyée\n**${ok}** serveur(s) l'ont reçue.${failed ? ` ${failed} envoi(s) ont échoué.` : ''}\n-# ${p.skipped} serveur(s) ignoré(s), faute de salon nouveautés ou de logs.`
                : `## ✅ Announcement sent\n**${ok}** server(s) got it.${failed ? ` ${failed} failed.` : ''}\n-# ${p.skipped} server(s) skipped, with no updates or log channel.`, lang)).catch(() => {});
        }
    });
    collector.on('end', (_, reason) => {
        if (reason === 'time') control.edit(controlCard(p, 'timeout', lang)).catch(() => {});
    });
}

module.exports = { run, style, parseAnswer, clean, plan, targetChannel };
