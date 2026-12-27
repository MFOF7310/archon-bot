'use strict';
// LIVE AND VIDEO ALERTS: the card shared by TikTok (plugins/tiktok.js) and YouTube (plugins/livestream.js).
//   post(channel, opts)                       → sends an alert and, for a live, remembers its message
//   seen(db, platform, account, viewers)      → the live is still on: keeps the time and the highest number of viewers
//   finish(client, db, platform, account)     → the live is over: the message says so, with how long it lasted
//   resume(client, db, platform, gid, account)→ the same live is back after a drop: the message is live again
//   split(text)                               → a caption without its hashtags, and the hashtags apart
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { t } = require('./i18n');
const { iconObj } = require('./ui/icons');
const { nameOf, fit, drawable, FONT, BLACK } = require('./welcome-banner');

const COLORS = {   // [colour, text on it]
    tiktok: { video: ['#25F4EE', '#062B2A'], live: ['#FF2D5E', '#FFFFFF'] },
    youtube: { video: ['#FF3D3D', '#FFFFFF'], live: ['#FF3D3D', '#FFFFFF'] },
};
const GREY = ['#8A8A90', '#141416'];
const TEST_END = 15000;

// ── Text ──
function clean(text, max = 200) {
    const s = String(text || '').replace(/@/g, '@\u200b').replace(/[*_~`|>\\]/g, '').replace(/\s+/g, ' ').replace(/^[#\s-]+(?=\s)/, '').trim();
    return s.length > max ? s.slice(0, max).replace(/\s+\S*$/, '') + '…' : s;
}
function split(text) {
    const tags = (String(text || '').match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 8).map((x) => x.replace(/_/g, '\\_'));
    return { title: String(text || '').replace(/#[\p{L}\p{N}_]+/gu, ' '), about: tags.join(' ') };
}
function span(seconds, lang) {
    const m = Math.max(1, Math.round(seconds / 60));
    return m < 60 ? t('live-alert.minutes', lang, { m }) : t('live-alert.hours', lang, { h: Math.floor(m / 60), m: String(m % 60).padStart(2, '0') });
}
const length = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)) + ':' + String(Math.round(s) % 60).padStart(2, '0');

// ── Pictures, downloaded once and kept small: the links expire, and the end of a live needs them again ──
async function small(url, w, h) {
    if (!/^https:\/\//.test(String(url || ''))) return null;
    try {
        const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (!r.ok || Number(r.headers.get('content-length')) > 10e6) return null;
        const img = await loadImage(Buffer.from(await r.arrayBuffer()));
        const c = createCanvas(w, h), k = Math.max(w / img.width, h / img.height);   // fills the frame, cut at the edges
        c.getContext('2d').drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
        return await c.encode('jpeg', 85);
    } catch { return null; }
}
async function pictures(info) {
    const [cover, avatar] = await Promise.all([small(info.cover, info.wide ? 1200 : 680, info.wide ? 675 : 520), small(info.avatar, 144, 144)]);
    return { cover, avatar };
}

// ── The banner. Usual shape: words on the left, picture on the right behind a slanted cut.
//    `wide` (YouTube thumbnails, which often carry text): the words on top, the whole picture below ──
async function banner({ colors: [color, on], label, name, badge, pics, wide, play, dim }) {
    const cover = pics.cover ? await loadImage(pics.cover) : null;
    const avatar = pics.avatar ? await loadImage(pics.avatar) : null;
    const strip = wide ? 240 : 520, H = wide && cover ? strip + 675 : strip;
    const c = createCanvas(1200, H), ctx = c.getContext('2d');
    ctx.fillStyle = BLACK;
    ctx.fillRect(0, 0, 1200, H);

    if (cover) {
        ctx.save();
        if (!wide) { ctx.beginPath(); ctx.moveTo(704, 0); ctx.lineTo(1200, 0); ctx.lineTo(1200, 520); ctx.lineTo(540, 520); ctx.clip(); }
        ctx.globalAlpha = dim ? 0.35 : 1;
        if (wide) ctx.drawImage(cover, 0, strip); else ctx.drawImage(cover, 520, 0);
        ctx.restore();
        if (play) {
            const [x, y] = wide ? [600, strip + 337] : [904, 260];
            ctx.fillStyle = 'rgba(12,12,14,0.8)';
            ctx.beginPath(); ctx.arc(x, y, 64, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.beginPath(); ctx.moveTo(x - 18, y - 34); ctx.lineTo(x - 18, y + 34); ctx.lineTo(x + 36, y); ctx.fill();
        }
    }
    const stroke = (x1, y1, x2, y2, paint, width) => { ctx.strokeStyle = paint; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
    if (wide) stroke(0, strip - 3, 1200, strip - 3, color, 6);
    else { stroke(704, 0, 540, 520, color, 7); stroke(682, 0, 518, 520, '#3F3F44', 3); }

    // the picture of the account, or its first letter
    const [x, y, r] = wide ? [130, 117, 72] : [134, 128, 68];
    const circle = (radius) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); };
    ctx.fillStyle = color; circle(r + 7); ctx.fill();
    ctx.fillStyle = '#2B2D31'; circle(r); ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (avatar) { ctx.save(); circle(r); ctx.clip(); ctx.drawImage(avatar, x - r, y - r, r * 2, r * 2); ctx.restore(); }
    else { ctx.fillStyle = '#FFFFFF'; ctx.font = `bold 64px ${FONT}`; ctx.fillText([...name][0].toUpperCase(), x, y); }

    // the badge comes first: in the wide shape it takes room from the name
    ctx.font = `bold 36px ${FONT}`;
    const width = badge ? ctx.measureText(badge).width + 52 : 0;
    const [bx, by] = wide ? [1200 - 50 - width, 84] : [64, 396];
    if (badge) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.roundRect(bx, by, width, 66, 33); ctx.fill();
        ctx.fillStyle = on;
        ctx.fillText(badge, bx + width / 2, by + 34);
    }
    const [left, l1, l2, room] = wide ? [240, 92, 172, 1200 - 240 - width - 90] : [62, 272, 356, 500];
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = dim ? '#B0B0B6' : color;
    ctx.font = `bold 38px ${FONT}`;
    ctx.fillText(label, left, l1);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(fit(ctx, name, room, 84), left, l2);
    return c.encode('png');
}

// ── The card. kind: 'video', 'live' or 'ended' ──
async function card({ platform, kind, lang, info, pics, peak = 0, seconds = 0, canAttach = true, ping = null, test = null }) {
    const colors = kind === 'ended' ? GREY : COLORS[platform][kind];
    const label = (l) => (test && kind === 'live' ? t('live-alert.test', l) : kind === 'video' ? t(info.short ? 'live-alert.short' : 'live-alert.video', l) : t(kind === 'ended' ? 'live-alert.ended' : `live-alert.live_${platform}`, l));
    const dl = drawable(lang);   // the banner's own language: English when no font can write the server's one
    const badge = kind === 'live' ? 'LIVE' : kind === 'ended' ? span(seconds, dl) : info.duration ? length(info.duration) : null;

    let png = null;
    if (canAttach) {
        try { png = await banner({ colors, label: label(dl), name: nameOf({ globalName: info.name, username: info.username }), badge, pics, wide: info.wide, play: kind === 'video', dim: kind === 'ended' }); }
        catch (e) { console.error(`[ALERT] ${platform} banner:`, e.message); }
    }
    const c = new ContainerBuilder(), say = (text) => c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    if (ping) say(ping);
    const picture = png ? 'attachment://alert.png' : info.cover;
    if (picture) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(picture)));
    if (!png) say(`## ${label(lang)} · ${clean(info.name, 60)}${kind === 'ended' ? ` · ${span(seconds, lang)}` : ''}`);   // no banner: the words go in the card

    const facts = [];
    if (kind === 'live' && !test) {
        if (info.started) facts.push(t('live-alert.started', lang, { when: `<t:${info.started}:R>` }));
        if (info.viewers) facts.push(t('live-alert.viewers', lang, { n: Number(info.viewers).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US') }));
    }
    if (kind === 'ended' && peak) facts.push(t('live-alert.peak', lang, { n: Number(peak).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US') }));
    const title = clean(info.title, 280);
    const lines = [title && (platform === 'youtube' ? `**${title}**` : title), info.about && kind !== 'ended' && `-# ${info.about}`, facts.length && `-# ${facts.join(' · ')}`,
        test && kind === 'live' && `-# ${test} ${t('live-alert.test_end', lang)}`].filter(Boolean);
    if (lines.length) say(lines.join('\n'));

    const link = (key, url, icon, fallback) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(`live-alert.${key}`, lang)).setURL(url).setEmoji(iconObj(icon, null, fallback));
    const row = new ActionRowBuilder();
    if (kind === 'video') row.addComponents(link('watch', info.url, 'ic_video', '🎬'));
    if (kind === 'live') row.addComponents(link('join', info.url, 'ic_live', '🔴'));
    if (kind === 'ended' && info.replay) row.addComponents(link('replay', info.replay, 'ic_video', '🎬'));
    row.addComponents(link(platform === 'youtube' ? 'channel' : 'profile', info.profile, 'ic_profile', '👤'));
    c.addActionRowComponents(row);
    return { components: [c], files: png ? [new AttachmentBuilder(png, { name: 'alert.png' })] : [], flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: ping ? ['everyone'] : [] } };
}

// ── Memory: one row per server and account, for its latest live. It survives a restart ──
const ready = new WeakSet();
function table(db) {
    if (ready.has(db)) return;
    db.exec(`CREATE TABLE IF NOT EXISTS live_alerts (
        platform TEXT NOT NULL, guild_id TEXT NOT NULL, account TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT NOT NULL,
        lang TEXT, info TEXT NOT NULL, ping TEXT, cover BLOB, avatar BLOB, started INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        peak INTEGER DEFAULT 0, ended INTEGER DEFAULT 0, PRIMARY KEY (platform, guild_id, account))`);
    ready.add(db);
}
const now = () => Math.floor(Date.now() / 1000);
const key = (platform, account) => (platform === 'tiktok' ? String(account).toLowerCase() : String(account));   // YouTube ids are case-sensitive

async function post(channel, { db, platform, kind, account, lang, info, ping = null, test = null }) {
    const canAttach = !!channel.permissionsFor(channel.guild.members.me)?.has(PermissionFlagsBits.AttachFiles);
    const pics = (info.pics ??= await pictures(info));   // the same pictures for every server that follows this account
    const view = { platform, lang, info, pics, canAttach };
    const msg = await require('./safeSend').safeSend(platform, channel, await card({ ...view, kind, ping, test }), { throwOnError: true });
    if (kind === 'live' && !test && msg?.id) {
        try {
            table(db);
            const { pics: _, ...plain } = info;
            const started = info.started && info.started <= now() ? info.started : now();
            db.prepare(`INSERT OR REPLACE INTO live_alerts (platform, guild_id, account, channel_id, message_id, lang, info, ping, cover, avatar, started, last_seen, peak, ended)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(platform, channel.guild.id, key(platform, account), channel.id, msg.id, lang, JSON.stringify(plain), ping, pics.cover, pics.avatar, started, now(), info.viewers || 0);
        } catch (e) { console.error(`[ALERT] ${platform} remember:`, e.message); }
    }
    // a test shows the end too, so nobody has to wait for a real live to see it
    if (test && kind === 'live' && msg?.id) {
        setTimeout(async () => {
            try { await edit(channel, msg.id, await card({ ...view, kind: 'ended', seconds: TEST_END / 1000 })); } catch (e) { console.error(`[ALERT] ${platform} test end:`, e.message); }
        }, TEST_END).unref?.();
    }
    return msg;
}

// attachments: [] takes the old banner away, the new one comes with the files. An edit notifies nobody
const edit = (channel, id, payload) => channel.messages.edit(id, { components: payload.components, files: payload.files, attachments: [], allowedMentions: { parse: [] } });

async function redraw(client, db, row, kind) {
    const channel = client.channels.cache.get(row.channel_id);
    if (!channel) return;
    const buf = (b) => (b ? Buffer.from(b) : null);
    const canAttach = !!channel.permissionsFor(channel.guild.members.me)?.has(PermissionFlagsBits.AttachFiles);
    try {
        await edit(channel, row.message_id, await card({ platform: row.platform, kind, lang: row.lang, info: JSON.parse(row.info), pics: { cover: buf(row.cover), avatar: buf(row.avatar) },
            canAttach, ping: kind === 'live' ? row.ping : null, peak: row.peak, seconds: row.last_seen - row.started }));
        console.log(`[ALERT] ${row.platform} ${row.account} -> ${row.guild_id}: ${kind === 'ended' ? 'marked as over' : 'live again'}`);
    } catch (e) { console.log(`[ALERT] ${row.platform} ${row.account} -> ${row.guild_id}: not updated (${e.message})`); }   // deleted by a moderator, for example
}

function seen(db, platform, account, viewers) {
    try { table(db); db.prepare('UPDATE live_alerts SET last_seen = ?, peak = MAX(peak, ?) WHERE platform = ? AND account = ? AND ended = 0').run(now(), Number(viewers) || 0, platform, key(platform, account)); }
    catch (e) { console.error(`[ALERT] ${platform} seen:`, e.message); }
}
async function finish(client, db, platform, account) {
    try {
        table(db);
        for (const row of db.prepare('SELECT * FROM live_alerts WHERE platform = ? AND account = ? AND ended = 0').all(platform, key(platform, account))) {
            db.prepare('UPDATE live_alerts SET ended = 1 WHERE platform = ? AND guild_id = ? AND account = ?').run(platform, row.guild_id, row.account);
            await redraw(client, db, row, 'ended');
        }
    } catch (e) { console.error(`[ALERT] ${platform} finish:`, e.message); }
}
async function resume(client, db, platform, gid, account) {
    try {
        table(db);
        const row = db.prepare('SELECT * FROM live_alerts WHERE platform = ? AND guild_id = ? AND account = ? AND ended = 1').get(platform, String(gid), key(platform, account));
        if (!row) return;
        db.prepare('UPDATE live_alerts SET ended = 0, last_seen = ? WHERE platform = ? AND guild_id = ? AND account = ?').run(now(), platform, row.guild_id, row.account);
        await redraw(client, db, row, 'live');
    } catch (e) { console.error(`[ALERT] ${platform} resume:`, e.message); }
}

module.exports = { post, seen, finish, resume, split, clean };
