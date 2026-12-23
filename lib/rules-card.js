'use strict';
// ═══ THE /rules CARDS ═══
//   posted   what members read: a name to remember, then its sentence. One message, or several when the rules are long
//   home     for the admins: what is posted, and what can be done
//   options  the coloured line, the role given on accept, the way back to the previous version
//   who      the last members who accepted
//   draft    what the AI wrote, before anything is posted
// No coloured line anywhere, unless the admins pick one for the posted rules. Words: lang/<l>/rules.json. Everything a button
// does is in plugins/rules.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType, MessageFlags } = require('discord.js');
const v2 = require('./games/v2');
const { icon, iconObj, shows } = require('./ui/icons');
const { t } = require('./i18n');
const F = require('./rules-format');

const V2 = MessageFlags.IsComponentsV2;
const COLORS = { gold: '#E6A817', blue: '#378ADD', green: '#23A55A', red: '#E74C3C', purple: '#7F77DD', teal: '#1D9E75', orange: '#D85A30', grey: '#4E5058' };
const DOTS = { gold: '🟡', blue: '🔵', green: '🟢', red: '🔴', purple: '🟣', teal: '🔷', orange: '🟠', grey: '⚪' };
const colorOf = (row) => (/^#[0-9a-f]{6}$/i.test(row.color || '') ? parseInt(row.color.slice(1), 16) : null);
const colorName = (row) => Object.keys(COLORS).find((k) => COLORS[k].toLowerCase() === String(row.color || '').toLowerCase()) || 'none';

// with an interaction (a reply only that member reads), every /command in the words becomes a clickable pill (lib/cmd)
const words = (lang, ix = null) => (k, v) => {
    const s = t(`rules.${k}`, lang, v || {});
    if (!ix?.isRepliable) return s;
    try { return require('./cmd').links(s, { client: ix.client, guild: ix.guild, member: ix.member }); } catch { return s; }
};
const row = (...c) => ({ row: new ActionRowBuilder().addComponents(...c) });
const btn = (id, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(String(label).slice(0, 80)).setEmoji(emoji).setStyle(style);
// Discord keeps the last choice of a menu that comes back under the same name, and picking it again does nothing: a new name each time
const fresh = (id) => `${id}:${Date.now().toString(36)}`;
const plural = (T, n) => (n === 0 ? T('accepted0') : n === 1 ? T('accepted1') : T('acceptedCount', { n }));
const howMany = (T, n) => (n === 1 ? T('rules1') : T('rulesN', { n }));

// ─── the text, drawn ───
// :ic_shield: becomes ARCHON's icon of that name (config/emojis.js), :name: this server's emoji of that name (rules copied
// from a Discord message come that way). The other names stay as typed: Discord draws :warning: itself. What would only show as
// a bare :name: goes: a code of ARCHON's without its icon, an emoji that was deleted or that lives on a server ARCHON isn't in.
const KIND = { ic_shield: 'shield', ic_users: 'users', ic_general: 'messages', ic_lock: 'lock', ic_games: 'games', ic_voice: 'voice', ic_ticket: 'ch_ticket', ic_link: 'link', ic_flag: 'flag', ic_heal: 'heal' };
const GONE = '\0';
function icons(text, where) {
    const guild = where?.guild || where;
    let E = {};
    try { E = require('../config/emojis'); } catch { /* not there: only the codes with an id are left to look at */ }
    return text.replace(/<a?:\w{2,32}:\d{15,25}>|(?<!<a?):([A-Za-z0-9_]{2,32}):(?!\d)/g, (all, key) => {
        if (!key) return shows(all, where) ? all : GONE;
        const v = E[key];
        if (KIND[key]) return icon(KIND[key], where);
        if (typeof v === 'string' && v) return /^<a?:\w+:\d+>$/.test(v) && !shows(v, where) ? GONE : v;
        const e = guild?.emojis?.cache?.find?.((x) => x.name === key && x.available !== false);
        return e ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : key.startsWith('ic_') ? GONE : all;
    });
}
// The spaces around an icon that goes: one is left between two words, none at either end nor before a full stop. A line that
// held nothing else goes with it
const tidy = (s) => (s.includes(GONE) ? s.replace(/^(?:[ \t\0]*\0[ \t\0]*(?:\n|$))+|\n[ \t\0]*\0[ \t\0]*(?=\n|$)/g, '').replace(/[ \t\0]*\0[ \t\0]*/g, (gap, at, all) => {
    const before = all.slice(0, at), after = all.slice(at + gap.length);
    if (/(?:^|[\s([])[*_~|]*$/.test(before) || /^[*_~|]*(?:\s|$)/.test(after)) return '';
    return /[ \t]$/.test(gap) || (/^[ \t]/.test(gap) && !/^[.,;:!?)\]…。，、；：！？]/.test(after)) ? ' ' : '';
}) : s);
// Links and icons. What is between `backticks` stays as typed: Discord shows the raw code of a link there
const dress = (text, where, names = F.namesOf(where?.guild || where)) => tidy(String(text).split(/(```[\s\S]*?```|`[^`\n]+`)/).map((s, i) => (i % 2 ? s : F.links(icons(s, where), where?.guild || where, names).replace(/[ \t]{2,}/g, ' '))).join(''));

// The pieces of the text as blocks: { t: what to show, line: a separator above it, gap: blank lines above it, title: a section's name }
function blocks(text, where, { pretty = true } = {}) {
    const names = F.namesOf(where?.guild || where), D = (s) => dress(s, where, names);
    const turkish = /[ğışİ]/.test(text);   // there, i becomes İ
    const digits = icon('num_0', where) !== '0\uFE0F\u20E3';   // ARCHON's number icons, else plain numbers
    const num = (n) => (pretty && n >= 1 && (n <= 9 || digits) && n <= 999 ? String(n).split('').map((d) => icon(`num_${d}`, where)).join('') : `**${n}.**`);
    const out = [];
    let hr = false;
    // an icon that goes can leave an empty text, and Discord refuses those
    const add = (s, more = {}) => { if (s.replace(/^(-#|#{1,3})(?=\s|$)/gm, '').trim()) { out.push({ t: s, gap: out.at(-1)?.title ? 0 : 1, ...more, line: out.length > 0 && !!(more.line || hr) }); hr = false; } };
    // laid out by its owner: their titles, their fonts and their blank lines stay
    const typed = F.written(text);
    if (typed) {
        for (const p of typed) { if (p.hr) hr = true; else add(`${p.n === undefined ? '' : `${num(p.n)} `}${D(p.t)}`.trimEnd(), { gap: p.gap }); }
        return out;
    }
    const pieces = F.read(text);
    // "-# why" under the rules (what the AI writes): three sizes, the name, the rule, then the reason in small
    const sizes = pieces.some((p) => p.name && p.lines.some((l) => l.startsWith('-# ')));
    for (const p of pieces) {
        if (p.hr) hr = true;
        else if (p.section !== undefined) add(`${sizes ? '##' : '###'} ${D(p.section).trim()}`, { line: true, title: true });
        else if (p.note) add(D(p.note), { line: true, note: true });
        else if (p.text !== undefined) add(D(p.text));
        else {
            const name = D(p.name || '').trim(), lines = p.lines.map(D).filter(Boolean);
            // the sentence after a name gets a line of its own, so it starts with a capital (not an address, nor "iPhone")
            if (name && lines.length) lines[0] = lines[0].replace(/^\p{Ll}(?!\p{Lu}|[.)]\s|\S*[.:/@]\S)/u, (c) => (c === 'i' && turkish ? 'İ' : c.toUpperCase()));
            const first = name ? `**${name}**` : lines.shift() || '';
            add([sizes && name ? `### ${num(p.rule)} ${name}` : `${num(p.rule)} ${first}`.trimEnd(), ...lines].join('\n'));
        }
    }
    return out;
}

// ─── fitting Discord's limits ───
// One message holds 4000 characters of text and 40 components. Long rules lose the number icons first (30 characters each),
// then go on in a second message. What stands between two lines shares one text: its blank lines are real ones.
const TEXT = 4000, BLOCK = 3890, BLOCKS = 27;   // BLOCK: lib/games/v2 cuts a text at 3900
const cost = (b) => b.t.length + 1 + (b.gap || 0), size = (bs) => bs.reduce((n, b) => n + cost(b), 0);
const parts = (bs) => bs.reduce((n, b) => n + (b.line ? 2 : 1), 0);

// a single text longer than a message: cut at a line, else at a space
function cut(b, max) {
    const out = [];
    let s = b.t;
    while (s.length > max) {
        const near = Math.max(s.lastIndexOf('\n', max), max * 0.6 < s.lastIndexOf(' ', max) ? s.lastIndexOf(' ', max) : 0) || max;
        out.push(s.slice(0, near).trimEnd());
        s = s.slice(near).trimStart();
    }
    out.push(s);
    return out.map((x, i) => (i ? { t: x } : { ...b, t: x }));
}
function squeeze(bs) {
    const join = (keep) => bs.reduce((out, b) => {
        const last = out.at(-1);
        if (last && !keep(b)) { last.t += `${'\n'.repeat(1 + (b.gap || 0))}${b.t}`; last.note = b.note; } else out.push({ ...b });
        return out;
    }, []);
    const by = join((b) => b.line);
    return parts(by) <= BLOCKS ? by : join(() => false);
}
function pages(text, where, reserved) {
    const max = Math.min(TEXT - reserved, BLOCK);
    let bs = blocks(text, where);
    if (size(bs) > max) bs = blocks(text, where, { pretty: false });
    const out = [[]];
    let left = max;
    for (const b of bs.flatMap((x) => cut(x, max - 10))) {
        if (cost(b) > left && out.at(-1).length) {
            const page = [], prev = out.at(-1);
            if (prev.length > 1 && prev.at(-1).title) page.push({ ...prev.pop(), line: false });   // a section's name goes with its rules
            out.push(page);
            left = max - size(page);
        }
        out.at(-1).push(out.at(-1).length ? b : { ...b, line: false });
        left -= cost(b);
    }
    return out.map(squeeze);
}
const items = (bs) => bs.flatMap((b) => (b.line ? [{ rule: true }, { text: b.t }] : [{ text: b.t }]));

// ─── what members read ───
// → a list of messages (nearly always one). accepted: how many did · viewer: true when the reader already accepted
// translatedTo: the language's name, on a private translation: no buttons, the original is the one that counts
function posted(guild, data, lang, { where = guild, text, accepted = 0, viewer = false, translatedTo } = {}) {
    const T = words(lang, where?.isRepliable ? where : null);
    const body = String(text ?? data.rules_text ?? '').trim(), title = dress(data.title || '', where).trim() || T('title');
    if (!body) return [v2.card(null, [{ text: `## ${icon('gavel', where)} ${title}\n${T('notConfigured')}\n-# ${T('editHint')}` }])];
    const head = `## ${icon('gavel', where)} ${title}\n-# ${translatedTo ? T('translatedNote', { language: translatedTo }) : T('sub')}`;
    const role = data.accept_role_id && guild.roles.cache.has(String(data.accept_role_id));
    const foot = translatedTo ? '' : `-# ${[role && accepted ? plural(T, accepted) : null, data.updated_at ? T('updated', { when: `<t:${data.updated_at}:R>` }) : null].filter(Boolean).join(' · ')}`;
    const all = pages(body, where, head.length + foot.length + 20);
    return all.map((bs, i) => {
        const first = i === 0, last = i === all.length - 1;
        const out = first ? [guild.iconURL?.() ? { thumbnail: [head, guild.iconURL({ extension: 'png', size: 128 })] } : { text: head }, { rule: true }] : [];
        out.push(...items(bs));
        if (last && !translatedTo) {
            if (!bs.at(-1)?.note) out.push({ rule: true });
            out.push(row(...(role ? [btn('rules:accept', T(viewer ? 'btnAccepted' : 'btnAccept'), icon('check', where), viewer ? ButtonStyle.Secondary : ButtonStyle.Success).setDisabled(viewer)] : []),
                btn('rules:tr', T('btnTranslate'), icon('language', where))));
            if (foot.length > 3) out.push({ text: foot });
        }
        return v2.card(colorOf(data), out);
    });
}

// ─── for the admins ───
const view = (list) => ({ ...v2.card(null, list), flags: V2 });
const channelSelect = (T) => new ChannelSelectMenuBuilder().setCustomId('rules:channel').setPlaceholder(T('pickChannel')).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1);

// state: { kind: posted | none | gone | moved | closed, channel, old } (plugins/rules.js) · found: the rules channel has a text of its own
function home(guild, data, lang, { where, state, accepted = 0, found = false }) {
    const T = words(lang, where), n = F.count(data.rules_text), channel = state.channel ? `<#${state.channel.id}>` : '';
    const title = `## ${icon('ch_rules', where)} ${T('homeTitle')}`;
    if (!String(data.rules_text || '').trim()) return view([
        { text: `${title}\n${T('empty')}${found && channel ? `\n-# ${T('emptyFound', { channel })}` : ''}` },
        row(btn('rules:ai', T('btnAi'), icon('sparkle', where), ButtonStyle.Primary), btn('rules:edit', T('btnSelf'), icon('edit', where))),
    ]);
    const role = data.accept_role_id ? guild.roles.cache.get(String(data.accept_role_id)) : null;
    const line = {
        posted: () => `${icon('ok', where)} ${T('posted', { channel })}`, none: () => `${icon('unset', where)} ${T('notPosted')}`,
        closed: () => `${icon('warn', where)} ${T('lostAccess', { channel })}`, gone: () => `${icon('warn', where)} ${T('postGone')}`, moved: () => `${icon('warn', where)} ${T('moved', { old: `<#${state.old.id}>`, channel })}`,
    }[state.kind]();
    const gives = role ? `${icon('ok', where)} ${T('gives', { role: `<@&${role.id}>` })}\n-# ${plural(T, accepted)}`
        : data.accept_role_id ? `${icon('warn', where)} ${T('roleGone')}` : `${icon('unset', where)} ${T('noRole')}`;
    const post = state.kind === 'posted' ? [] : state.channel
        ? [row(btn('rules:postnow', T('btnPost', { channel: `#${state.channel.name}` }), icon('check', where), ButtonStyle.Success))] : [row(channelSelect(T))];
    return view([
        { text: `${title}\n-# ${howMany(T, n)}${data.updated_at ? ` · ${T('updated', { when: `<t:${data.updated_at}:R>` })}` : ''}` }, { rule: true },
        { text: `${line}\n${gives}` }, { rule: true },
        ...post,
        row(btn('rules:edit', T('btnEdit'), icon('edit', where)), btn('rules:polish', T('btnImprove'), icon('sparkle', where))),
        row(btn('rules:view', T('btnPreview'), icon('eye', where)), btn('rules:options', T('btnOptions'), iconObj('ic_settings', where, '🔧'))),
    ]);
}

// undo / redo: the version of the text to go back to, or to put back (its number: a card opened earlier never undoes a later change)
function options(guild, data, lang, { where, undo = null, redo = null }) {
    const T = words(lang, where), now = colorName(data), role = data.accept_role_id ? guild.roles.cache.get(String(data.accept_role_id)) : null;
    const colour = new StringSelectMenuBuilder().setCustomId('rules:color').setPlaceholder(T('line')).addOptions(
        { label: T('lineNone'), value: 'none', default: now === 'none', emoji: icon('unset', where) },
        ...Object.keys(COLORS).map((k) => ({ label: T(`color_${k}`), value: k, default: k === now, emoji: DOTS[k] })));
    const pick = new RoleSelectMenuBuilder().setCustomId(fresh('rules:role')).setPlaceholder(T('rolePick')).setMinValues(0).setMaxValues(1);
    if (role) pick.setDefaultRoles(role.id);
    return view([
        { text: `## ${iconObjText('ic_settings', where, '🔧')} ${T('btnOptions')}\n-# ${T('optSub')}` }, { rule: true },
        { text: `### ${T('line')}` }, row(colour),
        { text: `### ${T('role')}` }, row(pick), { text: `-# ${T('roleHint')}` }, { rule: true },
        row(btn('rules:home', T('btnBack'), icon('page_prev', where)), btn('rules:who', T('btnWho'), icon('users', where))),
        ...(undo || redo ? [row(...(undo ? [btn(`rules:undo:${undo}`, T('btnPrev'), icon('history', where))] : []), ...(redo ? [btn(`rules:redo:${redo}`, T('btnNext'), icon('refresh', where))] : []))] : []),
    ]);
}
const iconObjText = (key, where, fallback) => { const e = iconObj(key, where, fallback); return typeof e === 'string' ? e : `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`; };

// list: [{ user_id, accepted_at }], the latest first
function who(lang, { where, list, accepted }) {
    const T = words(lang, where);
    return view([
        { text: `## ${icon('users', where)} ${T('btnWho')}\n-# ${plural(T, accepted)}${accepted > list.length ? ` · ${T('whoLast', { n: list.length })}` : ''}` }, { rule: true },
        ...(list.length ? [{ text: list.map((r) => `<@${r.user_id}> · <t:${r.accepted_at}:R>`).join('\n') }, { rule: true }] : []),
        row(btn('rules:options', T('btnBack'), icon('page_prev', where))),
    ]);
}

// What the AI wrote, as members will see it. id: the draft its buttons act on · fewer: rules missing compared with the current ones · left: drafts left today
// base: the AI didn't answer, these are the standard rules · short: the end of the text it started from is missing
// → a list of messages, the buttons are on the last one
function draft(lang, { where, id, text, channel = null, fewer = 0, left = null, base = false, short = false, again = false }) {
    const T = words(lang, where);
    const notes = [base ? `${icon('warn', where)} ${T('draftBase')}` : null, short ? `${icon('warn', where)} ${T('modalCut')}` : null,
        fewer > 0 ? `${icon('warn', where)} ${fewer === 1 ? T('fewer1') : T('fewerN', { n: fewer })}` : null].filter(Boolean);
    const head = `## ${icon('sparkle', where)} ${T('draftTitle')}`, sub = [`-# ${T('draftSub')}`, ...notes].join('\n');
    const foot = left !== null && left <= 2 ? `-# ${left === 0 ? T('left0') : left === 1 ? T('left1') : T('leftN', { n: left })}` : '';
    const menu = new StringSelectMenuBuilder().setCustomId(fresh(`rules:change:${id}`)).setPlaceholder(T('change')).addOptions(
        ...[['shorter', 'unset'], ['friendlier', 'users'], ['stricter', 'shield'], ...(again ? [['another', 'refresh']] : [])]
            .map(([k, i]) => ({ label: T(`c_${k}`), value: k, emoji: icon(i, where) })));
    const all = pages(text, where, head.length + sub.length + foot.length + 20), one = all.length === 1;
    return all.map((bs, i) => view([
        ...(i === 0 ? [{ text: one ? `${head}\n${sub}` : head }, { rule: true }] : []), ...items(bs),
        // in several messages, only the last one is replaced once the rules are posted: "nothing is posted yet" goes there
        ...(i < all.length - 1 ? [] : [{ rule: true }, ...(one ? [] : [{ text: sub }]),
            row(btn(`rules:aisave:${id}`, channel ? T('btnPost', { channel: `#${channel.name}` }) : T('btnSave'), icon('check', where), ButtonStyle.Success)),
            row(menu),
            // these open a form: buttons, since a menu would keep them picked once the form is closed
            row(btn(`rules:aiedit:${id}`, T('btnEdit'), icon('edit', where)), btn(`rules:ask:${id}`, T('btnAsk'), icon('sparkle', where)), btn(`rules:restart:${id}`, T('btnRestart'), icon('brain', where))),
            ...(foot ? [{ text: foot }] : [])]),
    ]));
}

// One line saying what was done, and what can follow. problem: why it couldn't be posted (a text, shown with a warning)
// note: done, but something is left for them · post: the channel they can go to now · pick: no rules channel yet, a menu asks for it
function done(lang, { where, line, problem = null, note = null, url = null, undo = null, redo = null, pick = false, post = null }) {
    const T = words(lang, where);
    const next = [
        ...(post ? [btn('rules:postnow', T('btnPost', { channel: `#${post.name}` }), icon('check', where), ButtonStyle.Success)] : []),
        ...(url ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(T('btnSee')).setURL(url)] : []),
        ...(undo ? [btn(`rules:undo:${undo}`, T('btnUndo'), icon('history', where))] : []), ...(redo ? [btn(`rules:redo:${redo}`, T('btnRedo'), icon('refresh', where))] : []),
        btn('rules:home', T('homeTitle'), icon('ch_rules', where)),
    ];
    return view([{ text: `${icon(problem ? 'warn' : 'ok', where)} **${line}**${problem ? `\n${problem}` : ''}${note ? `\n${icon('warn', where)} ${note}` : ''}` }, ...(pick ? [row(channelSelect(T))] : []), row(...next)]);
}

module.exports = { COLORS, colorOf, words, posted, home, options, who, draft, done, blocks, pages, dress };
