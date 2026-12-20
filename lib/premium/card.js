'use strict';
// ARCHON CG-223 — construction de la carte premium, un seul endroit.
// Deux rendus possibles plus tard (compact / détaillé) depuis ces mêmes données.
const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
    MediaGalleryBuilder, MediaGalleryItemBuilder
} = require('discord.js');
const { t } = require('../i18n');

const GOLD = 0xE6A817;
const DIM  = 0x2c2f33;
const BRAND = '-# ARCHON CG-223 • BAMAKO_223 🇲🇱';

// Les deux-points ne s'écrivent pas pareil partout : espace avant en français,
// caractère pleine largeur en chinois.
const COLON = { fr: ' : ', zh: '：' };
const colon = (lang) => COLON[lang] || ': ';

const em = (k, fb) => { try { return require('../../config/emojis')[k] || fb; } catch { return fb; } };
const pt = (k, lang, vars) => t('premium.' + k, lang, vars || {});

// Les quatre avantages, dans l'ordre d'affichage.
const FEATURES = [
    { icon: 'ic_brain',        key: 'featAi' },
    { icon: 'ic_shield_check', key: 'featAutomod' },
    { icon: 'ic_file',         key: 'featTranscripts' },
    { icon: 'ic_lifebuoy',     key: 'featSupport' },
];

// Barre segmentée : le premier segment est un bout arrondi (s),
// le dernier aussi (e), tout ce qui est entre les deux est droit (m).
function bar(value, max, len = 8) {
    const safe = Math.max(0, Math.min(value, max));
    const filled = max > 0 ? Math.round((safe / max) * len) : 0;
    let out = '';
    for (let i = 0; i < len; i++) {
        const pos = i === 0 ? 's' : (i === len - 1 ? 'e' : 'm');
        const state = i < filled ? 'on' : 'off';
        out += em(`bar_${pos}_${state}`, state === 'on' ? '▰' : '▱');
    }
    return out;
}

const footer = () => new TextDisplayBuilder().setContent(BRAND);

function buildPremiumCard(premium, days, lang, guildName) {
    const c = new ContainerBuilder().setAccentColor(premium ? GOLD : DIM);

    const banner = process.env.PREMIUM_BANNER_URL;
    if (banner) {
        c.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner))
        );
    }

    const dot = premium ? em('online', '🟢') : em('offline', '🔴');
    const status = premium ? pt('statusActive', lang) : pt('statusInactive', lang);
    const expiry = days === null ? (premium ? pt('lifetime', lang) : '—')
                                 : `${days} ${pt('daysLabel', lang)}`;
    const price = require('../prices').usdText(lang);

    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## ${em('eagle', '🦅')} ${pt('title', lang)}\n` +
        `${dot} **${status}** ${em('dot_white', '·')} ${price}${pt('perMonth', lang)} ` +
        `${em('dot_white', '·')} ${pt('expires', lang)}${colon(lang)}${expiry}`
    ));

    // Jauge : seulement quand l'abonnement a une fin datée.
    if (premium && days !== null) {
        const period = days <= 30 ? 30 : (days <= 90 ? 90 : 365);
        c.addSeparatorComponents(new SeparatorBuilder());
        c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `-# ${pt('gaugeDays', lang)}\n${bar(days, period)}  ${days} / ${period}`
        ));
    }

    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        FEATURES.map(f =>
            `${em(f.icon, '✦')} **${pt(f.key, lang)}**\n-# ${pt(f.key + 'Desc', lang)}`
        ).join('\n\n')
    ));

    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(footer());
    return c;
}

module.exports = { buildPremiumCard, footer, bar, GOLD };
