'use strict';
// ═══ TICKET TRANSCRIPT AS A WEB PAGE (Premium) ═══
// One self-contained .html file that looks like the Discord channel: avatars, names in their role colour, ARCHON's cards,
// pictures, the server's emojis. Opens in any browser, on a phone or a computer, with no internet needed for the text.
// Pictures sent in the ticket are put inside the file, because Discord's links to them stop working after about a day.

const MAX_IMG = 1.5 * 1024 * 1024;   // one picture at most (bigger ones stay a link)
const MAX_ALL = 4 * 1024 * 1024;     // all pictures together, so the file stays well under Discord's upload limit

const WORDS = {
    en: {
        title: 'Ticket', openedBy: 'Opened by', claimedBy: 'Handled by', closedBy: 'Closed by', autoClosed: 'Closed automatically (no reply)',
        stillOpen: 'Saved while still open', notClaimed: 'Not claimed', messages: 'messages', ai: 'ARCHON AI replies', aiOne: 'ARCHON AI reply', openFor: 'open for',
        made: 'Transcript made by ARCHON', times: 'Times in UTC', image: 'picture', file: 'file',
    },
    fr: {
        title: 'Ticket', openedBy: 'Ouvert par', claimedBy: 'Pris en charge par', closedBy: 'Fermé par', autoClosed: 'Fermé automatiquement (sans réponse)',
        stillOpen: 'Enregistré pendant le ticket', notClaimed: 'Non pris en charge', messages: 'messages', ai: 'réponses ARCHON AI', aiOne: 'réponse ARCHON AI', openFor: 'ouvert pendant',
        made: 'Transcript créé par ARCHON', times: 'Heures en UTC', image: 'image', file: 'fichier',
    },
};

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const day = (ms, lang) => { try { return new Date(ms).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }); } catch { return new Date(ms).toISOString().slice(0, 10); } };
const full = (ms, lang) => `${day(ms, lang)} · ${hhmm(ms)}`;

function nameOf(guild, client, id) {
    const m = guild?.members?.cache?.get(id);
    return m?.displayName || m?.user?.username || client?.users?.cache?.get(id)?.username || 'unknown';
}

// Discord's text → HTML. Mentions, emojis and times become tokens first, so escaping never breaks them.
function render(raw, ctx) {
    const keep = [];
    const tok = (html) => `\u0000${keep.push(html) - 1}\u0000`;
    let s = String(raw ?? '');
    s = s.replace(/<(a?):(\w+):(\d+)>/g, (_, a, n, id) => tok(`<img class="emo" alt=":${esc(n)}:" title=":${esc(n)}:" src="https://cdn.discordapp.com/emojis/${id}.${a ? 'gif' : 'webp'}?size=48" onerror="this.remove()">`))
        .replace(/<@!?(\d+)>/g, (_, id) => tok(`<span class="men">@${esc(nameOf(ctx.guild, ctx.client, id))}</span>`))
        .replace(/<@&(\d+)>/g, (_, id) => tok(`<span class="men">@${esc(ctx.guild?.roles?.cache?.get(id)?.name || 'role')}</span>`))
        .replace(/<#(\d+)>/g, (_, id) => tok(`<span class="men">#${esc(ctx.guild?.channels?.cache?.get(id)?.name || 'channel')}</span>`))
        .replace(/<\/([\w -]+):\d+>/g, (_, n) => tok(`<span class="men">/${esc(n)}</span>`))
        .replace(/<t:(\d+)(?::\w)?>/g, (_, sec) => tok(`<span class="ts">${esc(full(Number(sec) * 1000, ctx.lang))}</span>`));
    // code blocks stay as they are
    s = s.replace(/```(?:\w*\n)?([\s\S]*?)```/g, (_, code) => tok(`<pre>${esc(code.replace(/\n$/, ''))}</pre>`));
    s = esc(s);
    const inline = (x) => x
        .replace(/`([^`\n]+)`/g, (_, c) => `<code>${c}</code>`)
        .replace(/\[([^\]\n]+)\]\((?:&lt;)?(https?:\/\/[^\s)]+?)(?:&gt;)?\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
        .replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/__([^_\n]+)__/g, '<u>$1</u>')
        .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
        .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
        .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
        .replace(/\|\|([^|\n]+)\|\|/g, '<span class="spoil">$1</span>');
    const out = s.split('\n').map((line) => {
        let m;
        if ((m = line.match(/^-# (.*)$/))) return `<div class="sub">${inline(m[1])}</div>`;
        if ((m = line.match(/^(#{1,3}) (.*)$/))) return `<div class="h${m[1].length}">${inline(m[2])}</div>`;
        if ((m = line.match(/^&gt; ?(.*)$/))) return `<div class="quote">${inline(m[1])}</div>`;
        if ((m = line.match(/^\s*[-*] (.*)$/))) return `<div class="li">• ${inline(m[1])}</div>`;
        return line.trim() ? `<div>${inline(line)}</div>` : '<div class="gap"></div>';
    }).join('');
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
}

// Pictures go inside the file (Discord's attachment links expire)
async function embedImage(url, budget) {
    try {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return null;
        const type = r.headers.get('content-type') || 'image/png';
        if (!type.startsWith('image/')) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > MAX_IMG || budget.used + buf.length > MAX_ALL) return null;
        budget.used += buf.length;
        return `data:${type};base64,${buf.toString('base64')}`;
    } catch { return null; }
}

// An ARCHON card (Components V2): its text blocks, pictures and colour
function cardOf(raw, ctx, out) {
    const walk = (c) => {
        if (!c) return;
        if (c.type === 17) { const inner = { color: c.accent_color, parts: [] }; out.push(inner); (c.components || []).forEach((x) => part(x, inner.parts)); return; }
        part(c, (out[0] ||= { color: null, parts: [] }).parts);
    };
    const part = (c, parts) => {
        if (!c) return;
        if (c.type === 10 && c.content) parts.push({ text: c.content });
        else if (c.type === 14) parts.push({ rule: true });
        else if (c.type === 9) { (c.components || []).forEach((x) => part(x, parts)); if (c.accessory?.type === 11 && c.accessory.media?.url) parts.push({ thumb: c.accessory.media.url }); }
        else if (c.type === 12) (c.items || []).forEach((it) => it.media?.url && parts.push({ img: it.media.url }));
        else if (c.type === 1) { const labels = (c.components || []).map((b) => b.label).filter(Boolean); if (labels.length) parts.push({ buttons: labels }); }
        else (c.components || []).forEach((x) => part(x, parts));
    };
    (raw || []).forEach(walk);
}

async function build({ ch, tk, msgs, kind = 'closed', closer = null, lang = 'en', openFor = '' }) {
    const L = WORDS[String(lang).startsWith('fr') ? 'fr' : 'en'];
    const lg = String(lang).startsWith('fr') ? 'fr' : 'en';
    const guild = ch?.guild, client = ch?.client;
    const ctx = { guild, client, lang: lg };
    const budget = { used: 0 };
    const cat = String(tk.category || '').replace(/<a?:\w+:\d+>\s?/g, '').trim();
    let aiCount = 0;

    const rows = [];
    let lastAuthor = null, lastTime = 0, lastDay = null;
    for (const m of msgs) {
        const d = day(m.createdTimestamp, lg);
        if (d !== lastDay) { rows.push(`<div class="day"><span>${esc(d)}</span></div>`); lastDay = d; lastAuthor = null; }
        const member = guild?.members?.cache?.get(m.author.id);
        const name = member?.displayName || m.author.globalName || m.author.username;
        const color = member?.displayHexColor && member.displayHexColor !== '#000000' ? member.displayHexColor : '#f2f3f5';
        const grouped = lastAuthor === m.author.id && m.createdTimestamp - lastTime < 7 * 60000;
        lastAuthor = m.author.id; lastTime = m.createdTimestamp;

        let body = '';
        if (m.content) body += `<div class="txt">${render(m.content, ctx)}</div>`;
        // ARCHON's cards
        const raw = (m.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c.data || c));
        const cards = []; cardOf(raw, ctx, cards);
        for (const c of cards) {
            if (!c.parts.length) continue;
            const isAi = c.parts.some((p) => p.text && /ARCHON AI ·/.test(p.text));
            if (isAi) aiCount++;
            const col = c.color != null ? `#${Number(c.color).toString(16).padStart(6, '0')}` : '#4e5058';
            let inner = '';
            for (const p of c.parts) {
                if (p.text) inner += `<div class="txt">${render(p.text, ctx)}</div>`;
                else if (p.rule) inner += '<hr>';
                else if (p.img) inner += `<img class="pic" alt="" src="${esc(p.img)}">`;
                else if (p.thumb) inner += `<img class="thumb" alt="" src="${esc(p.thumb)}">`;
                else if (p.buttons) inner += `<div class="btns">${p.buttons.map((b) => `<span class="btn">${esc(b)}</span>`).join('')}</div>`;
            }
            body += `<div class="card${isAi ? ' ai' : ''}" style="border-left-color:${col}">${inner}</div>`;
        }
        // classic embeds
        for (const e of m.embeds || []) {
            const col = e.hexColor || '#4e5058';
            const t = [e.title ? `<div class="h3">${render(e.title, ctx)}</div>` : '', e.description ? `<div class="txt">${render(e.description, ctx)}</div>` : '',
                ...(e.fields || []).map((f) => `<div class="field"><b>${render(f.name, ctx)}</b><div>${render(f.value, ctx)}</div></div>`)].join('');
            if (t) body += `<div class="card" style="border-left-color:${col}">${t}</div>`;
        }
        // attachments: pictures inside the file, other files as a name
        for (const a of m.attachments?.values?.() || []) {
            const isImg = /^image\//.test(a.contentType || '') || /\.(png|jpe?g|gif|webp)$/i.test(a.name || '');
            const data = isImg ? await embedImage(a.url, budget) : null;
            body += data
                ? `<img class="pic" alt="${esc(a.name)}" src="${data}">`
                : `<div class="att">📎 ${esc(a.name)} <span>${isImg ? L.image : L.file} · ${Math.max(1, Math.round((a.size || 0) / 1024))} KB</span></div>`;
        }
        if (!body) body = '<div class="txt sub">…</div>';

        const avatar = m.author.displayAvatarURL?.({ extension: 'png', size: 64 }) || '';
        const badge = m.author.bot ? '<span class="app">APP</span>' : '';
        rows.push(grouped
            ? `<div class="msg cont"><div class="side"><span class="hover">${hhmm(m.createdTimestamp)}</span></div><div class="main">${body}</div></div>`
            : `<div class="msg"><div class="side"><div class="av" style="background:${esc(color === '#f2f3f5' ? '#5865f2' : color)}">${esc((name || '?').slice(0, 1).toUpperCase())}<img src="${esc(avatar)}" alt="" onerror="this.remove()"></div></div>`
              + `<div class="main"><div class="who"><span class="name" style="color:${esc(color)}">${esc(name)}</span>${badge}<span class="time" title="${esc(full(m.createdTimestamp, lg))}">${hhmm(m.createdTimestamp)}</span></div>${body}</div></div>`);
    }

    const outcome = kind === 'auto' ? L.autoClosed : kind === 'saved' ? L.stillOpen : closer ? `${L.closedBy} @${esc(nameOf(guild, client, closer))}` : '';
    const pills = [
        `${msgs.length >= 100 ? '100+' : msgs.length} ${L.messages}`,
        aiCount ? `<span class="gold">${aiCount} ${aiCount === 1 ? L.aiOne : L.ai}</span>` : '',
        tk.claimedBy ? `${L.claimedBy} @${esc(nameOf(guild, client, tk.claimedBy))}` : L.notClaimed,
    ].filter(Boolean).map((p) => `<span class="pill">${p}</span>`).join('');
    const icon = guild?.iconURL?.({ extension: 'png', size: 64 }) || '';

    return `<!DOCTYPE html>
<html lang="${lg}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(L.title)} #${esc(tk.number || '?')} · ${esc(guild?.name || '')}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#313338;color:#dbdee1;font:15px/1.4 "gg sans","Noto Sans","Helvetica Neue",Helvetica,Arial,sans-serif}
.wrap{max-width:920px;margin:0 auto;padding:16px 12px 40px}
.head{background:#2b2d31;border-radius:10px;padding:16px;display:flex;gap:14px;align-items:flex-start;margin-bottom:8px}
.gi{width:48px;height:48px;border-radius:14px;background:#5865f2;flex-shrink:0;overflow:hidden}.gi img{width:100%;height:100%}
.head h1{margin:0;font-size:20px;color:#f2f3f5;font-weight:600}.head .meta{color:#b5bac1;font-size:13px;margin-top:4px}
.pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.pill{background:#1e1f22;border-radius:6px;padding:3px 9px;font-size:12px;color:#b5bac1}.gold{color:#E6A817}
.day{display:flex;align-items:center;margin:18px 0 6px;color:#949ba4;font-size:12px;font-weight:600}.day:before,.day:after{content:"";flex:1;height:1px;background:#3f4147}.day span{padding:0 8px}
.msg{display:flex;gap:14px;padding:3px 6px;border-radius:4px;margin-top:14px}.msg.cont{margin-top:0}.msg:hover{background:#2e3035}
.side{width:40px;flex-shrink:0}.av{width:40px;height:40px;border-radius:50%;position:relative;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:600;overflow:hidden}
.av img{position:absolute;inset:0;width:100%;height:100%}.hover{visibility:hidden;font-size:11px;color:#949ba4}.msg.cont:hover .hover{visibility:visible}
.main{min-width:0;flex:1}.who{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}.name{font-weight:600}.time{font-size:12px;color:#949ba4}
.app{background:#5865f2;color:#fff;font-size:10px;font-weight:600;padding:1px 5px;border-radius:4px;position:relative;top:-1px}
.txt{word-wrap:break-word;overflow-wrap:anywhere}.sub{font-size:12px;color:#949ba4}.gap{height:6px}
.h1{font-size:22px;font-weight:700;color:#f2f3f5;margin:4px 0}.h2{font-size:19px;font-weight:700;color:#f2f3f5;margin:4px 0}.h3{font-size:16px;font-weight:700;color:#f2f3f5;margin:2px 0}
.quote{border-left:4px solid #4e5058;padding-left:10px}.li{padding-left:6px}
code{background:#1e1f22;border-radius:4px;padding:1px 4px;font-size:13px}pre{background:#1e1f22;border:1px solid #1a1b1e;border-radius:6px;padding:8px;white-space:pre-wrap;font-size:13px;margin:4px 0}
a{color:#00a8fc;text-decoration:none}a:hover{text-decoration:underline}.men{background:rgba(88,101,242,.3);color:#c9cdfb;border-radius:3px;padding:0 2px;font-weight:500}
.ts{background:#1e1f22;border-radius:3px;padding:0 3px}.spoil{background:#1e1f22;color:transparent;border-radius:3px}.spoil:hover{color:inherit}
.emo{width:22px;height:22px;vertical-align:-5px;object-fit:contain}
.card{background:#2b2d31;border-left:4px solid #4e5058;border-radius:4px;padding:10px 12px;margin-top:4px;max-width:560px;position:relative}
.card hr{border:0;border-top:1px solid #3f4147;margin:8px 0}.card .thumb{position:absolute;top:10px;right:12px;width:56px;height:56px;border-radius:6px;object-fit:cover}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.btn{background:#4e5058;color:#fff;border-radius:4px;padding:4px 12px;font-size:13px}
.field{margin-top:6px}.pic{display:block;max-width:min(100%,420px);max-height:360px;border-radius:8px;margin-top:6px}
.att{background:#2b2d31;border:1px solid #1e1f22;border-radius:8px;padding:10px 12px;margin-top:6px;max-width:420px}.att span{display:block;font-size:12px;color:#949ba4}
.foot{text-align:center;color:#949ba4;font-size:12px;margin-top:30px}
@media(max-width:520px){body{font-size:14px}.msg{gap:10px}.side,.av{width:34px}.av{height:34px}.head h1{font-size:18px}}
</style></head><body><div class="wrap">
<div class="head"><div class="gi">${icon ? `<img src="${esc(icon)}" alt="" onerror="this.remove()">` : ''}</div><div>
<h1>${esc(L.title)} #${esc(tk.number || '?')}${cat ? ` · ${esc(cat)}` : ''}</h1>
<div class="meta">${esc(guild?.name || '')} · ${L.openedBy} @${esc(nameOf(guild, client, tk.creatorId))} · ${esc(full(Number(tk.createdAt) || Date.now(), lg))}${openFor ? ` · ${L.openFor} ${esc(openFor)}` : ''}</div>
${outcome ? `<div class="meta">${outcome}</div>` : ''}
<div class="pills">${pills}</div></div></div>
${rows.join('\n')}
<div class="foot">${L.made} · ${L.times}</div>
</div></body></html>`;
}

module.exports = { build, render };
