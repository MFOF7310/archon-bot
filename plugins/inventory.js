const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('discord.js');
const { icon } = require('../lib/ui/icons');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const { pickLang } = require('../lib/pick-lang');
const { resolveEmoji } = require('../lib/emoji-resolver');
const { t } = require('../lib/i18n');

// Translations: lang/{en,fr,bm,zh,ar}/inventory.json

// The Market switch of the dashboard: it closes the resale, so members keep their items but cannot turn them
// back into credits. Buying is the shop, and the whole economy has its own switch. Open unless it was turned off.
// (Two functions used to sit here reading a plugins/market-manager.js that does not exist and that nothing called:
//  a market with moving prices that was never built. Removed rather than left to suggest it works.)
const marketOpen = (client, gid) => { try { return client.getServerSettings?.(gid)?.marketEnabled !== false; } catch { return true; } };

// A server can send buying to its Shop channel and reselling to its Market channel (Economy, in the dashboard),
// the way the daily bonus already works. Returns that channel's id when the command was run somewhere else, and
// null when it is free to run here — which is the case whenever no channel was chosen.
const channelOnly = (client, gid, channel, key) => {
    try {
        const id = client.getServerSettings?.(gid)?.[key];
        return (id && channel?.id && String(channel.id) !== String(id)) ? String(id) : null;
    } catch { return null; }
};

module.exports = {
    // Its own name: it used to be called "shop" like plugins/shop.js, so whichever file loaded last took the
    // command, and .buy / .inventory pointed at functions that did not exist
    name: 'inventory', aliases: ['inv', 'inventaire', 'buy', 'purchase', 'acheter', 'sell', 'vendre'],
    description: '🎒 Your items, and buying or selling one by its id.', category: 'ECONOMY', usage: '.inventory | .buy <item-id> | .sell <item-id>',
    examples: ['.inventory', '.buy starter_pack', '.sell starter_pack'], cooldown: 3000,

    data: new SlashCommandBuilder().setName('inventory').setDescription('🎒 Your items')
        .addSubcommand(sub => sub.setName('browse').setDescription('Open the shop'))
        .addSubcommand(sub => sub.setName('buy').setDescription('Buy an item').addStringOption(o => o.setName('item').setDescription('Item ID').setRequired(true).setAutocomplete(true)))
        .addSubcommand(sub => sub.setName('inventory').setDescription('View your inventory'))
        .addSubcommand(sub => sub.setName('sell').setDescription('Sell an item').addStringOption(o => o.setName('item').setDescription('Item ID (optional, shows menu if empty)').setRequired(false).setAutocomplete(true))),

    run: async (client, message, args, db, serverSettings, usedCommand, lang) => {
        if (!lang) lang = pickLang(client, message.guild?.id, message, message.author?.id);
        const guildId = message.guild?.id || 'DM';
        const guildName = message.guild?.name || 'ARCHON CG-223';
        const cmd = usedCommand?.toLowerCase() || '';
        if (['buy', 'purchase', 'acheter'].includes(cmd)) return handleBuy(message, args, client, db, lang, guildId);
        if (['sell', 'vendre'].includes(cmd)) return handleSell(message, args, client, db, lang, guildId, guildName);
        return handleInventory(message, client, db, lang, guildId, guildName);
    },


    autocomplete: async (interaction, client) => {
        const focused = interaction.options.getFocused().toLowerCase();
        const sub = interaction.options.getSubcommand();
        const userId = interaction.user.id;
        const guildId = interaction.guildId || 'DM';
        const db = client.db;
        const catalog = client.shopItems || [];
        let choices = [];

        if (sub === 'sell') {
            if (!marketOpen(client, guildId)) return interaction.respond([]).catch(() => {});
            let rows = [];
            // CORRECTION : On ajoute 'quantity' dans le SELECT
            try { rows = db.prepare('SELECT item_id, quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND active = 1 AND quantity > 0').all(userId, guildId); } catch(e) {}
            
            choices = rows.map(r => {
                const item = catalog.find(x => x.id === r.item_id);
                if (!item) return null;
                const lang = interaction.locale?.split('-')[0] || 'en';
                const name = item[lang]?.name || item.en?.name || item.id;
                return { name: `${name} (x${r.quantity})`, value: item.id };
            }).filter(Boolean);
        } else if (sub === 'buy') {
            choices = catalog.map(item => {
                const lang = interaction.locale?.split('-')[0] || 'en';
                const name = item[lang]?.name || item.en?.name || item.id;
                return { name: `${name} (${item.price} credits)`, value: item.id };
            });
        }

        const filtered = choices.filter(c => c.name.toLowerCase().includes(focused) || c.value.toLowerCase().includes(focused));
        await interaction.respond(filtered.slice(0, 25)).catch(() => {});
    },

    execute: async (interaction, client) => {
        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guild?.id || 'DM';
        const lang = pickLang(client, interaction.guildId, interaction, interaction.user?.id);
        const guildName = interaction.guild?.name || 'ARCHON CG-223';
        if (sub === 'browse') {
            const shop = client.commands?.get('shop');
            if (shop?.execute) return shop.execute(interaction, client);
        }
        const fakeMsg = { author: interaction.user, guild: interaction.guild, channel: interaction.channel,
            reply: async (opts) => interaction.reply(typeof opts === 'string' ? { content: opts } : { ...opts }).then(() => interaction.fetchReply()).catch(() => null) };
        if (sub === 'buy') return handleBuy(fakeMsg, [interaction.options.getString('item')], client, client.db, lang, guildId);
        if (sub === 'sell') return handleSell(fakeMsg, [interaction.options.getString('item')], client, client.db, lang, guildId, guildName);
        return handleInventory(fakeMsg, client, client.db, lang, guildId, guildName);
    }
};

// ================= INVENTORY =================
// What the person really owns (the user_inventory table the shop and /use work with; it used to read an old
// "purchases" table, so items bought in the shop never showed here)
function inventoryView(client, db, userId, lang, guildId, guildName) {
    const userData = (client.getUserData ? client.getUserData(userId, guildId) : db.prepare('SELECT * FROM users WHERE id = ? AND guild_id = ?').get(userId, guildId)) || { credits: 0 };
    const catalog = client.shopItems || [];
    let rows = [];
    try { rows = db.prepare('SELECT item_id, quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND active = 1 AND quantity > 0 ORDER BY item_id').all(userId, guildId); } catch (e) {}
    const list = rows.map((r) => {
        const it = catalog.find((x) => x.id === r.item_id);
        const name = it ? (it[lang]?.name || it.en?.name || r.item_id) : r.item_id;
        return `• ${it?.emoji || em('ic_bag', '📦')} **${name}** ×${r.quantity} · \`${r.item_id}\``;
    }).join('\n') || t('inventory.noItemsPurchased', lang);

    const container = new ContainerBuilder().setAccentColor(0x9b59b6);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${em('ic_bag', '🎒')} ${t('inventory.yourInventory', lang)}\n**${t('inventory.yourCredits', lang)} :** \`${(userData.credits || 0).toLocaleString()}\` ${em('ic_credit', '🪙')}`));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${t('inventory.purchasedItems', lang)}**\n${list}`));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('inv_shop').setLabel(t('inventory.viewStore', lang)).setStyle(ButtonStyle.Primary).setEmoji(icon('shop')),
        new ButtonBuilder().setCustomId('inv_refresh').setLabel(t('inventory.refresh', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('refresh')),
    ));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${t('inventory.footer', lang)} • ${guildName}`));
    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function handleInventory(message, client, db, lang, guildId, guildName) {
    const userId = message.author.id;
    const sent = await message.reply(inventoryView(client, db, userId, lang, guildId, guildName)).catch(() => null);
    if (!sent?.createMessageComponentCollector) return;
    const collector = sent.createMessageComponentCollector({ time: 120000 });
    collector.on('collect', async (i) => {
        if (i.user.id !== userId) return i.reply({ content: t('inventory.notYours', lang), flags: 64 }).catch(() => {});
        if (i.customId === 'inv_refresh') {
            try {
                return await i.update(inventoryView(client, db, userId, lang, guildId, guildName));
            } catch (e) {
                console.error('[INV REFRESH ERROR]', e);
                return i.reply({ content: t('inventory.refreshFailed', lang) || '❌ Failed to refresh inventory.', flags: 64 }).catch(() => {});
            }
        }
        if (i.customId === 'inv_shop') {
            // GUARD: Ignore si l'interaction est déjà traitée (double-clic)
            if (i.deferred || i.replied) return;
            
            // On achète 15 minutes de temps à Discord pour éviter le timeout
            await i.deferReply({ flags: 64 }).catch(() => {});
            
            const shop = client.commands?.get('shop');
            const fakeMsg = {
                author: i.user,
                guild: i.guild,
                channel: i.channel,
                reply: async (opts) => i.editReply(typeof opts === 'string' ? { content: opts } : opts)
            };
            if (shop?.run) return shop.run(client, fakeMsg, [], db, client.getServerSettings?.(guildId) || {}, 'shop', lang).catch(e => console.error('[SHOP BTN ERROR]', e));
        }
    });
    collector.on('end', () => {
        const view = inventoryView(client, db, userId, lang, guildId, guildName);
        // Buttons are only live for two minutes: take them away instead of leaving dead ones
        try { view.components[0].components = view.components[0].components.filter((x) => x.data?.type !== 1); } catch (e) {}
        sent.edit(view).catch(() => {});
    });
}

// ================= BUY (.buy <item-id>) — the same purchase as the shop menu =================
async function handleBuy(message, args, client, db, lang, guildId) {
    const userId = message.author.id;
    const itemId = String(args[0] || '').trim().toLowerCase();
    if (!itemId) return message.reply(t('inventory.usage', lang)).catch(() => {});
    const shopOnly = channelOnly(client, guildId, message.channel, 'shopChannel');
    if (shopOnly) return message.reply(t('shop.channelOnly', lang, { channel: `<#${shopOnly}>` })).catch(() => {});
    const item = (client.shopItems || []).find((x) => x.id === itemId);
    if (!item) return message.reply(t('inventory.itemNotFound', lang) || 'Item not found.').catch(() => {});

    // The newest numbers (memory while an automatic save is waiting), not the database alone
    const fd = client.liveUser ? (client.getOrCreateUser?.(userId, guildId, message.author.username), client.liveUser(userId, guildId))
        : db.prepare('SELECT credits, xp, level FROM users WHERE id = ? AND guild_id = ?').get(userId, guildId);
    const bal = fd?.credits || 0;
    const lvl = fd?.level || 1;
    if (item.requirement?.level && lvl < item.requirement.level) {
        return message.reply(t('shop.levelRequirement', lang, { level: item.requirement.level, current: lvl })).catch(() => {});
    }
    if (bal < item.price) {
        return message.reply(t('shop.insufficientFunds', lang, { price: item.price.toLocaleString(), balance: bal.toLocaleString() })).catch(() => {});
    }
    const newCredits = bal - item.price + (item.effect?.credits || 0);
    const newXP = (fd?.xp || 0) + (item.effect?.xp || 0);
    const newLevel = Math.floor(0.1 * Math.sqrt(newXP)) + 1;
    // The item lands in the inventory first. It used to be the other way round: the credits were taken, then the
    // inventory write failed on the old primary key, and the member paid for nothing.
    try {
        const owned = db.prepare('SELECT quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND item_id = ?').get(userId, guildId, itemId);
        if (owned) db.prepare('UPDATE user_inventory SET quantity = quantity + 1, active = 1 WHERE user_id = ? AND guild_id = ? AND item_id = ?').run(userId, guildId, itemId);
        else db.prepare('INSERT INTO user_inventory (user_id, guild_id, item_id, quantity, active) VALUES (?, ?, ?, 1, 1)').run(userId, guildId, itemId);
    } catch (e) {
        console.error('[BUY] inventory write:', e.message);
        return message.reply(t('shop.purchaseFailed', lang)).catch(() => {});
    }
    // Nothing was charged yet, so anything that fails from here gives the item back instead of keeping the money
    const undo = () => { try { takeOne(db, userId, guildId, itemId); } catch (e) { console.error('[BUY] undo:', e.message); } };

    // One safe change for the price, the bonuses and the protection (a direct write was put back by the next automatic save)
    if (client.changeUser) {
        const paid = client.changeUser(userId, guildId, {
            add: { credits: (item.effect?.credits || 0) - item.price, xp: item.effect?.xp || 0, streak_protections: item.effect?.streak_protection ? 1 : 0 },
            set: { level: newLevel },
        });
        if (!paid.ok) { undo(); return message.reply(t('shop.insufficientFunds', lang, { price: item.price.toLocaleString(), balance: bal.toLocaleString() })).catch(() => {}); }
    } else {
        try {
            db.prepare('UPDATE users SET credits = ?, xp = ?, level = ? WHERE id = ? AND guild_id = ?').run(newCredits, newXP, newLevel, userId, guildId);
            if (item.effect?.streak_protection) {
                db.prepare('UPDATE users SET streak_protections = COALESCE(streak_protections, 0) + 1 WHERE id = ? AND guild_id = ?').run(userId, guildId);
            }
        } catch (e) {
            console.error('[BUY] charge:', e.message); undo();
            return message.reply(t('shop.purchaseFailed', lang)).catch(() => {});
        }
    }

    const name = item[lang]?.name || item.en?.name || itemId;
    const c = new ContainerBuilder().setAccentColor(0x2ecc71)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ✅ ${t('shop.purchaseComplete', lang)}\n**${item.emoji || '🛒'} ${name}** · ${item.price.toLocaleString()} 🪙`))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${t('inventory.newBalanceLabel', lang)} : ${newCredits.toLocaleString()} 🪙`));
    return message.reply({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
}

// Removes one copy of an item from a member's inventory. false when they don't have one (already sold, never owned).
function takeOne(db, userId, guildId, itemId) {
    const owned = db.prepare('SELECT quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND item_id = ? AND active = 1').get(userId, guildId, itemId);
    if (!owned || owned.quantity <= 0) return false;
    const r = owned.quantity > 1
        ? db.prepare('UPDATE user_inventory SET quantity = quantity - 1 WHERE user_id = ? AND guild_id = ? AND item_id = ? AND quantity > 1').run(userId, guildId, itemId)
        : db.prepare('DELETE FROM user_inventory WHERE user_id = ? AND guild_id = ? AND item_id = ?').run(userId, guildId, itemId);
    return r.changes > 0;
}

// Adds credits the safe way and returns the new balance
function giveCredits(client, db, userId, guildId, amount) {
    if (client.addCredits) { const r = client.addCredits(userId, guildId, amount); if (r?.ok) return r.current; }
    db.prepare('UPDATE users SET credits = credits + ? WHERE id = ? AND guild_id = ?').run(amount, userId, guildId);
    return db.prepare('SELECT credits FROM users WHERE id = ? AND guild_id = ?').get(userId, guildId)?.credits || 0;
}

// ================= SELL (.sell <item-id>) — half the price back =================
async function handleSell(message, args, client, db, lang, guildId, guildName) {
    if (!marketOpen(client, guildId)) return message.reply(t('inventory.marketClosed', lang)).catch(() => {});
    const sellOnly = channelOnly(client, guildId, message.channel, 'marketChannel');
    if (sellOnly) return message.reply(t('inventory.marketChannelOnly', lang, { channel: `<#${sellOnly}>` })).catch(() => {});
    const userId = message.author.id;
    const itemId = String(args[0] || '').trim().toLowerCase();

    // Si pas d'ID fourni, on affiche le menu déroulant
    if (!itemId) {
        let ownedRows = [];
        try { ownedRows = db.prepare('SELECT item_id, quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND active = 1 AND quantity > 0').all(userId, guildId); } catch(e) {}
        
        if (!ownedRows.length) return message.reply(t('inventory.noItemsPurchased', lang)).catch(() => {});

        const catalog = client.shopItems || [];
        const options = [];
        
        for (const row of ownedRows) {
            const item = catalog.find(x => x.id === row.item_id);
            if (!item) continue;
            
            const name = item[lang]?.name || item.en?.name || item.id;
            const opt = new StringSelectMenuOptionBuilder()
                .setLabel(`${name} (x${row.quantity})`)
                .setDescription(`${t('inventory.sellPrice', lang) || 'Sell for'} : ${Math.floor(item.price * 0.5).toLocaleString()} ${t('shop.creditsLabel', lang) || 'credits'}`)
                .setValue(item.id);
            
            // Ajout de l'émoji custom (sécurisé)
            try {
                if (item.emoji) {
                    const m = /^<(a?):(\w+):(\d+)>$/.exec(item.emoji);
                    if (m) opt.setEmoji({ id: m[3], name: m[2], animated: m[1] === 'a' });
                    else opt.setEmoji(item.emoji);
                }
            } catch (e) { /* On ignore si l'émoji est cassé, le texte suffit */ }
            options.push(opt);
        }

        // SÉCURITÉ : Discord refuse les menus vides. Si tous les objets sont corrompus, on arrête.
        if (options.length === 0) {
            return message.reply(t('inventory.noItemsPurchased', lang) || 'You have no valid items to sell.').catch(() => {});
        }
        
        if (!message.reply) return; // Sécurité si l'objet message est invalide

        const menu = new StringSelectMenuBuilder()
            .setCustomId('sell_menu')
            .setPlaceholder(t('inventory.selectToSell', lang) || 'Select an item to sell...')
            .addOptions(options);

        const row = new ActionRowBuilder().addComponents(menu);
        const reply = await message.reply({ content: `**${t('inventory.selectToSell', lang)}**`, components: [row] }).catch(() => null);
        
        if (reply && reply.createMessageComponentCollector) {
            const collector = reply.createMessageComponentCollector({ time: 60000 });
            // nothing picked in time: grey the menu out instead of leaving a dead one (a sale already replaced it)
            collector.on('end', (collected) => {
                if (!collected.size) reply.edit({ components: require('../lib/components').disabledCopy(reply) }).catch(() => {});
            });
            collector.on('collect', async (i) => {
                if (i.user.id !== userId) return i.reply({ content: t('inventory.menuNotYours', lang) || '❌ This menu is not yours.', flags: 64 }).catch(() => {});
                const selectedId = i.values[0];
                const selectedItem = catalog.find(x => x.id === selectedId);
                await i.deferUpdate();
                
                if (!selectedItem) return;
                if (!marketOpen(client, guildId)) return i.editReply({ content: t('inventory.marketClosed', lang), components: [] }).catch(() => {});
                // The item leaves the inventory first, and only a sale that really removed one is paid.
                // (It used to pay first and never check: picking the same item again in the menu paid again, for nothing.)
                if (!takeOne(db, userId, guildId, selectedId)) {
                    return i.editReply({ content: t('inventory.notOwnedSell', lang), components: [] }).catch(() => {});
                }
                const sellPrice = Math.floor(selectedItem.price * 0.5);
                const newCredits = giveCredits(client, db, userId, guildId, sellPrice);
                
                const c = new ContainerBuilder().setAccentColor(0xe67e22)
                    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${em('small_check', em('ic_ok', '✅'))} ${t('inventory.sellSuccess', lang) || 'Item Sold!'}\n**${em('ic_bag', '📦')} ${selectedItem[lang]?.name || selectedItem.id}** · ${t('inventory.soldFor', lang) || 'Sold for'} ${sellPrice.toLocaleString()} ${em('ic_credit', '🪙')}`))
                    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${t('inventory.newBalanceLabel', lang) || 'New balance'} : ${newCredits.toLocaleString()} ${em('ic_credit', '🪙')}`));
                
                return i.editReply({ content: null, components: [c], flags: MessageFlags.IsComponentsV2 }).catch(e => console.error('[SELL ERROR]', e));   // content: null, a card can't keep the menu's text
            });
        }
        return;
    }

    // ... Garde la logique de vente directe existante (si le mec tape l'ID à la main)
    const item = (client.shopItems || []).find((x) => x.id === itemId);
    if (!item) return message.reply(t('inventory.itemNotFound', lang) || 'Item not found.').catch(() => {});

    let owned = null;
    try { owned = db.prepare('SELECT quantity FROM user_inventory WHERE user_id = ? AND guild_id = ? AND item_id = ? AND active = 1').get(userId, guildId, itemId); } catch (e) {}
    if (!owned || owned.quantity <= 0) return message.reply(t('inventory.notOwnedSell', lang)).catch(() => {});

    if (!takeOne(db, userId, guildId, itemId)) return message.reply(t('inventory.notOwnedSell', lang)).catch(() => {});
    const sellPrice = Math.floor(item.price * 0.5);
    const newCredits = giveCredits(client, db, userId, guildId, sellPrice);

    const name = item[lang]?.name || item.en?.name || itemId;
    const c = new ContainerBuilder().setAccentColor(0xe67e22)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${em('small_check', em('ic_ok', '✅'))} ${t('inventory.sellSuccess', lang)}\n**${em('ic_bag', '📦')} ${name}** · ${t('inventory.soldFor', lang, { price: sellPrice.toLocaleString() })} ${em('ic_credit', '🪙')}`))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${t('inventory.newBalanceLabel', lang)} : ${newCredits.toLocaleString()} ${em('ic_credit', '🪙')} · ${guildName}`));
    return message.reply({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
}

// the inventory card for other plugins (the Inventory button of /profile)
module.exports.view = inventoryView;
