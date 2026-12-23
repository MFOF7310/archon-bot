'use strict';
// ═══ THE RULES' TEXT, READ ═══
// Owners write rules in a hundred ways. read() turns a text into pieces, and lib/rules-card.js draws them:
//   { rule, name, lines }   a rule: its number, its name when it has one, its sentences
//   { section }   the title of a part  ·  { text }   anything else ({ text, code } for a ``` block)  ·  { hr }   a line of dashes
//   { note }   the "-# …" lines at the end
// Two ways to read. When the text has a clear shape (numbers that count 1, 2, 3, a bold title above each paragraph, a list of
// "Name: sentence"), its names and its parts are told apart. When anything doesn't fit, nothing is guessed: asTyped() shows
// line by line what the owner wrote. A posted message is drawn again long after it was written, with nobody to check it.
// A text its owner laid out by hand (`code` titles, numbered headings, ``` blocks) isn't rearranged at all: written() gives it as it is.
// write() gives the text back in the plain shape, links() turns the names of this server's channels and roles into links.

// ─── the lines ───
const BULLET = /^[-*•▪◦]\s+/;
// a line that only holds a link, or a "> quote": it belongs to the rule above, never a rule of its own
const ATTACHED = /^(>\s|<?https?:\/\/\S+>?$|\[[^\]]+\]\(<?https?:\/\/[^)\s]+>?\)$)/;
const HEAD = /^#{1,3}\s+/;
const DASH = '[─━═▬=\\-–—•·⋆✦◆▪┄┈⎯]';   // what people draw lines with: "━━━━━━", and "━━ Chat ━━" or "【Chat】" for a title
const HR = /^[\s\-–—―_=*~+.·•●○◦∘∙⋅｡°★☆✦✧✩-✰⋆◆◇◈■□▪▫▬▭❖☾☽⎯«»‹›|/\\^⊱⊰\u2500-\u259F]{3,}$/u;
const EMPTY = /^(?:_\s+_|\*\*\s+\*\*|[\s\u3164\u2800\u200b])*$/;   // "_ _", "** **": how people type a blank line
const FRAMED = new RegExp(`^${DASH}{2,}\\s*((?!${DASH})\\S.*?)\\s*${DASH}{2,}$`, 'u');
const BOXED = /^(【[^】\d]+】|〖[^〗\d]+〗)$/;
const UNSEEN = /^[\u200b\u200c\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]+/;
const TYPED = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, keycap_ten: 10 };   // ":one:" typed for 1️⃣

// An icon code (":ic_shield:", "<:name:id>") holds colons, and a colon also stands between a name and its sentence: while a text
// is read, each code is one character nobody types, and read() puts it back
const CODE = /<a?:\w{1,32}:\d{5,25}>|(?<!<a?):(?=\w*[A-Za-z])\w{2,32}:(?!\d)|[\u{F0000}-\u{FFFFD}]/gu, HIDDEN = '[\\u{F0000}-\\u{FFFFD}]';

// → { T, back }. T: [{ k: 'line' | 'head' | 'note' | 'hr' | 'code', t, raw: the line as typed, gap: how many blank lines above it, bullet, held: goes with the rule
// above, inner: typed further right }] · back: puts the icon codes back in a string
function cut(text) {
    const codes = [], back = (s) => s.replace(new RegExp(HIDDEN, 'gu'), (c) => codes[c.codePointAt(0) - 0xF0000] ?? c);
    const typed = String(text || '').replace(/\r/g, '').split('\n'), room = (l) => /^\s*/.exec(l.replace(/\t/g, '  '))[0].length, edge = Math.min(...typed.filter((l) => l.trim()).map(room));
    let raw = typed.map((l) => l.trim().replace(UNSEEN, '').trim());
    if (raw.some(Boolean) && raw.every((l) => !l || l.startsWith('>'))) raw = raw.map((l) => l.replace(/^>{1,3}\s*/, ''));   // all of it quoted
    const out = [];
    let gap = 0, code = null, now = '';
    const add = (k, t, more) => { out.push({ k, t, gap, raw: now, ...more }); gap = 0; };
    const line = (l, inner = false) => {
        l = l.replace(/^>>>\s*/, '').replace(/^:(\w+):/, (all, key) => (TYPED[key] ? `${TYPED[key]}.` : all)).replace(CODE, (c) => String.fromCodePoint(0xF0000 + codes.push(c) - 1));
        now = l;
        if (!HR.test(l)) l = l.replace(FRAMED, (all, s) => (/[\p{L}\p{N}]/u.test(s) ? `## ${s}` : '-----')).replace(BOXED, '## $1');   // "━━ 🌟 ━━" is a line too
        if (EMPTY.test(l)) gap++;
        else if (HR.test(l)) add('hr', l);
        else if (HEAD.test(l)) add('head', once(l.replace(HEAD, '')));
        else if (/^-#\s/.test(l)) add('note', l);
        else { const bullet = BULLET.test(l); add('line', once(l.replace(BULLET, '')), { bullet, held: bullet || ATTACHED.test(l), inner }); }
    };
    raw.forEach((l, i) => {
        // ``` blocks keep their spaces, and nothing in them is read
        const end = typed[i].indexOf('```', code ? 0 : typed[i].indexOf('```') + 3);
        if (code) {
            code.push(end < 0 ? typed[i].trimEnd() : typed[i].slice(0, end + 3));
            if (end >= 0) { add('code', code.join('\n')); code = null; const rest = typed[i].slice(end + 3).trim(); if (rest) line(rest); }
        } else if (l.startsWith('```') && end < 0) code = [l];
        else if (l.startsWith('```')) { add('code', typed[i].slice(0, end + 3).trim()); const rest = typed[i].slice(end + 3).trim(); if (rest) line(rest); } else line(l, room(typed[i]) - edge > 1);
    });
    if (code) add('code', code.join('\n'));
    return { T: out, back };
}

// ─── the number in front of a line ───
const ZEROS = [0x30, 0xFF10, 0x660, 0x6F0, 0x966];   // 1 １ ١ ۱ १
const DIGIT = '0-9０-９٠-٩۰-۹०-९';
const toInt = (s) => Number([...s].map((c) => c.codePointAt(0) - ZEROS.find((z) => c.codePointAt(0) >= z && c.codePointAt(0) <= z + 9)).join(''));
const HAN = '零一二三四五六七八九', ROMAN = { I: 1, V: 5, X: 10 };
const han = (s) => (s.includes('十') ? (s[0] === '十' ? 1 : HAN.indexOf(s[0])) * 10 + (s.at(-1) === '十' ? 0 : HAN.indexOf(s.at(-1))) : s.length === 1 ? HAN.indexOf(s) : NaN);
const roman = (s) => [...s].reduce((n, c, i) => n + (ROMAN[c] < (ROMAN[s[i + 1]] || 0) ? -ROMAN[c] : ROMAN[c]), 0);
const WORD = new RegExp(`^(?:rule|r[eèé]gle|regla|regra|regel|regola|правило|art(?:icle|ículo|igo|ikel)?\\.?|规则|規則|第|المادة|القاعدة|قاعدة|القانون|§)\\s*(?:n[°ºo]\\.?\\s*|#\\s*|№\\s*)?(?=[${DIGIT}])`, 'iu');
const KEYCAP = /^((?:[0-9]\uFE0F?\u20E3){1,2}|\u{1F51F}|[①-⑳❶-❿])\s*[.)•·:：、–—-]?\s*/u;
const capOf = (s) => { const c = s.codePointAt(0); return c === 0x1F51F ? 10 : c >= 0x2776 ? c - 0x2775 : c >= 0x2460 ? c - 0x245F : Number(s.replace(/\D/g, '')); };
const PLAIN = new RegExp(`^([(（]?)([${DIGIT}]{1,3})(\\s*)([条條][:：、.]?|[.)）\\]•·:：、．–—-]+)(\\s*)`, 'u');
const BARE = new RegExp(`^([${DIGIT}]{1,3})(?:er|re|e|[ºª°])?(?=\\s|$|\\*\\*|__)\\s*`, 'u');
const ANY = new RegExp(`^(?:n[°ºo]\\.?\\s?)?([^\\p{L}\\p{N}\\s]{0,4})\\s?([${DIGIT}]{1,3})(er|re|ère|e|[eè]me|nde?|st|rd|th|[ºª])?([^\\p{L}\\p{N}]{1,6}?)(?=[\\p{L}\\p{Extended_Pictographic}"«“(]|${HIDDEN}|\\*\\*|__|<[@#])`, 'iu');
// what people put in front of it: an emoji, one of ARCHON's icon codes, an arrow
const ICON = '(?:(?!\\u{1F51F})\\p{Extended_Pictographic}\\uFE0F?(?:\\u200D\\p{Extended_Pictographic}\\uFE0F?)*|[\\u{F0000}-\\u{FFFFD}])';
const LEAD = new RegExp(`^(?:(?:${ICON}|[-•▪◦➤►▶»→])\\s*)+`, 'u'), ICONS = new RegExp(`^(?:${ICON}\\s*)+`, 'u');
// what stands between the number and the rule goes with the number: "Rule 1 | X", "**Rule 1** : X", "1️⃣ ➜ X"
const MARKS = '\\*\\*\\*?|__|~~|\\|\\||`', MARK = new RegExp(MARKS, 'g'), OPENING = new RegExp(`^(?:${MARKS})+`);
const EMPTIED = new RegExp(`^(${MARKS})[^\\p{L}\\p{N}\\p{Extended_Pictographic}\\u{F0000}-\\u{FFFFD}<]*\\1\\s*`, 'u'), SIGNS = new RegExp(`^((?:${MARKS})*)(?:[|｜/=~>»→➜➔➤►:：.)•·–—-]+\\s+)+`, 'u');
const between = (s) => s.replace(EMPTIED, '').replace(SIGNS, '$1');

// → { n, rest, how: the way it is written, strict, weak } or null. strict: a number for sure. Without it ("1/ X", "#1 X", "1 X",
// "一、X", "I. X") only the whole text can tell. weak: "3-day ban", "Rule 3 also applies…", numbers only where one is expected
function mark(line) {
    const lead = LEAD.exec(line)?.[0];
    if (lead && lead.length < line.length) {   // "🤝 1. Be kind": the emoji goes in front of the name instead
        const m = mark(line.slice(lead.length)), icon = lead.replace(/[-•▪◦➤►▶»→]\uFE0F?/g, '').trim();
        return m && { ...m, rest: icon && m.rest ? `${icon} ${m.rest}` : m.rest };
    }
    // what opens before the number ("**", "`", "**__"…): "**1.** Respect" closes it right after the number, "**1. Respect**" later on,
    // "**__Rule 1__: Respect**" one of the two
    const marks = OPENING.exec(line)?.[0] || '', bare = line.slice(marks.length).trimStart(), word = WORD.exec(bare)?.[0] || '', s = bare.slice(word.length);
    const after = (m) => {
        const open = marks.match(MARK) || [], all = open.length;
        let x = s.slice(m[0].length);
        while (open.length && x.startsWith(open.at(-1))) x = x.slice(open.pop().length);
        const closed = open.length < all;
        return { closed, rest: x.trim() ? open.join('') + (closed ? x.trimStart() : x) : '' };
    };
    const give = (n, m, how, more) => { const a = after(m); return { n, how, strict: true, rest: word && !/[\p{L}\p{N}\u{F0000}-\u{FFFFD}]/u.test(a.rest) ? '' : word || how === 'cap' || a.closed ? between(a.rest) : a.rest, ...more }; };
    let m = KEYCAP.exec(s);
    if (m) return give(capOf(m[1]), m, word ? 'word' : 'cap');
    m = PLAIN.exec(s);
    if (m) {
        const next = s.slice(m[0].length), dash = /^[–—-]/.test(m[4]), tight = !m[3] && !m[5];
        if (!(/^[.:–—-]/.test(m[4]) && !m[5] && new RegExp(`^[${DIGIT}]`, 'u').test(next)))   // 20:00, 1.5
            return give(toInt(m[2]), m, word ? 'word' : `${m[1] ? '(' : ''}${dash ? '-' : m[4][0]}`, { weak: word ? /^[条條]$/.test(m[4]) && !m[5] : dash && tight && /^\p{Ll}/u.test(next), bare: !!word });
    }
    m = word && BARE.exec(s);
    if (m) return give(toInt(m[1]), m, 'word', { weak: /^\p{Ll}/u.test(s.slice(m[0].length)), bare: true });
    if (word) return null;
    m = /^[(（]?(?:第|规则|規則)?([一二三四五六七八九十]{1,3})([、.．:：)）]|[条條章节][:：、.]?)\s*/u.exec(s);
    if (m) return { ...give(han(m[1]), m, `han${m[2][0]}`), strict: false };
    m = /^([IVX]{1,6})\s*[.):–-]\s+/.exec(s);
    if (m) return { ...give(roman(m[1]), m, 'roman'), strict: false };
    m = ANY.exec(line);
    if (!m) return null;
    // "**1** Respect", "**1 | Respect**": the marks that are still open are opened again
    const open = (m[1].match(MARK) || []).filter((x) => !m[4].includes(x)).join(''), rest = line.slice(m[0].length);
    return { n: toInt(m[2]), rest: open + rest, how: `${m[1]}1${m[3] ? 'e' : ''}${m[4]}`.replace(/\s/g, ''), strict: false };
}

// ─── words ───
const around = (mark) => new RegExp(`^((?:${ICON}\\s*)*)(${mark})((?:(?!\\2).)+)\\2((?:\\s*${ICON})*)\\s*:?$`, 'u');
const WRAPPED = around('\\*\\*\\*?|__'), CODED = around('`');   // "**Respect**", "🤝 **Respect**", "📌 **VOICE** 📌" · "`RESPECT` ⚠️"
// bold typed over bold, "****Respect****" or "**🤝 **Respect****": once is enough
const TWICE = new RegExp(`^((?:${ICON}\\s*)*)\\*\\*((?:[^*]*[\\s_])?\\*\\*[^\\s*](?:[^*]*[^\\s*])?\\*\\*.*)\\*\\*((?:\\s*${ICON})*)$`, 'u');
const once = (s) => s.replace(TWICE, (all, before, x, after) => (x.split('**').length % 2 ? `${before}**${x.replace(/\*\*/g, '')}**${after}` : all));
const unwrap = (s, re) => { let x = s.trim(); while (re.test(x)) x = x.replace(re, '$1$3$4').trim(); return x; };   // "__**Respect**__" too
const strip = (s) => unwrap(s, WRAPPED);
const bold = (s) => WRAPPED.test(s);
const even = (s) => ['`', '**', '__', '~~', '||'].every((x) => s.split(x).length % 2);   // everything that opens is closed
// A name is shown in bold: its own marks go, and the `code` some owners put around a title with them
const plain = (s) => { const x = strip(unwrap(strip(s), CODED)).replace(/\*\*|__/g, '').replace(/\s*[:：]$/, ''); return even(x) ? x : x.replace(/`|~~|\|\|/g, ''); };
const capitals = (s) => s === s.toUpperCase() && /\p{Lu}{3}/u.test(s);
const closed = (s) => /[.!?。！？…]["'»”)*_]*$/u.test(s);   // a whole sentence
// "Server rules", "📜 Règles du serveur", "服务器规则", "قوانين السيرفر": the title of the whole text. "Follow Discord's rules" is a rule
const ABOUT = /rules|r[èe]gle|r[èe]glement|normas|reglas|regras|regeln|regole|zasady|regulamin|kurallar|правила|peraturan|规则|守则|規則|قوانين|قواعد/iu;
const TITLES = [/^(?:[\p{Lu}\p{N}]\S*\s+|(?:the|our|my|server|discord|community|chat|clan)\s+){0,4}(?:[Rr]ules|RULES)(?:\s+(?:of|for|and|&|OF|FOR|AND)\s.*)?$/u,
    /^(?:(?:les|nos|le|notre|la|liste des)\s+)?(?:r[èe]gles?|r[èe]glement)(?:\s+(?:du|de|des|d['’]|g[ée]n[ée]ra|int[ée]rie|et\s|à).*)?$/iu, /^(?:las\s+|as\s+)?(?:normas|reglas|regras)(?:\s+(?:d[aeo]|gen|y\s|para).*)?$/iu,
    /^\p{L}*[\s-]?(?:regeln|regole|kurallar|правила|zasady|regulamin)(?:\s+(?:de[lr]|сервера|serwera|discord).*)?$/iu, /^\S{0,10}(?:规则|守则|規則)$/u, /^(?:ال)?(?:قوانين|قواعد)(?:\s.*)?$/u];
const ORDER = /^(?:follow|respect|obey|abide|read|break|know|learn|please|no|don['’]t)\b/i;
function isTitle(s) {
    const x = strip(s.replace(/^[^\p{L}\p{N}*_]+|[^\p{L}\p{N}*_]+$/gu, '')).replace(/^\P{L}+|\P{L}+$/gu, '');
    return x.length <= 60 && !ORDER.test(x) && TITLES.some((re) => re.test(x));
}

// "Name: sentence", "**Name** - sentence", "**Name** Sentence" or "**Name**" → [name, sentence]. Bold words that open a sentence
// ("**Do not** share…") aren't a name, and in a script without capitals (Chinese, Arabic) nothing tells: they stay in the sentence
function named(s) {
    const icon = ICONS.exec(s)?.[0] || '';
    if (icon && icon.length < s.length) {
        const [name, text] = named(s.slice(icon.length));
        return name ? [`${icon.trim()} ${name}`, text] : ['', s];
    }
    if (bold(s) && s.length <= 84) return [plain(s), ''];
    let m = /^(\*\*\*?|__)(.{1,80}?)\1\s*([:：·•|–—-]*)\s*(.*)$/u.exec(s);
    if (m && (!m[4] || m[3] || /[:：]\s*$/.test(m[2]) || /^[\p{Lu}\p{Lt}\p{N}"«“]/u.test(m[4]))) return [plain(m[2].replace(m[4] ? /\s*[:：.]\s*$/ : /\s*[:：]\s*$/, '')), m[4]];
    m = /^([^:：*_`<>\n]{2,60}?)\s*(?::\s+|：\s*)(.+)$/u.exec(s);
    return m && !/https?$/i.test(m[1]) && even(m[1]) ? [m[1].trim(), m[2]] : ['', s];   // "||Secret: be kind||" stays in one piece
}
const whole = (x) => named(x.t).every(Boolean);

// ─── the pieces ───
function pieces() {
    const out = [];
    let rule = null;
    return {
        out,
        rule(n, s, name = '') { const [first, text] = name ? [name, s] : named(s); out.push(rule = { rule: n, name: first, lines: text ? [text] : [] }); return rule; },
        under(x) { if (rule) rule.lines.push(x.bullet ? `• ${x.t}` : x.t); else this.text(x); },
        text(x) {
            rule = null;
            const last = out.at(-1), t = x.bullet ? `• ${x.t}` : x.t;
            if (x.k === 'code') out.push({ text: t, code: true });
            else if (last?.text !== undefined && !last.code) last.text += `${x.gap ? '\n\n' : '\n'}${t}`; else out.push({ text: t });
        },
        section(s) { rule = null; out.push({ section: strip(s).replace(/\s*[:：]$/, '') }); },
        hr() { rule = null; if (out.length) out.push({ hr: true }); },
        note(x) { rule = null; const last = out.at(-1); if (last?.note) last.note += `\n${x.t}`; else out.push({ note: x.t }); },
        get open() { return !!rule; },
    };
}

// ─── a text that numbers its rules ───
// Do these numbers count? One typed twice, or some missing, is the owner's own; 1 again is a new part. Written in several ways
// ("1. 2. 21 - 23 h"), they have to follow each other
const counts = (list) => {
    const same = list.every((m) => m.how === list[0].how && m.strict);
    return list.length > 1 && list.every((m, k) => !k || m.n === 1 || (m.n >= list[k - 1].n && (same || m.n <= list[k - 1].n + 2)));
};

// → { rules: [{ i, n, rest }], parts: [i] } or null when nobody could tell for sure
function numbering(T) {
    const bullets = T.every((x) => x.k !== 'line' || x.held);   // "• 1 - Be nice" on every line
    const all = T.flatMap((x, i) => { const m = x.k === 'head' || (x.k === 'line' && (!x.held || (bullets && x.bullet))) ? mark(x.t) : null; return m ? [{ ...m, i, how: x.k === 'head' ? `#${m.how}` : m.how }] : []; }).filter((m, k, list) => !T[m.i].inner || list.every((x) => T[x.i].inner));   // "   1." under "1." is a point of that rule
    // "3-day" or "Rule 3 also applies…" are numbers when the text writes "1-" or "Rule 1", and only the one that comes next
    // ("Rule 2: see the staff" among "1. 2. 3." only speaks about one)
    let prev = 0;
    const words = all.find((m) => m.strict)?.how === 'word';
    const sure = all.filter((m) => {
        const ok = m.strict && (words || m.how !== 'word') && (!m.weak || (all.some((x) => x.how === m.how && x.n === 1) && m.n >= prev + (m.bare ? 1 : 0) && m.n <= prev + 2 && !(m.bare && all.some((x) => x.how === m.how && !x.weak && x.n === m.n))));
        if (ok) prev = m.n;
        return ok;
    });
    // "Article 1", "# 1. Chat", "一、聊天规则" or "I. General" above rules that count on their own: the parts of the text
    const nested = all.filter((m) => sure.includes(m) || /^#?(han|roman)/.test(m.how)), [a, b] = nested;
    if (a?.n === 1 && b?.n === 1 && a.how !== b.how) {
        const outer = nested.filter((m) => m.how === a.how), inner = nested.filter((m) => m.how !== a.how);
        if ((outer.length > 1 || T[a.i].k === 'head') && outer.every((m, k) => !k || m.n > outer[k - 1].n) && counts(inner)) return { rules: inner, parts: outer.map((m) => m.i) };
    }
    // a list of steps under rules without numbers ("1️⃣ Warning, 2️⃣ Mute, 3️⃣ Ban") must not take their place
    const stands = (list) => {
        const above = T.slice(0, list[0].i).filter((x) => x.k === 'line' && !x.held && !ABOUT.test(x.t));   // a title, a word of welcome
        return list.length > 5 || above.length < 2 || above.every((x) => /[.!?。！？…:：]\P{L}*$/u.test(x.t));
    };
    const main = [...new Set(sure.map((m) => m.how))].map((how) => sure.filter((m) => m.how === how)).sort((x, y) => y.length - x.length)[0] || [];
    const list = [sure, sure.filter((m) => !m.weak), main].find(counts);
    if (list) return /^#?[.)•·:-]/.test(list[0].how) || stands(list) ? { rules: list, parts: [] } : null;
    if (sure.length) return null;
    // the less sure ways: one of them, from 1, over the whole text
    const amounts = ([x, y]) => {   // "1 warning, 2 warnings", "1st time, 2nd time"
        const [u, v] = [x, y].map((m) => /^\p{L}+/u.exec(m.rest)?.[0].toLowerCase() || '');
        return x.how === '1e' || (u.length > 3 && v.startsWith(u.slice(0, 4)));
    };
    const best = [...new Set(all.map((m) => m.how))].map((how) => all.filter((m) => m.how === how)).sort((x, y) => y.length - x.length)[0];
    return best && best[0].n === 1 && counts(best) && !amounts(best) && best.length === all.length && stands(best) ? { rules: best, parts: [] } : null;
}

function numberedText(T) {
    const N = numbering(T);
    if (!N) return null;
    // a title is in bold, or in capitals when the others aren't
    const shouted = T.filter((x) => x.k === 'line' && capitals(x.t)).length * 2 > T.filter((x) => x.k === 'line').length, loud = (s) => bold(s) || (!shouted && capitals(s));
    const { rules, parts } = N, end = rules.length - 1, breaks = (x, i) => x.k === 'head' || x.k === 'hr' || parts.includes(i);
    // what stands between a rule and the next one: its own lines, then maybe the title of what follows
    const segs = rules.map((m, k) => { const from = m.i + 1, to = rules[k + 1]?.i ?? T.length; let stop = from; while (stop < to && !breaks(T[stop], stop)) stop++; return { from, to, stop, title: -1 }; });
    const size = (g) => T.slice(g.from, g.stop).filter((x) => x.k !== 'note').length - (g.title >= 0 ? 1 : 0);
    const mayBe = (i) => { const x = T[i], s = x && strip(x.t); return x?.k === 'line' && !x.held && s.length <= 60 && !/[.!?。！？…,，]$/.test(s); };
    const others = (k) => segs.every((g, j) => j === k || j === end || size(g) > 0);   // every other rule has lines of its own
    const inner = segs.flatMap((g) => T.slice(g.from, g.stop - (g.stop === g.to && g.to - g.from > 1 ? 1 : 0)).filter((x) => x.k === 'line'));   // the lines that can't be titles
    const ended = inner.length > 0 && inner.every((x) => x.held || closed(x.t)), calm = inner.every((x) => !loud(x.t));
    segs.forEach((g, k) => {
        const i = g.to - 1, x = T[i];
        if (k === end || g.stop < g.to || i < g.from || !mayBe(i)) return;
        const next = T[g.to], alone = i === g.from;
        if (alone && end > 1 && others(k) && !(loud(x.t) && x.gap)) return;   // the only line of a rule whose neighbours have one too: its text
        if ((rules[k + 1].n === 1 && rules[k].n > 0) || (x.gap && (!next.gap || loud(x.t)))) g.title = i;
        else if (!alone && !next.gap && (loud(x.t) ? calm : ended)) g.title = i;   // below the rule's text, and unlike it: "No floods. / Voice channels / 4. …"
    });
    // loud lines between rules that have no lines at all: "2. No spam / VOICE / 3. No screaming"
    const between1 = segs.map((g, k) => (k < end && g.title < 0 && g.stop === g.to && g.to - g.from === 1 && mayBe(g.from) && loud(T[g.from].t) ? k : -1)).filter((k) => k >= 0);
    if (between1.length && between1.length * 2 <= rules.length && (size(segs[end]) === 0 || T[segs[end].from].gap) && segs.every((g, k) => k === end || between1.includes(k) || size(g) === 0)) for (const k of between1) segs[k].title = segs[k].from;

    // "-# why" right under each rule: the one under the last rule is its own too, not the closing note
    const whys = rules.some((m, k) => k < end && T[m.i + 1]?.k === 'note');
    // the title of the last words, under the last rule: "SANCTIONS", and what a fault costs
    const bare = segs.every((g, k) => k === end || size(g) === 0), Z = segs[end];
    for (let i = Z.from; i < Z.stop && Z.title < 0; i++) if ((bare || T[i].gap) && mayBe(i) && loud(T[i].t) && T[i + 1]?.k === 'line' && !T[i + 1].gap) Z.title = i;
    const spaced = end > 0 && segs.every((g, k) => k === end || (size(g) > 0 && T[g.from].gap));   // each rule, a blank line, its text
    const P = pieces(), titles = new Set(segs.map((g) => g.title).filter((i) => i >= 0)), made = [];
    const top = rules[0].i - 1, first = mayBe(top) && (titles.size ? !T[top + 1].gap || loud(T[top].t) : loud(T[top].t) && !isTitle(T[top].t));
    const other = (x, i) => {
        if (x.k === 'hr') P.hr(); else if (breaks(x, i) || titles.has(i) || (first && i === top)) P.section(x.t);
        else return false;
        return true;
    };
    T.slice(0, rules[0].i).forEach((x, i) => { if (!other(x, i)) P.text(x); });
    rules.forEach((m, k) => {
        const g = segs[k], r = T[m.i].k === 'head' ? P.rule(m.n, '', plain(m.rest)) : P.rule(m.n, m.rest), had = r.lines.length;
        let own = true, broke = 0;
        for (let i = g.from; i < g.to; i++) {
            const x = T[i];
            if (other(x, i)) { own = false; continue; }
            if (x.gap && i > g.from) broke++;
            // right under the rule, or in a text that puts a blank line there; after the last one, only the first paragraph.
            // "Rule 1" alone on its line always takes what follows
            if (own && x.gap && !(k < end ? spaced || x.held : spaced && !broke) && (r.name || r.lines.length)) own = false;
            if (x.k === 'note' && k === end && !(whys && i === g.from && !x.gap)) P.note(x); else if (own && P.open) P.under(x); else P.text(x);
        }
        made.push({ r, had });
    });
    // "1) Respect" with its text below: that short first line is the name, when every rule is written so
    const told = made.filter(({ r, had }) => r.lines.length > had).length > 1 && made.every(({ r, had }, k) => k === end || r.lines.length > had);
    const names = told ? made.filter(({ r, had }) => !r.name && had && r.lines.length > 1 && canName(r.lines)) : [];
    if (names.length * 2 >= made.filter(({ r }) => !r.name).length) for (const { r } of names) r.name = plain(r.lines.shift());
    return P.out;
}
function canName([first, second]) {
    if (first.length > 60 || /[.!?。！？…,，]$/.test(first)) return false;
    if (/[:：]$/.test(first)) return !second.startsWith('•');                      // "Forbidden:" above a list goes with it
    return !(/^\p{Ll}/u.test(second) && first.split(/\s+/).length > 3);           // a sentence that goes on below
}

// ─── a text without numbers ───
// A bold title above each paragraph, or a short one above whole sentences
function titledText(T) {
    const L = T.filter((x) => x.k === 'line');
    if (T.some((x) => x.k === 'hr' || x.k === 'code') || L.some((x) => !x.held && whole(x) && !bold(x.t))) return null;
    const isBold = (x) => x?.k === 'line' && !x.held && bold(x.t) && x.t.length <= 80;
    let start = T.map((x, i) => (isBold(x) ? i : -1)).filter((i) => i >= 0);
    if (start.length < 2 || start.slice(0, -1).some((i, k) => start[k + 1] === i + 1)) {
        // no bold: groups of lines, each with a short title and sentences that end
        if (T.some((x) => x.k === 'head')) return null;
        const heads = T.map((x, i) => ((!i || x.gap) && T[i + 1] && !T[i + 1].gap ? i : -1)).filter((i) => i >= 0);
        const group = (i) => { const g = []; for (let j = i + 1; T[j] && !T[j].gap; j++) g.push(T[j]); return g; };
        if (heads.length < 2 || !heads.every((i) => T[i].k === 'line' && !T[i].held && T[i].t.length <= 80 && !closed(T[i].t) && group(i).every((x) => x.held || closed(x.t)))) return null;
        const alone = T.map((x, i) => (x.k === 'line' && !heads.includes(i) && (!i || x.gap) ? i : -1)).filter((i) => i >= 0);
        if (alone.some((i) => i > heads[0] && i < heads.at(-1))) return null;   // a line on its own in the middle: a rule, or not?
        start = heads;
    }
    const under = (k) => T.slice(start[k] + 1, start[k + 1] ?? T.length).filter((x) => x.k === 'line');
    const intro = T.slice(0, start[0]).filter((x) => x.k === 'line');
    if (intro.length > 1 && !intro.every((x) => closed(x.t))) return null;
    // bold names above short lines: the parts of a list, each line is a rule
    const list = isBold(T[start[0]]) && start.some((i, k) => under(k).length > 1) && !start.some((i, k) => under(k).some((x) => x.held || closed(x.t)));
    const P = pieces();
    let n = 0, own = false;
    T.forEach((x, i) => {
        if (x.k === 'head') { own = false; return P.section(x.t); }
        if (x.k === 'note') return P.note(x);
        if (start.includes(i)) { own = true; return list ? P.section(x.t) : P.rule(++n, '', plain(x.t)); }
        if (!own || i < start[0]) return P.text(x);
        if (list) return P.rule(++n, x.t);
        // after the last title, only its first paragraph is its text
        if (i > start.at(-1) + 1 && x.gap) own = false;
        return own ? P.under(x) : P.text(x);
    });
    return P.out;
}
// each line is a rule, except a title, a welcome above a list of "Name: sentence" lines and the last words under it
function plainText(T) {
    const L = T.filter((x) => x.k === 'line' && !(x.held && !x.bullet)), bullets = L.length > 0 && L.every((x) => x.bullet);
    const solo = (x) => { const i = T.indexOf(x); return (!i || x.gap) && (!T[i + 1] || T[i + 1].gap); };
    const list = L.every((x, k) => whole(x) || k === 0 || k === L.length - 1) && L.some((x, k) => k && whole(x) && whole(L[k - 1]) && !x.gap);
    const P = pieces(), last = T.findLastIndex((x) => x.k === 'line');
    let n = 0;
    T.forEach((x, i) => {
        if (x.k === 'head') return P.section(x.t);
        if (x.k === 'hr') return P.hr();
        if (x.k === 'note' && i > last) return P.note(x);
        if (x.k !== 'line' || (x.held && !(bullets && x.bullet))) return P.open ? P.under(x) : P.text(x);
        const top = n === 0 && L.length > 1 && isTitle(x.t) && !whole(x);
        if (top || (list && !whole(x) && solo(x)) || !/[\p{L}\p{N}]/u.test(x.t)) return P.text(x);   // a row of emojis isn't a rule either
        return P.rule(++n, x.t);
    });
    return P.out;
}

// ─── when in doubt ───
// Line by line, as the owner wrote it: a number in front of a line becomes its icon, everything else stays where it is
const typedNumbers = (T) => {
    const list = T.flatMap((x, i) => { const m = x.k === 'line' && !x.held ? mark(x.t) : null; return m?.strict && !m.weak && /^[.)•·:-]/.test(m.how) ? [{ ...m, i }] : []; });
    return list.length === 1 && list[0].n > 1 ? [] : list;   // "18: minimum age" alone numbers nothing
};
function asTyped(T) {
    const at = new Map(typedNumbers(T).map((m) => [m.i, m]));
    if (!at.size) return plainText(T);
    const P = pieces(), last = T.findLastIndex((x) => x.k === 'line');
    T.forEach((x, i) => {
        const m = at.get(i);
        if (m) P.rule(m.n, m.rest);
        else if (x.k === 'head') P.section(x.t);
        else if (x.k === 'hr') P.hr();
        else if (x.k === 'note' && i > last) P.note(x);
        else if (P.open && (!x.gap || x.held)) P.under(x); else P.text(x);
    });
    return P.out;
}

// "Be respectful — Treat everyone with courtesy": a dash can stand between a name and its sentence too. A dash is also just a dash,
// so it only counts when every rule of the text is written that way
const DASHED = /^([^.!?。！？—–]{2,60}?)\s+[—–-]\s+(?!\d)(\S.*)$/u;
function dashed(rules) {
    const parts = rules.map((r) => (r.name ? null : DASHED.exec(r.lines[0] || '')));
    if (rules.length < 2 || !parts.every((m) => m && even(m[1]))) return;
    rules.forEach((r, i) => { r.name = plain(parts[i][1]); r.lines[0] = parts[i][2]; });
}

function read(text) {
    const { T, back } = cut(text);
    const list = numberedText(T) || (typedNumbers(T).length ? null : titledText(T)) || asTyped(T);
    dashed(list.filter((p) => p.rule !== undefined));
    return list.map((p) => (p.hr || p.code ? p : Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' ? back(v) : Array.isArray(v) ? v.map(back) : v]))));
}
// The text as its owner laid it out, or null when they didn't: numbered headings, `code` around a title, underlined words, ``` blocks.
// → [{ t, gap: blank lines above, n: the number in front, only when it isn't part of a title } | { hr }]
function written(text) {
    const { T, back } = cut(text);
    const own = (x) => x.k === 'code' || (x.k === 'head' && !!mark(x.t)) || (/^(?:line|head)$/.test(x.k) && (CODED.test(x.t) || (x.t.startsWith('`') && !!mark(x.t)) || /(?<![\p{L}\p{N}_])__(?=[^\s_])/u.test(x.t)));
    if (!T.some(own)) return null;
    const list = numbering(T)?.rules || typedNumbers(T), at = new Map(list.filter((m) => T[m.i].k === 'line' && !T[m.i].t.startsWith('`')).map((m) => [m.i, m]));
    return T.map((x, i) => {
        if (x.k === 'hr') return { hr: true };
        const m = at.get(i), gap = Math.min(x.k === 'head' && i ? Math.max(x.gap, 1) : x.gap, 2);
        return m ? { t: back(m.rest), gap, n: m.n } : { t: x.k === 'code' ? x.t : back(x.raw.replace(BULLET, '• ')), gap };
    });
}
const count = (text) => read(text).filter((p) => p.rule !== undefined).length;
// Does this text number its rules? Without numbers, how many it holds depends on its blank lines and full stops: lines tell more
const hasNumbers = (text) => !!numbering(cut(text).T);

// The pieces as plain text again, numbered 1, 2, 3…: what the AI's answers are saved as, whatever shape the model gave them
const COLON = { fr: ' : ', bm: ' : ', zh: '：' };
function write(list, lang) {
    let n = 0;
    const colon = COLON[lang] || ': ';
    return list.filter((p) => !p.hr).map((p) => (p.section !== undefined ? `# ${p.section}` : p.note ? p.note : p.text !== undefined ? p.text
        : [`${++n}. ${p.name ? `${p.name}${colon}` : ''}${p.lines[0] || ''}`.trimEnd(), ...p.lines.slice(1).map((l) => l.replace(/^• /, '- '))].join('\n'))).join('\n').trim();
}

// ─── links ───
// "#general" and "@Moderator" become links when a channel or a role of this server has exactly that name (the longest wins:
// "#general-chat" before "#general"). A heading, an e-mail address and "@Moderators" stay as they are.
// Mention-shaped text that isn't one ("<@&id>", from an old AI draft) is removed: Discord would show it as typed.
const norm = (v) => String(v).replace(/\uFE0F/g, '').replace(/\s+/g, '').toLowerCase();
// Chinese, Japanese, Korean and Thai put no space between words: there, a name can touch the text around it
const OPEN = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}';
const INSIDE = new RegExp(`(?![${OPEN}])[\\p{L}\\p{N}_]`, 'u'), GOES_ON = new RegExp(`^(?![${OPEN}])[\\p{L}\\p{N}_]|^-[\\p{L}\\p{N}]`, 'u');
const LINKED = new Set([0, 2, 5, 13, 15, 16]);   // text, voice, announcements, stage, forum, media: not categories or threads
function namesOf(guild) {
    const names = new Map();
    // two channels of the same name ("general" and the voice channel "General"): the one people write in
    const talk = (c) => ([0, 5].includes(c.type ?? 0) ? 1 : 0);
    for (const c of [...(guild?.channels?.cache?.values?.() || [])].filter((x) => x?.name && LINKED.has(x.type ?? 0)).sort((a, b) => talk(a) - talk(b))) names.set(`#${norm(c.name)}`, `<#${c.id}>`);
    for (const r of guild?.roles?.cache?.values?.() || []) if (r?.name && r.name !== '@everyone') names.set(`@${norm(r.name)}`, `<@&${r.id}>`);
    return names;
}
// names: namesOf(guild), read once by whoever has many lines to link
function links(text, guild, names = namesOf(guild)) {
    const clean = String(text || '').replace(/<[@#][^<>\n]{0,48}>/g, (m) => (/^<(#|@[&!]?)\d{17,20}>$/.test(m) ? m : ''));
    if (!names.size) return clean;
    let out = '', i = 0;
    while (i < clean.length) {
        const c = clean[i];
        const url = c === 'h' && /^https?:\/\/[^\s<>]+/.exec(clean.slice(i, i + 2000))?.[0];   // https://site.gg/#rules is an address
        if (url) { out += url; i += url.length; continue; }
        if ((c !== '#' && c !== '@') || /[\s#@]/.test(clean[i + 1] || ' ') || (i > 0 && (INSIDE.test(clean[i - 1]) || clean[i - 1] === '<'))) { out += c; i++; continue; }
        const line = clean.slice(i + 1, i + 101).split('\n')[0];
        let hit = null;
        for (let len = line.length; len > 0 && !hit; len--) {
            if (/\s/.test(line[len - 1]) || GOES_ON.test(line.slice(len))) continue;
            const link = names.get(c + norm(line.slice(0, len)));
            if (link) hit = { link, len };
        }
        if (hit) { out += hit.link; i += 1 + hit.len; } else { out += c; i++; }
    }
    return out;
}

module.exports = { read, written, write, count, hasNumbers, links, namesOf };
