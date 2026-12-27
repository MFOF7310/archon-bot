'use strict';
// THE DEFAULT LEVEL-UP SENTENCES
// Used only when the server has no message of its own (dashboard → Leveling): an admin's text is never touched.
// The situation picks the list, then a sentence is drawn from it, never the same one twice in a row on a server.
//   early   levels 2 and 3            near   one level before a new rank ({next})
//   rank    a new rank ({rank})       jump   several levels at once ({n})
//   normal  everything else
// To add a sentence: one more line in a list. {user} and {level} must always be in it.
// Bambara has no list yet, so it keeps its single sentence (lang/bm/leveling.json → levelUpLine).
const { RANKS, rankForLevel, rankName } = require('./games/progress');

const LINES = {
    en: {
        early: [
            'Good start {user}, **level {level}** already.',
            "And we're off! {user} reaches **level {level}**.",
            '{user} is warming up: **level {level}**.',
        ],
        normal: [
            'GG {user}, **level {level}**. The chat never stood a chance.',
            '{user} leveled up again. **Level {level}**, no brakes.',
            "Someone's been busy: {user}, **level {level}**.",
            "Look who's climbing: {user}, **level {level}**.",
            '**Level {level}** unlocked for {user}.',
            'Nice one {user}, **level {level}**.',
            '{user} keeps the combo going: **level {level}**.',
            'XP bar full! {user} moves up to **level {level}**.',
        ],
        near: [
            'Boss fight ahead, {user}: **level {level}**, one more for **{next}**.',
            '{user}, **level {level}**. One level left before **{next}**.',
            'So close, {user}! **Level {level}**, and **{next}** is next.',
        ],
        rank: [
            'New rank for {user}: **{rank}**, level {level}.',
            '{user} just unlocked **{rank}** at level {level}. Respect.',
            'Make some room: {user} is now **{rank}**, level {level}.',
        ],
        jump: [
            '{user} jumps {n} levels at once: **level {level}**.',
            '+{n} levels in one go! {user} lands on **level {level}**.',
            '{user} took the elevator: {n} levels up, now **level {level}**.',
        ],
    },
    fr: {
        early: [
            'Bon début {user}, déjà **niveau {level}**.',
            "C'est parti ! {user} atteint le **niveau {level}**.",
            "{user} s'échauffe : **niveau {level}**.",
        ],
        normal: [
            'GG {user}, **niveau {level}**. Le clavier demande une pause.',
            '{user} ne lâche rien : **niveau {level}**.',
            "Quelqu'un a bien bossé : {user}, **niveau {level}**.",
            'Ça grimpe : {user} passe **niveau {level}**.',
            '**Niveau {level}** débloqué pour {user}.',
            'Bien joué {user}, **niveau {level}**.',
            '{user} enchaîne les combos : **niveau {level}**.',
            "Barre d'XP pleine ! {user} passe **niveau {level}**.",
        ],
        near: [
            'Le boss approche, {user} : **niveau {level}**, encore un pour **{next}**.',
            "{user}, **niveau {level}**. Plus qu'un niveau avant **{next}**.",
            'Tout près, {user} ! **Niveau {level}**, et **{next}** juste après.',
        ],
        rank: [
            'Nouveau rang pour {user} : **{rank}**, niveau {level}.',
            '{user} débloque **{rank}** au niveau {level}. Respect.',
            'Faites de la place : {user} passe **{rank}**, niveau {level}.',
        ],
        jump: [
            "{user} gagne {n} niveaux d'un coup : **niveau {level}**.",
            "+{n} niveaux d'un seul coup ! {user} arrive au **niveau {level}**.",
            "{user} a pris l'ascenseur : {n} niveaux de plus, **niveau {level}**.",
        ],
    },
    zh: {
        early: [
            '开局不错，{user}，已经 **{level} 级**了。',
            '出发！{user} 升到 **{level} 级**。',
            '{user} 热身完毕：**{level} 级**。',
        ],
        normal: [
            'GG {user}，**{level} 级**。键盘都累了。',
            '{user} 又升级了：**{level} 级**，停不下来。',
            '有人很努力哦：{user}，**{level} 级**。',
            '步步高升：{user} 升到 **{level} 级**。',
            '{user} 解锁 **{level} 级**。',
            '干得漂亮，{user}，**{level} 级**。',
            '{user} 连击不断：**{level} 级**。',
            '经验条满了！{user} 升到 **{level} 级**。',
        ],
        near: [
            'Boss 就在前面，{user}：**{level} 级**，再升一级就是 **{next}**。',
            '{user}，**{level} 级**。离 **{next}** 只差一级。',
            '就差一点，{user}！**{level} 级**，下一站 **{next}**。',
        ],
        rank: [
            '{user} 获得新称号：**{rank}**，{level} 级。',
            '{user} 在 {level} 级解锁了 **{rank}**，佩服！',
            '请让一让：{user} 现在是 **{rank}**，{level} 级。',
        ],
        jump: [
            '{user} 一口气升了 {n} 级：**{level} 级**。',
            '连升 {n} 级！{user} 到达 **{level} 级**。',
            '{user} 坐了电梯：连升 {n} 级，现在 **{level} 级**。',
        ],
    },
    ar: {
        early: [
            'بداية موفقة {user}، **المستوى {level}** من الآن.',
            'انطلقنا! {user} في **المستوى {level}**.',
            'انتهى الإحماء: {user}، **المستوى {level}**.',
        ],
        normal: [
            'GG {user}، **المستوى {level}**. لوحة المفاتيح تطلب استراحة.',
            'بلا توقف: {user} في **المستوى {level}**.',
            'جهد واضح: {user}، **المستوى {level}**.',
            'الصعود مستمر: {user} في **المستوى {level}**.',
            'تم فتح **المستوى {level}** لـ {user}.',
            'أحسنت {user}، **المستوى {level}**.',
            'الكومبو مستمر: {user}، **المستوى {level}**.',
            'شريط الخبرة ممتلئ! {user} إلى **المستوى {level}**.',
        ],
        near: [
            'الزعيم يقترب، {user}: **المستوى {level}**، بقي مستوى واحد قبل **{next}**.',
            '{user}، **المستوى {level}**. خطوة واحدة قبل **{next}**.',
            'اقتربنا، {user}! **المستوى {level}**، والتالي **{next}**.',
        ],
        rank: [
            'رتبة جديدة لـ {user}: **{rank}**، المستوى {level}.',
            'تم فتح رتبة **{rank}** لـ {user} في المستوى {level}. احترام!',
            'أفسحوا الطريق: {user} برتبة **{rank}**، المستوى {level}.',
        ],
        jump: [
            'قفزة +{n} دفعة واحدة! {user} في **المستوى {level}**.',
            'بالمصعد مباشرة: {user}، +{n} إلى **المستوى {level}**.',
            '+{n} في مرة واحدة: {user}، **المستوى {level}**.',
        ],
    },
};

// The emojis that suit each situation (names from config/emojis.js). Picked by hand: drawing from all of them would
// land on error, lock or timeout, which reads badly on a level-up. A new rank keeps its own emoji (plugins/leveling.js).
const EMOJIS = {
    early: ['hubSparkle', 'star', 'wave', 'hey', 'clapping'],
    normal: ['party', 'clapping', 'star', 'dart', 'speed', 'xp', 'progress', 'gamer', 'duelist', 'hubSparkle', 'aoLiGei', 'eagle', 'party_2', 'ic_levelup', 'ic_flame', 'duel_flame', 'ic_win'],
    near: ['dart', 'progress', 'ic_target'],
    jump: ['speed', 'ic_rocket', 'ic_bolt', 'duel_bolt'],
};

function situation(level, from = level - 1) {
    if (rankForLevel(level).key !== rankForLevel(from).key) return 'rank';
    if (level - from >= 2) return 'jump';
    if (RANKS.some((r) => r.min === level + 1)) return 'near';
    return level <= 3 ? 'early' : 'normal';
}

const varsOf = (level, from, lang) => ({ level, n: level - from, rank: rankName(level, lang), next: rankName(level + 1, lang) });
const fillIn = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => String(vars[k] ?? m));

// Every sentence of a situation, for the dashboard's preview. {user} stays as it is
function all({ lang, level, from = level - 1 }) {
    return (LINES[lang]?.[situation(level, from)] || []).map((s) => fillIn(s, varsOf(level, from, lang)));
}

const last = new Map();   // server → the last sentence it got
function line({ lang, user, level, from = level - 1, guildId }) {
    const list = LINES[lang]?.[situation(level, from)];
    if (!list) return null;   // no list in this language: the caller uses its single sentence
    const fresh = list.filter((s) => s !== last.get(guildId));
    const pick = fresh[Math.floor(Math.random() * fresh.length)];
    last.set(guildId, pick);
    return fillIn(pick, { user, ...varsOf(level, from, lang) });
}

module.exports = { LINES, EMOJIS, situation, line, all };
