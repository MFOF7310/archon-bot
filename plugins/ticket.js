const {
    EmbedBuilder, SlashCommandBuilder, ButtonBuilder, ActionRowBuilder,
    ButtonStyle, PermissionFlagsBits, ChannelType, StringSelectMenuBuilder,
    ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, TextDisplayBuilder,
    ChannelSelectMenuBuilder, RoleSelectMenuBuilder, LabelBuilder, AttachmentBuilder
} = require('discord.js');
const { toV2, fit, isV2 } = require('../lib/v2convert');   // classic embeds -> Components V2 cards
const { card: v2card } = require('../lib/games/v2');
const { icon } = require('../lib/ui/icons');
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const { safeSend } = require('../lib/safeSend');
const EMOJIS = (() => { try { return require('../config/emojis'); } catch { return {}; } })();
const { resolveEmoji } = require('../lib/emoji-resolver');
const mentions = require('../lib/mentions');
const { t } = require('../lib/i18n');
const { pickLang } = require('../lib/pick-lang');

function getErrorEmoji(guild) {
    if (!guild) return em('ic_off', '❌');
    const found = guild.emojis.cache.find(e => e.name === 'error');
    return found ? found.toString() : em('ic_off', '❌');
}

function effectiveSettings(ss, gid) {
    const isOwner = gid === process.env.GUILD_ID;
    const e = (s, k, ek) => { const v = s?.[k]; return v != null ? v : (isOwner ? (process.env[ek] || null) : null); };
    const en = (s, k, ek, fb) => { const v = s?.[k]; return v != null ? v : (isOwner ? (process.env[ek] ? parseInt(process.env[ek]) : fb) : fb); };
    return { ...ss, ticketCategory: e(ss, 'ticketCategory', 'TICKET_CATEGORY_ID'), ticketStaffRole: e(ss, 'ticketStaffRole', 'TICKET_STAFF_ROLE_ID'), ticketTranscriptChannel: e(ss, 'ticketTranscriptChannel', 'TICKET_TRANSCRIPT_CHANNEL_ID'), ticketLogChannel: e(ss, 'ticketLogChannel', 'TICKET_LOG_CHANNEL_ID'), ticketAutoCloseHours: en(ss, 'ticketAutoCloseHours', 'TICKET_AUTO_CLOSE_HOURS', 0), ticketLimitPerUser: en(ss, 'ticketLimitPerUser', 'TICKET_LIMIT_PER_USER', 1) };
}

function setupTicketDB(db) {
    try {
        db.prepare(`CREATE TABLE IF NOT EXISTS tickets (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, creator_id TEXT NOT NULL, creator_tag TEXT, created_at INTEGER, claimed_by TEXT, category TEXT, category_value TEXT, ticket_number INTEGER, participants TEXT, status TEXT DEFAULT 'open', priority TEXT DEFAULT 'normal', closed_at INTEGER, closed_by TEXT, transcript TEXT, issue_desc TEXT)`).run();
        const ticketCols = db.prepare("PRAGMA table_info(tickets)").all().map(c => c.name);
        const newCols = { claimed_at: "INTEGER", status: "TEXT DEFAULT 'open'", priority: "TEXT DEFAULT 'normal'", closed_at: "INTEGER", closed_by: "TEXT", transcript: "TEXT", issue_desc: "TEXT" };
        for (const [col, type] of Object.entries(newCols)) {
            if (!ticketCols.includes(col)) {
                try { db.prepare('ALTER TABLE tickets ADD COLUMN ' + col + ' ' + type).run(); } catch(e) {}
            }
        }
        ['status','priority','closed_at','closed_by','transcript','issue_desc'].forEach(col => { try { db.prepare(`ALTER TABLE tickets ADD COLUMN ${col} TEXT`).run(); } catch(e) {} });
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_tg ON tickets(guild_id)`).run();
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_tc ON tickets(creator_id)`).run();
        try { db.prepare('ALTER TABLE server_settings ADD COLUMN ticket_name_format TEXT').run(); } catch { /* already there */ }
        db.prepare(`CREATE TABLE IF NOT EXISTS ticket_ratings (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, ticket_id TEXT, staff_id TEXT, rater_id TEXT NOT NULL, stars INTEGER NOT NULL, comment TEXT, created_at INTEGER DEFAULT (strftime('%s', 'now')))`).run();
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_tr_guild ON ticket_ratings(guild_id)`).run();
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_tr_staff ON ticket_ratings(staff_id)`).run();
    } catch(e) { if (!e.message.includes('duplicate column')) console.error('[TDB] setup:', e.message); }
}

function saveTicket(db, cid, t) { try { db.prepare(`INSERT OR REPLACE INTO tickets (channel_id, guild_id, creator_id, creator_tag, created_at, claimed_by, claimed_at, category, category_value, ticket_number, participants, status, priority, closed_at, closed_by, transcript, issue_desc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(cid, t.guildId, t.creatorId, t.creatorTag||'', t.createdAt, t.claimedBy||null, t.claimedAt||null, t.category||null, t.categoryValue||null, t.number||0, JSON.stringify(t.participants||[t.creatorId]), t.status||'open', t.priority||'normal', t.closedAt||null, t.closedBy||null, t.transcript||null, t.issueDesc||null); } catch(e) { console.error('[TDB] save:', e.message); } }
function loadTicket(db, cid) { try { const r = db.prepare(`SELECT * FROM tickets WHERE channel_id=? AND (status IS NULL OR status='open')`).get(cid); if(!r) return null; return { creatorId:r.creator_id, creatorTag:r.creator_tag, createdAt:r.created_at, claimedBy:r.claimed_by, claimedAt:r.claimed_at, category:r.category, categoryValue:r.category_value, guildId:r.guild_id, number:r.ticket_number, participants:JSON.parse(r.participants||'[]'), issueDesc:r.issue_desc }; } catch(e) { return null; } }
function loadAllTicketsFromDB(db, client) { try { const gids = client ? [...client.guilds.cache.keys()] : []; if(!gids.length) return; const ph = gids.map(()=>'?').join(','); const rows = db.prepare(`SELECT * FROM tickets WHERE guild_id IN (${ph}) AND (status IS NULL OR status='open')`).all(...gids); rows.forEach(r => active.set(r.channel_id, { creatorId:r.creator_id, creatorTag:r.creator_tag, createdAt:r.created_at, claimedBy:r.claimed_by, claimedAt:r.claimed_at, category:r.category, categoryValue:r.category_value, guildId:r.guild_id, number:r.ticket_number, participants:JSON.parse(r.participants||'[]'), issueDesc:r.issue_desc })); if (rows.length) setTimeout(() => rearmTimers(db, client), 60000); } catch(e) {} }

async function rearmTimers(db, client) {
    for (const [cid, tk] of active) {
        try {
            const guild = client.guilds.cache.get(tk.guildId);
            if (!guild) continue;
            const ch = await client.channels.fetch(cid).catch(() => null);
            if (!ch) { active.delete(cid); delTicket(db, cid); continue; }
            const s = effectiveSettings(client.getServerSettings?.(tk.guildId) || {}, tk.guildId);
            const hRaw = s?.ticketAutoCloseHours;
            const h = (hRaw !== undefined && hRaw !== null && hRaw !== '') ? Number(hRaw) : 0;
            if (h <= 0) continue;
            const recent = await ch.messages.fetch({ limit: 50 }).catch(() => null);
            const human = recent?.find(m => !m.author.bot);
            const lastAt = human?.createdTimestamp || Number(tk.createdAt) || Date.now();
            const idleMs = Date.now() - lastAt;
            if (idleMs >= h * 3600000) {
                setTimeout(() => resetACTimerAt(cid, client, s, 60000), 30000);
            } else {
                resetACTimerAt(cid, client, s, h * 3600000 - idleMs);
            }
        } catch (e) {}
    }
}
// Closed tickets stay in the table as history (stats, dashboard, ticket numbers); only open ones are loaded back.
function delTicket(db, cid, by = null) { try { db.prepare(`UPDATE tickets SET status='closed', closed_at=?, closed_by=? WHERE channel_id=?`).run(Date.now(), by, cid); } catch(e) {} }

// Ticket numbers carry on after a restart (the counter used to start again at #1)
function nextNumber(db, gid) {
    if (!counters.has(gid)) { let max = 0; try { max = Number(db?.prepare('SELECT MAX(ticket_number) AS m FROM tickets WHERE guild_id=?').get(gid)?.m) || 0; } catch (e) {} counters.set(gid, max); }
    const n = counters.get(gid) + 1; counters.set(gid, n); return n;
}

// One line in the log channel when a ticket is opened, claimed or closed
async function logEvent(client, s, guildId, key, vars) {
    const id = s?.ticketLogChannel; if (!id) return;
    try {
        const ch = await client.channels.fetch(id).catch(() => null);
        if (!ch || ch.guildId !== guildId) return;
        const lang = pickLang(client, guildId, null) || 'en';
        const ico = { evOpened: 'ticket', evClaimed: 'claimed', evClosed: 'lock', evAuto: 'lock' }[key] || 'ticket';
        await safeSend('ticket-log', ch, v2card(0x3498db, [{ text: `${icon(ico, ch)} ${t('ticket.' + key, lang, vars)} · <t:${Math.floor(Date.now() / 1000)}:t>` }]), { guild: ch.guild });
    } catch (e) {}
}

const counters = new Map();
const active = new Map();
const timers = new Map();

// Shown only to a server that configured none of its own, so these three are ARCHON's words and follow the server's
// language like every other string on the panel. A category an admin wrote is never touched: those words are theirs.
// value never follows the language either, because it is written on every ticket already opened under it.
const CATS = (lang = 'en') => [
    { emoji: em('ic_info', '❓'), label: t('ticket.cat_support', lang), value: 'support', desc: t('ticket.cat_support_desc', lang) },
    { emoji: em('ic_flag', '🚩'), label: t('ticket.cat_report', lang), value: 'report', desc: t('ticket.cat_report_desc', lang) },
    { emoji: '💰', label: t('ticket.cat_billing', lang), value: 'billing', desc: t('ticket.cat_billing_desc', lang) },
];

// "icon:ic_bug" (picked on the dashboard) becomes the icon's current emoji here, for the panel, the ticket card and the logs
const getCats = (s, lang = 'en') => (s?.ticketCategoriesConfig?.length ? s.ticketCategoriesConfig : CATS(lang))
    .map((c) => ({ ...c, emoji: require('../lib/ticket-icons').resolve(c.emoji) }));
const isStaff = (m, s) => m && (m.guild?.ownerId === m.id || m.permissions?.has(PermissionFlagsBits.ManageMessages) || (s?.ticketStaffRole && m.roles?.cache?.has(s.ticketStaffRole)));
// A member's open tickets on this server. One whose channel was deleted by hand is forgotten here: it used to keep them
// from opening a new ticket until the next restart
function openTickets(g, uid, db) {
    const open = [];
    for (const [cid, tk] of active) {
        if (tk.guildId !== g.id || tk.creatorId !== uid) continue;
        if (g.channels.cache.has(cid)) { open.push(cid); continue; }
        const tm = timers.get(cid);
        active.delete(cid); clearTimeout(tm?.warn); clearTimeout(tm?.close); timers.delete(cid);
        if (db) delTicket(db, cid);
    }
    return open;
}
// The short answers of the ticket buttons: an icon, what happened, then what to do next
const answer = (kind, where, key, lang, vars) => `${icon(kind, where)} ${t('ticket.' + key, lang, vars)}`;

// The answer for a member who can't open one more ticket, or null. opening = forms sent whose channel isn't made yet
const opening = new Map();
function ticketsFull(ix, s, lang, db) {
    const mine = openTickets(ix.guild, ix.user.id, db), busy = opening.get(`${ix.guildId}:${ix.user.id}`) || 0;
    if (mine.length + busy < (Number(s?.ticketLimitPerUser) || 1)) return null;
    if (!mine.length) return answer('clock', ix, 'opening', lang);
    return answer('ticket', ix, mine.length === 1 ? 'haveOne' : 'haveMany', lang, { n: mine.length, channels: mine.slice(0, 10).map((c) => `<#${c}>`).join(' ') });
}

function resetACTimerAt(cid, client, s, remainingMs) { return resetACTimer(cid, client, s, remainingMs); }

function resetACTimer(cid, client, s, remainingMs) {
    const lang = pickLang(client, s?.guildId, null) || 'en';
    const existing = timers.get(cid);
    if (existing) { if (existing.warn) clearTimeout(existing.warn); if (existing.close) clearTimeout(existing.close); timers.delete(cid); }
    
    const hRaw = s?.ticketAutoCloseHours;
    const h = (hRaw !== undefined && hRaw !== null && hRaw !== '') ? Number(hRaw) : 0;
    if (h <= 0) return;

    let ms = (typeof remainingMs === 'number' && remainingMs > 0) ? remainingMs : h * 3600000;
    if (ms > 2147483647) ms = 2147483647;
    if (ms < 60000) ms = 60000;

    const warnMs = ms - 3600000;
    const timersForCid = {};

    if (warnMs > 0) {
        timersForCid.warn = setTimeout(async () => {
            try {
                const ch = await client.channels.fetch(cid).catch(() => null);
                if (ch && active.has(cid)) await ch.send(toV2({ embeds: [new EmbedBuilder().setColor('#f39c12').setDescription(t('ticket.acWarn', lang) || '⏰ This ticket will auto-close in 1 hour.')] })).catch(() => {});
            } catch (e) {}
        }, warnMs);
    }

    timersForCid.close = setTimeout(async () => {
        try {
            const ch = await client.channels.fetch(cid).catch(() => null);
            const tk = active.get(cid);
            if (!tk) { timers.delete(cid); return; }
            const txResult = await saveTx(ch, tk, null, client, s, 'auto');
            if (ch) await ch.send(toV2({ embeds: [new EmbedBuilder().setColor('#e74c3c').setDescription(t('ticket.acDone', lang) || '🔒 Ticket auto-closed.')] })).catch(() => {});
            active.delete(cid);
            if (client.db) delTicket(client.db, cid, null);
            schedulePanelRefresh(client, tk.guildId);
            timers.delete(cid);
            logEvent(client, s, tk.guildId, 'evAuto', { number: tk.number || '?' });
            setTimeout(() => ch?.delete('Auto-closed').catch(() => {}), 5000);
        } catch (e) { timers.delete(cid); }
    }, ms);

    timers.set(cid, timersForCid);
}

// How long a ticket stayed open: "12 min", "2 h 14 min", "3 d 4 h"
function openFor(ms, lang) {
    const m = Math.floor(Math.max(0, ms) / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
    if (d >= 1) return t('ticket.durDay', lang, { d, h: h % 24 });
    if (h >= 1) return t('ticket.durHour', lang, { h, m: m % 60 });
    return t('ticket.durMin', lang, { m: Math.max(1, m) });
}

// The ticket log card: who opened, claimed and closed the ticket, how long it stayed open, how many messages,
// and the transcript as a download box. kind: 'closed' (by someone) · 'auto' (inactivity) · 'saved' (transcript button, still open)
function ticketLogCard(tk, { kind = 'closed', closer = null, by = null, count = 0, file = null, html = null, lang = 'en', where = null } = {}) {
    const I = (k) => icon(k, where);
    const L = (k, v) => t('ticket.' + k, lang, v || {});
    const at = (id) => `<@${id}>`;
    const open = openFor(Date.now() - (Number(tk.createdAt) || Date.now()), lang);
    const sub = [tk.category, L(kind === 'saved' ? 'logOpenSince' : 'logOpenFor', { time: open })].filter(Boolean).join(' · ');
    const lines = [`${I('member')} ${L('logOpenedBy', { user: at(tk.creatorId) })}`];
    if (kind === 'closed' && tk.claimedBy && closer) lines.push(`${I('claimed')} ${L('logClaimedClosed', { staff: at(tk.claimedBy), closer: at(closer) })}`);
    else {
        if (tk.claimedBy) lines.push(`${I('claimed')} ${L('logClaimedBy', { staff: at(tk.claimedBy) })}`);
        if (kind === 'closed' && closer) lines.push(`${I('lock')} ${L('logClosedBy', { closer: at(closer) })}`);
        if (kind === 'auto') lines.push(`${I('lock')} ${L('logAutoClosed')}`);
        if (kind === 'saved' && by) lines.push(`${I('file')} ${L('logSavedBy', { user: at(by) })}`);
    }
    lines.push(`${I('messages')} ${count === 1 ? L('logMessagesOne') : L('logMessages', { n: count >= 100 ? '100+' : count })}`);
    /** @type {any[]} */
    const items = [
        { text: `### ${I('ticket')} ${L(kind === 'saved' ? 'logSavedTitle' : 'logClosedTitle', { number: tk.number || '?' })}\n-# ${sub}` },
        { rule: true },
        { text: lines.join('\n') },
    ];
    if (file) items.push({ file: `attachment://${file}` });
    if (html) items.push({ file: `attachment://${html}` });   // Premium: the page that looks like Discord
    items.push({ text: `-# <t:${Math.floor(Date.now() / 1000)}:f>` });
    return v2card(kind === 'auto' ? 0x95a5a6 : 0x3498db, items);
}

// The support rating as the log channel gets it
function ratingLogCard({ stars, rater, number = null, staff = null, category = null, lang = 'en', where = null }) {
    const I = (k) => icon(k, where);
    const L = (k, v) => t('ticket.' + k, lang, v || {});
    const lines = [`${I('ticket')} ${number ? L('rateTicket', { number, cat: category ? ` · ${category}` : '', user: `<@${rater}>` }) : L('rateBy', { user: `<@${rater}>` })}`];
    if (staff) lines.push(`${I('claimed')} ${L('rateStaff', { staff: `<@${staff}>` })}`);
    return v2card(0xf1c40f, [
        { text: `### ${L('rateTitle', { n: stars })}\n${'⭐'.repeat(stars)}` },
        { rule: true },
        { text: lines.join('\n') },
        { text: `-# <t:${Math.floor(Date.now() / 1000)}:f>` },
    ]);
}

// Readable .txt transcripts: names instead of <@id>, card text instead of "(file)"
// The Transcript button, pressed by a member: one save every 5 minutes per ticket, so nobody floods the staff's channel
const txCooldown = new Map();
function txWho(ch, id) {
    const m = ch?.guild?.members?.cache?.get(id);
    return '@' + (m?.displayName || m?.user?.username || ch?.client?.users?.cache?.get(id)?.username || id);
}
function txText(m) {
    const parts = [];
    if (m.content) parts.push(m.content);
    const walk = (c) => {
        if (!c) return;
        const type = c.type ?? c.data?.type;
        const content = c.content ?? c.data?.content;
        if (type === 10 && content) parts.push(content);
        (c.components || []).forEach(walk);
        if (c.accessory) walk(c.accessory);
    };
    (m.components || []).forEach(walk);
    (m.embeds || []).forEach(e => { if (e.title) parts.push(e.title); if (e.description) parts.push(e.description); });
    if (m.attachments) m.attachments.forEach(a => parts.push(`[attachment: ${a.name}]`));
    let text = parts.join('\n');
    text = text
        .replace(/<@!?(\d+)>/g, (_, id) => txWho(m.channel, id))
        .replace(/<@&(\d+)>/g, (_, id) => '@' + (m.guild?.roles?.cache?.get(id)?.name || 'role'))
        .replace(/<#(\d+)>/g, (_, id) => '#' + (m.guild?.channels?.cache?.get(id)?.name || 'channel'))
        .replace(/<a?:\w+:\d+>\s?/g, '')   // the server's emojis are pictures: a .txt can't show them
        .replace(/<t:(\d+)(:\w)?>/g, (_, s) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' '))
        .replace(/^#+ /gm, '')
        .replace(/\n+/g, '\n    ');
    return text.trim() || '(empty)';
}

async function saveTx(ch, tk, closer, client, s, kind = 'closed', by = null) {
    const lang = pickLang(client, s?.guildId, null) || 'en';
    try {
        const fetched = await ch.messages.fetch({limit:100}).catch(()=>new Map());
        const msgs = [...fetched.values()].reverse();
        const lines=[]; lines.push(`= TICKET LOG = (times in UTC)`,`#${tk.number||'?'} | ${String(tk.category||'?').replace(/<a?:\w+:\d+>\s?/g,'').trim()}`,`By: ${tk.creatorTag||'?'} | ${new Date(tk.createdAt).toISOString().slice(0,16).replace('T',' ')}`,`Claimed: ${tk.claimedBy?txWho(ch,tk.claimedBy):'No'} | Closed: ${closer?txWho(ch,closer):(kind==='auto'?'automatically (inactivity)':kind==='saved'?'still open':'?')} | ${new Date().toISOString().slice(0,19).replace('T',' ')}`,`${'='.repeat(40)}`);
        msgs.forEach(m=>{const d=new Date(m.createdTimestamp).toISOString().slice(0,19).replace('T',' ');lines.push(`[${d}] ${m.author.tag}: ${txText(m)}`);});
        const tx=lines.join('\n'); const tcid=s?.ticketTranscriptChannel;
        const file=`ticket-${tk.number||ch.id}.txt`;
        let html=null; const htmlName=`ticket-${tk.number||ch.id}.html`;
        let premium=false; try{premium=!!require('../lib/lydia/config').isPremium(client.db,tk.guildId);}catch{premium=false;}
        if(premium){try{html=Buffer.from(await require('../lib/ticket-html').build({ch,tk,msgs,kind,closer,lang,openFor:openFor(Date.now()-(Number(tk.createdAt)||Date.now()),lang)}));}catch(e){console.error('[TICKET] html transcript:',e.message);}}
        if(tcid){try{const tc=await client.channels.fetch(tcid);if(tc?.guildId===tk.guildId&&(tc.type===ChannelType.GuildText||tc.type===5)){
            const payload=ticketLogCard(tk,{kind,closer,by,count:msgs.length,file,html:html?htmlName:null,lang,where:tc});
            payload.files=[{attachment:Buffer.from(tx),name:file}];
            if(html)payload.files.push({attachment:html,name:htmlName});
            const sentTx=await safeSend('ticket-log',tc,payload,{guild:tc.guild});
            if(sentTx)return {sent:true,buffer:Buffer.from(tx),filename:file,html,htmlName};
        }}catch(e){}}
        return {sent:false,buffer:Buffer.from(tx),filename:file,html,htmlName};
    }catch(e){return false;}
}

async function createCh(g, uid, uname, cat, s, client) {
    const gid=g.id, n=nextNumber(client.db,gid);
    const cd=typeof cat==='object'?cat:{emoji:'🎫',label:'Support',value:'support'};
    // the name the server chose (dashboard): partenariat-0003 (default), ticket-0003 or partenariat-pseudo
    const fmt=(()=>{try{return client.db.prepare('SELECT ticket_name_format AS f FROM server_settings WHERE guild_id = ?').get(gid)?.f;}catch{return null;}})()||'cat-num';
    const slug=(x)=>String(x||'').replace(/<a?:\w+:\d+>/g,'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40);
    const num=String(n).padStart(4,'0'), catS=slug(cd.label)||'ticket', userS=slug(uname);
    const name=(fmt==='ticket-num'?`ticket-${num}`:fmt==='cat-user'?`${catS}-${userS||num}`:`${catS}-${num}`).slice(0,100);
    const tcid=s?.ticketCategory;
    const ow=[{id:g.id,deny:[PermissionFlagsBits.ViewChannel]},{id:client.user.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.AttachFiles,PermissionFlagsBits.ManageMessages,PermissionFlagsBits.ReadMessageHistory]},{id:uid,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.AttachFiles,PermissionFlagsBits.ReadMessageHistory]}];
    if(s?.ticketStaffRole){const r=g.roles.cache.get(s.ticketStaffRole);if(r)ow.push({id:r.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageMessages,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.AttachFiles,PermissionFlagsBits.ReadMessageHistory]});}
    const ar=g.roles.cache.find(r=>r.permissions?.has(PermissionFlagsBits.Administrator)); /* access-ok: a role's overwrite */if(ar&&!ow.some(o=>o.id===ar.id))ow.push({id:ar.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageMessages]});
    const opts={name,type:ChannelType.GuildText,permissionOverwrites:ow,topic:`#${n} | ${String(cd.emoji||'').replace(/<a?:\w+:\d+>/g,'').trim()} ${cd.label}`.replace(/\|\s+/, '| ')}; // a channel topic can't show custom emojis
    if(tcid&&g.channels.cache.get(tcid))opts.parent=tcid;
    return g.channels.create(opts);
}

// The banner of a panel is drawn again only when something on it changes
const panelBanners = new Map();
async function panelBanner(client, g, lang) {
    const wl = require('../lib/welcome-banner').drawable(lang);   // English when the server has no font to write its language
    const w = (k, v) => t('ticket.' + k, wl, v);
    const open = String(w('panel_status')).replace(/^🟢\s*/, '');
    const line = [open, require('../lib/ticket-time').promise(client.db, g.id, w)].filter(Boolean).join(' · ');
    const icon = g.iconURL?.({ size: 256, extension: 'png' }) || null;
    const key = [wl, g.name, line, icon].join('|'), known = panelBanners.get(g.id);
    if (known?.key === key) return known.png;
    const png = await require('../lib/ticket-banner').render({ label: w('panel_title'), name: g.name, line, icon });
    panelBanners.set(g.id, { key, png });
    return png;
}

// The panel members see: the banner, then one button per category (up to 8, one tap) or the list and its menu (more).
// A category's description is at the top of the form its button opens. noIcons: see putPanel, below.
async function panelCard(client, g, channel, s, lang = 'en', noIcons = false) {
    const cats = getCats(s, lang) || [], icons = require('../lib/ui/icons');
    const plain = (x, fb) => String(x || '').replace(/[*_]/g, '').replace(/\s+/g, ' ').trim() || fb;   // stars and spaces typed on the dashboard broke the bold text
    let open = 0; for (const [, tk] of active) if (tk.guildId === g.id) open++;

    let png = null;
    if (channel?.permissionsFor?.(g.members.me)?.has(PermissionFlagsBits.AttachFiles)) try { png = await panelBanner(client, g, lang); } catch (e) { console.error('[TICKET] banner:', e.message); }
    const items = [];
    if (png) items.push({ media: ['attachment://support.png'] });
    else {
        const status = String(t('ticket.panel_status', lang)).replace(/^🟢\s*/, ''), wait = require('../lib/ticket-time').promise(client.db, g.id, (k, v) => t('ticket.' + k, lang, v));
        items.push({ text: `-# ${t('ticket.panel_title', lang)}\n## ${resolveEmoji('ticket', client) || '🎫'} ${g.name}\n${icons.icon('online')} **${status}**${wait ? ` · ${wait}` : ''}` });
    }
    items.push({ text: `-# ${[t('ticket.panel_pick', lang), open && t('ticket.panel_in_progress', lang, { n: open })].filter(Boolean).join(' · ')}` });

    if (cats.length <= 8) {
        const buttons = cats.map((c, i) => {
            const b = new ButtonBuilder().setCustomId(`ticket_catbtn_${i}_${c.value || ''}`.slice(0, 100)).setLabel(plain(c.label, 'Support').slice(0, 80)).setStyle(ButtonStyle.Secondary);
            const e = String(c.emoji || '').trim();
            return !noIcons && EMOJI_OK.test(e) ? b.setEmoji(e) : b;
        });
        for (let i = 0; i < buttons.length; i += 5) items.push({ row: new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)) });   // Discord: 5 buttons a row
    } else {
        items.push({ text: cats.map((c) => `${String(c.emoji || '').trim() || '🎫'} **${plain(c.label, 'Support')}**${plain(c.desc, '') ? ` · ${plain(c.desc, '')}` : ''}`).join('\n') });
        items.push({ row: new ActionRowBuilder().addComponents(panelMenu(s, lang, noIcons)) });
    }

    let ai = false; try { ai = require('../lib/ticket-ai').isOn(client, g.id); } catch { ai = false; }
    if (ai) {
        let wait = 0; try { wait = require('../lib/ticket-ai').getDelay(client, g.id); } catch { wait = 0; }
        items.push({ rule: true }, { text: `-# ${icons.icon('bot')} ${wait ? t('ticket.panel_ai_wait', lang, { n: wait }) : t('ticket.panel_ai', lang)}` });
    }
    const card = require('../lib/games/v2').card(0xE6A817, items);
    if (png) card.files = [new AttachmentBuilder(png, { name: 'support.png' })];
    return card;
}

// Sends or edits a panel. One icon Discord doesn't accept (an emoji deleted since, or from a server ARCHON left) makes it
// refuse the whole message: the panel then goes without icons, because a panel nobody can use is worse.
async function putPanel(send, make) {
    try { return await send(await make(false)); }
    catch (e) {
        if (e?.code !== 50035) throw e;
        console.error('[TICKET] panel sent without its icons:', e.message);
        return send(await make(true));
    }
}

// The category menu. The emoji was shown twice (in the label and as the emoji); an empty description or a typo in an
// emoji typed on the dashboard made Discord refuse the whole panel.
const EMOJI_OK = /^(<a?:\w{2,32}:\d{15,25}>|[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}][\u{FE0F}\u{200D}\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}]*)$/u;
function panelMenu(s, lang = 'en', noIcons = false) {
    const sel=new StringSelectMenuBuilder().setCustomId('ticket_category_select').setPlaceholder(t('ticket.panel_placeholder', lang));
    getCats(s, lang).slice(0, 25).forEach(c=>{
        const o={label:String(c.label||'Support').substring(0,100),value:String(c.value||c.label||'support').substring(0,100)};
        const d=String(c.desc||'').trim(); if(d) o.description=d.substring(0,100);
        const em=String(c.emoji||'').trim(); if(!noIcons && EMOJI_OK.test(em)) o.emoji=em;
        sel.addOptions(o);
    });
    return sel;
}

// Panels already posted get the current layout and texts once at start-up (they used to keep the old ones until
// someone posted a new panel), and the bot remembers which message is the panel.
async function refreshPostedPanels(client, onlyGid = null) {
    const db = client?.db; if (!db) return;
    let rows = [];
    try { rows = db.prepare("SELECT guild_id, ticket_panel_channel AS ch, ticket_panel_message_id AS mid FROM server_settings WHERE ticket_panel_channel IS NOT NULL AND ticket_panel_channel != ''").all(); } catch (e) { return; }
    let done = 0;
    if (rows.length) await require('../lib/ticket-icons').load(client);
    for (const r of rows) {
        const g = client.guilds.cache.get(r.guild_id); if (!g) continue;
        if (onlyGid && g.id !== onlyGid) continue;
        const ch = g.channels.cache.get(r.ch); if (!ch?.messages) continue;
        try {
            let m = r.mid ? await ch.messages.fetch(r.mid).catch(() => null) : null;
            if (!m) {
                const recent = await ch.messages.fetch({ limit: 50 }).catch(() => null);
                m = recent ? [...recent.values()].find((x) => x.author?.id === client.user.id && /ticket_category_select|ticket_catbtn_/.test(JSON.stringify(x.components || []))) : null;
            }
            if (!m || !m.flags?.has?.(MessageFlags.IsComponentsV2)) continue; // an older embed panel: post a new one with /ticket panel
            const ss = client.getServerSettings?.(g.id) || {};
            const lang = pickLang(client, g.id, null);
            if (ss.ticketCategoriesConfig?.some((c) => /^<a?:/.test(c.emoji || ''))) await require('../lib/ticket-icons').sync(g);   // one of the server's emojis may be gone
            // attachments: [] takes the old banner away, the new one comes with the files
            await putPanel((card) => m.edit({ ...card, attachments: [] }), (bare) => panelCard(client, g, ch, ss, lang, bare));
            if (m.id !== r.mid) db.prepare('UPDATE server_settings SET ticket_panel_message_id=? WHERE guild_id=?').run(m.id, g.id);
            done++;
        } catch (e) { console.error('[TICKET] panel refresh', r.guild_id, e.message); }
    }
    if (done) console.log(`[TICKET] Refreshed ${done} posted panel(s)`);
}

// The live count on a posted panel: refreshed a few seconds after a ticket opens or closes (once per burst)
const panelRefresh = new Map();
function schedulePanelRefresh(client, gid) {
    if (!client || !gid || panelRefresh.has(gid)) return;
    panelRefresh.set(gid, setTimeout(() => { panelRefresh.delete(gid); refreshPostedPanels(client, gid).catch(() => {}); }, 8000));
}

async function welcomeMsg(ch, u, cat, n, lang='en', isPremium=false, s=null, issueDesc=null) {
    const catObj = typeof cat === 'object' ? cat : { emoji: '🎫', label: 'Support' };
    const cl = `${catObj.emoji} ${catObj.label}`;
    const _v2 = require('../lib/games/v2');
    
    const r = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ticket_claim_${ch.id}_${u.id}`).setLabel(t('ticket.claim', lang)).setStyle(ButtonStyle.Primary).setEmoji(icon('claimed', ch)),
        new ButtonBuilder().setCustomId(`ticket_close_${ch.id}_${u.id}`).setLabel(t('ticket.close', lang)).setStyle(ButtonStyle.Danger).setEmoji(icon('lock', ch)),
        new ButtonBuilder().setCustomId(`ticket_transcript_${ch.id}_${u.id}`).setLabel(t('ticket.transcript', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('file', ch))
    );
    
    const staffPing = s?.ticketStaffRole ? `<@&${s.ticketStaffRole}>` : '';
    
    const acRaw = s?.ticketAutoCloseHours, ac = (acRaw !== undefined && acRaw !== null && acRaw !== '') ? Number(acRaw) : 0;
    // The real second, with nothing taken off it. Five seconds used to be subtracted so a phone whose clock ran a
    // little behind never read "in 1 seconds" — harmless on a live card, where the line only ever says "a few
    // seconds ago". But the HTML transcript prints every <t:…> as a clock time, so those five seconds became a
    // visible minute of disagreement with the header above, which reads the ticket's true createdAt. A saved
    // document that moderation may rely on matters more than a rare wording glitch, which the offset only half
    // fixed anyway: a clock ten seconds behind read "in 1 seconds" regardless.
    const opened = `<t:${Math.floor(Date.now() / 1000)}:R>`;
    const foot = ac > 0 ? t('ticket.welcome_foot_ac', lang, { time: opened, hours: ac }) : t('ticket.welcome_foot', lang, { time: opened });
    const quote = issueDesc ? String(issueDesc).trim().split('\n').slice(0, 12).map((l) => `> ${l}`).join('\n') : null;
    const view = _v2.card(isPremium ? 0xf1c40f : 0x3498db, [
        { text: `## ${catObj.emoji || '🎫'} Ticket #${n} · ${catObj.label}` },
        { text: t('ticket.welcome_hello', lang, { user: `<@${u.id}>` }) },
        ...(quote ? [{ rule: true }, { text: quote }] : []),
        { rule: true },
        { text: `-# ${em('ic_wait', '⏳')} ${foot}` },
        { row: r }
    ]);
    
    // A card cannot carry plain content: the staff ping goes on top of the card, and only that role and the member are notified
    // (the card alone pings nobody). The ping used to be sent as content next to the card, so Discord refused the whole message.
    const mentions = { parse: [], users: [u.id], roles: s?.ticketStaffRole ? [String(s.ticketStaffRole)] : [] };
    const opening = staffPing ? { ...view, components: [new TextDisplayBuilder().setContent(staffPing), ...view.components], allowedMentions: mentions } : { ...view, allowedMentions: mentions };
    await ch.send(opening).catch(err => console.error('[TICKET] welcomeMsg send failed:', err.message));
}


// ================= LIVE CONFIGURATION CARD =================
// One card, a menu per setting: picking a value saves it and redraws the card. Only Manage Server can change it.
const AC_STEPS = [0, 12, 24, 48, 72, 168];
const LIM_STEPS = [1, 2, 3, 5, 10];
const canConfigure = (m) => require('../lib/access').can(m, 'settings').ok;   // Manage Server
const DASHBOARD = 'https://archon223.com';

function liveConfig(client, g, lang = 'en') {
    const L = (k, v) => t('ticket.' + k, lang, v || {});
    const s = effectiveSettings(client.getServerSettings?.(g.id) || {}, g.id);
    const has = (id, kind) => id && (kind === 'role' ? g.roles.cache.has(String(id)) : g.channels.cache.has(String(id)));
    let open = 0; for (const [, tk] of active) if (tk.guildId === g.id) open++;
    let panel = null; try { panel = client.db?.prepare('SELECT ticket_panel_channel AS c FROM server_settings WHERE guild_id = ?').get(g.id)?.c || null; } catch {}
    const ready = has(s.ticketCategory);
    const status = ready
        ? `${icon('ok', g)} ${has(panel) ? L('live_ready', { open, panel: `<#${panel}>` }) : L('live_ready_nopanel', { open })}`
        : `${icon('warn', g)} **${L('live_missing')}**`;

    const ac = Number(s.ticketAutoCloseHours) || 0, lim = Number(s.ticketLimitPerUser) || 1;
    const acLabel = (h) => (h <= 0 ? L('ac_off') : h % 24 === 0 && h >= 48 ? L('ac_d', { d: h / 24 }) : L('ac_h', { h }));
    const limLabel = (n) => (n === 1 ? L('lim_one') : L('lim_n', { n }));

    const cat = new ChannelSelectMenuBuilder().setCustomId('ticket_cfg_cat').setPlaceholder(L('ph_cat')).addChannelTypes(ChannelType.GuildCategory).setMinValues(0).setMaxValues(1);
    if (has(s.ticketCategory)) cat.setDefaultChannels(String(s.ticketCategory));
    const staff = new RoleSelectMenuBuilder().setCustomId('ticket_cfg_staff').setPlaceholder(L('ph_staff')).setMinValues(0).setMaxValues(1);
    if (has(s.ticketStaffRole, 'role')) staff.setDefaultRoles(String(s.ticketStaffRole));
    const tx = new ChannelSelectMenuBuilder().setCustomId('ticket_cfg_tx').setPlaceholder(L('ph_tx')).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1);
    if (has(s.ticketTranscriptChannel)) tx.setDefaultChannels(String(s.ticketTranscriptChannel));
    const acSel = new StringSelectMenuBuilder().setCustomId('ticket_cfg_ac')
        .addOptions([...new Set([...AC_STEPS, ac])].sort((x, y) => x - y).map((h) => ({ label: acLabel(h), value: String(h), default: h === ac })));
    const limSel = new StringSelectMenuBuilder().setCustomId('ticket_cfg_lim')
        .addOptions([...new Set([...LIM_STEPS, lim])].sort((x, y) => x - y).map((n) => ({ label: limLabel(n), value: String(n), default: n === lim })));
    const row = (c) => new ActionRowBuilder().addComponents(c);
    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_cfg_post').setLabel(L('btn_post')).setStyle(ButtonStyle.Primary).setEmoji(icon('ticket', g)).setDisabled(!ready),
        new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`${DASHBOARD}/dashboard/${g.id}/tickets`).setLabel(L('btn_cats')).setEmoji(em('dashboard', '🌐')),
        new ButtonBuilder().setCustomId('ticket_cfg_stats').setLabel(L('btn_stats')).setStyle(ButtonStyle.Secondary).setEmoji(icon('stats', g)),
    );
    buttons.addComponents(require('../lib/ticket-ai').configButton(client, g, lang));
    return v2card(ready ? 0x378ADD : 0xBA7517, [
        { text: `## ${icon('ticket', g)} ${L('live_title', { guild: g.name })}\n-# ${L('live_sub')}` },
        { text: status },
        { rule: true },
        { text: `**${L('live_cat')}**` }, { row: row(cat) },
        { text: `**${L('live_staff')}**` }, { row: row(staff) },
        { text: `**${L('live_tx')}**` }, { row: row(tx) },
        { text: `**${L('live_ac')}** · **${L('live_lim')}**` }, { row: row(acSel) }, { row: row(limSel) },
        { rule: true },
        { text: require('../lib/ticket-ai').configLine(client, g, lang) },
        ...(require('../lib/ticket-ai').isOn(client, g.id) ? [{ row: row(require('../lib/ticket-ai').delaySelect(client, g, lang)) }] : []),
        { row: buttons },
    ]);
}

// Posts the ticket panel in a channel and remembers it. Returns null when posted, else the reason in words.
async function postPanel(client, g, ch, lang) {
    const _cp = require('../lib/canPost'), me = g.members.me, d = _cp.diagnose(g, ch, me);
    if (!d.ok) return t('ticket.' + d.key, lang, { ch: String(ch), role: d.role || '', perms: _cp.localize(d.missing || [], lang).join(', '), bot: me?.roles?.botRole?.name || me?.displayName || 'ARCHON', cmd: '/ticket panel' });
    const ss = effectiveSettings(client.getServerSettings?.(g.id) || {}, g.id), icons = require('../lib/ticket-icons');
    await Promise.all([icons.load(client), icons.sync(g)]);
    const sent = await putPanel((card) => ch.send(card), (bare) => panelCard(client, g, ch, ss, lang, bare)).catch((e) => { console.error('[TICKET] panel send failed:', e.message); return null; });
    if (!sent) return t('ticket.panelFailed', lang);
    try {
        client.db.prepare('INSERT OR IGNORE INTO server_settings (guild_id) VALUES (?)').run(g.id);
        client.db.prepare('UPDATE server_settings SET ticket_panel_channel=?, ticket_panel_channel_name=?, ticket_panel_message_id=? WHERE guild_id=?').run(ch.id, ch.name || String(ch.id), sent.id, g.id);
        client.settings?.delete?.(g.id);
    } catch (e) {}
    return null;
}

async function handleLiveConfig(ix, client, lang) {
    const g = ix.guild;
    if (!canConfigure(ix.member)) return ix.reply({ content: `${icon('no', ix)} ${t('ticket.live_noperm', lang)}`, flags: 64 }).catch(() => {});
    const id = ix.customId;
    const val = ix.values?.[0] ?? null;   // an emptied menu clears the setting
    const save = (key, v) => { client.updateServerSetting(g.id, key, v); client.settings?.delete?.(g.id); };
    if (id === 'ticket_cfg_cat') save('ticketCategory', val);
    else if (id === 'ticket_cfg_staff') save('ticketStaffRole', val);
    else if (id === 'ticket_cfg_tx') save('ticketTranscriptChannel', val);
    else if (id === 'ticket_cfg_ac') { const h = Math.max(0, Math.min(168, parseInt(val, 10) || 0)); save('ticketAutoCloseHours', String(h)); for (const [cid, tk] of active) if (tk.guildId === g.id) resetACTimer(cid, client, effectiveSettings(client.getServerSettings?.(g.id) || {}, g.id)); }
    else if (id === 'ticket_cfg_lim') save('ticketLimitPerUser', String(Math.max(1, Math.min(10, parseInt(val, 10) || 1))));
    else if (id === 'ticket_cfg_ai') { require('../lib/ticket-ai').toggle(client, g.id); schedulePanelRefresh(client, g.id); }
    else if (id === 'ticket_cfg_aidelay') { require('../lib/ticket-ai').setDelay(client, g.id, parseInt(val, 10) || 0); schedulePanelRefresh(client, g.id); }
    else if (id === 'ticket_cfg_post') {
        const why = await postPanel(client, g, ix.channel, lang);
        await ix.update(liveConfig(client, g, lang)).catch(() => {});
        return ix.followUp({ content: why ? `${icon('no', ix)} ${t('ticket.live_post_fail', lang, { why })}` : `${icon('ok', ix)} ${t('ticket.live_posted', lang, { ch: String(ix.channel) })}`, flags: 64 }).catch(() => {});
    } else if (id === 'ticket_cfg_stats') {
        return ix.reply({ ...statsCard(client.db, g.id, lang), flags: 64 | MessageFlags.IsComponentsV2 }).catch(() => {});
    }
    return ix.update(liveConfig(client, g, lang)).catch((e) => console.error('[TICKET] live config:', e.message));
}

function statsCard(db, gid, lang) {
    const q = (sql, ...a) => { try { return db.prepare(sql).get(...a) || {}; } catch { return {}; } };
    const total = q('SELECT COUNT(*) AS c FROM tickets WHERE guild_id = ?', gid).c || 0;
    const open = q("SELECT COUNT(*) AS c FROM tickets WHERE guild_id = ? AND (status IS NULL OR status = 'open')", gid).c || 0;
    const rated = q('SELECT COUNT(*) AS c, AVG(stars) AS a FROM ticket_ratings WHERE guild_id = ?', gid);
    return v2card(0x00f0ff, [
        { text: `## ${em('charts', '📊')} ${t('ticket.stats_title', lang) || 'Ticket Analytics'}` },
        { rule: true },
        { text: `**${em('ticket', '🎫')} ${t('ticket.stats_total', lang) || 'Total'}** · \`${total}\`\n**${em('online', em('ic_status_ok', '🟢'))} ${t('ticket.stats_open', lang) || 'Open'}** · \`${open}\`\n**${em('star', '⭐')} ${t('ticket.stats_avg', lang) || 'Average rating'}** · \`${(rated.a || 0).toFixed(1)}\` (${rated.c || 0})` },
    ]);
}

async function saveSetting(client, gid, key, val, lang='en') { try { const ok=client.updateServerSetting(gid,key,val); if(ok){client.settings?.delete(gid);return{ok:true,msg:t('ticket.setOK', lang, {setting: key, value: val})};} const g=client.guilds?.cache?.get(gid);return{ok:false,err:`${getErrorEmoji(g)} DB error.`};}catch(e){return{ok:false,err:`${getErrorEmoji(client.guilds?.cache?.get(gid))} DB error.`};} }

function onMessageActivity(message, client, s) {
    if (message.author?.bot) return;
    const cid = message.channel.id;
    if (!active.has(cid)) return;
    resetACTimer(cid, client, s);
    require('../lib/ticket-ai').onMessage(message, client, s, active.get(cid), (m) => isStaff(m, s)).catch(() => {});
}

// The opening card once a staff member claims the ticket: the same card, a status line above the buttons, Claim turned off.
// Works on the card's own data, so nothing the member wrote is rebuilt or lost.
// "@Founder is on it", with their photo: written for the member who waits, in their language, and only they are pinged.
// The rating shows from 3 ratings up (one bad mood is not a score), and nobody's rating of themselves counts
function takenCard(ix, tk, db, lang) {
    const staff = ix.user.id, member = tk.creatorId === staff ? null : tk.creatorId;
    let r = null;
    try { r = db.prepare('SELECT COUNT(*) AS n, AVG(stars) AS avg FROM ticket_ratings WHERE guild_id = ? AND staff_id = ? AND rater_id != staff_id').get(ix.guildId, staff); } catch { /* no ratings table yet */ }
    const text = [
        `### ${t('ticket.takenTitle', lang, { staff: `<@${staff}>` })}`,
        member && t('ticket.takenLine', lang, { user: `<@${member}>` }),
        r?.n >= 3 && `-# ★ ${t('ticket.takenRating', lang, { avg: r.avg.toLocaleString(lang === 'fr' ? 'fr' : 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }), n: r.n })}`,
    ].filter(Boolean).join('\n');
    const photo = (ix.member?.displayAvatarURL ? ix.member : ix.user).displayAvatarURL?.({ size: 128, extension: 'png' });
    return { ...require('../lib/games/v2').card(null, [photo ? { thumbnail: [text, photo] } : { text }]), allowedMentions: { users: member ? [member] : [] } };
}

function claimedCard(msg, uid, lang) {
    const status = `**${t('ticket.st', lang)}** · ${t('ticket.claimed2', lang)} · <@${uid}>`;
    const walk = (c) => {
        if (!c || typeof c !== 'object') return c;
        if (c.type === 17 && Array.isArray(c.components)) {
            const out = [];
            for (const k of c.components) {
                const isClaimRow = k.type === 1 && (k.components || []).some((b) => String(b.custom_id || '').startsWith('ticket_claim_'));
                if (isClaimRow) out.push({ type: 10, content: status });
                out.push(walk(k));
            }
            return { ...c, components: out };
        }
        if (c.type === 1) return { ...c, components: (c.components || []).map((b) => String(b.custom_id || '').startsWith('ticket_claim_') ? { ...b, disabled: true, style: 2, label: t('ticket.claimed', lang) } : b) };
        return c;
    };
    return { components: msg.components.map((c) => walk(c.toJSON?.() ?? c)), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

module.exports = {
    refreshPostedPanels,
    name:'ticket', aliases:['tickets','support'], category:'TICKETS', cooldown:5000,
    description:'🎫 Professional ticket system — panel, categories, auto-close, logs.',
    usage:'.ticket [panel|close|setup|config|setcategory|setstaffrole|settranscript|setautoclose|setlimit]',

    // Members never see /ticket: they open tickets from the panel and close them with the buttons. Discord can only hide
    // a whole command (not one subcommand), so the command needs Manage Server; owners can still adjust it in
    // Server Settings › Integrations. The five "set..." subcommands are now menus on the /ticket config card.
    data: new SlashCommandBuilder().setName('ticket').setDescription('🎫 Ticket system').
        setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).setDMPermission(false).
        addSubcommand(s=>s.setName('config').setDescription('Set up tickets: category, staff, transcripts, auto-close, limit')).
        addSubcommand(s=>s.setName('panel').setDescription('Post the ticket panel in this channel')).
        addSubcommand(s=>s.setName('close').setDescription('Close the ticket you are in')).
        addSubcommand(s=>s.setName('stats').setDescription('Ticket numbers for this server')).
        addSubcommand(s=>s.setName('leaderboard').setDescription('Top support staff by rating')),

    run: async(client,msg,args,db,ss)=>{
        const lang = pickLang(client, msg.guild?.id, msg), sub=args[0]?.toLowerCase(), g=msg.guild, p=ss?.prefix||'.';
        if(!g)return msg.reply(answer('home',msg,'servers_only',lang)).catch(()=>{});
        const adm=canConfigure(msg.member);
        const needAdm=['setcategory','setstaffrole','settranscript','setautoclose','setlimit','panel','config','setup'].includes(sub);
        if(needAdm&&!adm)return msg.reply(t('ticket.needAdmin', lang, { error: getErrorEmoji(g) })).catch(()=>{});
        const es=effectiveSettings(ss,g.id);

        if(sub==='setcategory'){const id=args[1]?.replace(/[<#>]/g,'');if(!id)return msg.reply(`${EMOJIS.warning} ${mentions(client, 'channels', 'set')} type:Ticket category`).catch(()=>{});const c=g.channels.cache.get(id);if(!c||c.type!==ChannelType.GuildCategory)return msg.reply(t('ticket.badCh', lang)).catch(()=>{});const r=await saveSetting(client,g.id,'ticketCategory',id,lang);return msg.reply(r.ok?r.msg:r.err).catch(()=>{});}
        if(sub==='setstaffrole'){const id=args[1]?.replace(/[<@&>]/g,'');if(!id)return msg.reply(`${EMOJIS.warning} ${mentions(client, 'roles', 'set')} type:Staff/Ticket Role <id>`).catch(()=>{});const r=g.roles.cache.get(id);if(!r)return msg.reply(t('ticket.badRole', lang)).catch(()=>{});const rs=await saveSetting(client,g.id,'ticketStaffRole',id,lang);return msg.reply(rs.ok?rs.msg:rs.err).catch(()=>{});}
        if(sub==='settranscript'){const id=args[1]?.replace(/[<#>]/g,'');if(!id)return msg.reply(`${EMOJIS.warning} ${mentions(client, 'channels', 'set')} type:Ticket Logs <id>`).catch(()=>{});const c=g.channels.cache.get(id);if(!c)return msg.reply(t('ticket.badCh', lang)).catch(()=>{});const r=await saveSetting(client,g.id,'ticketTranscriptChannel',id,lang);return msg.reply(r.ok?r.msg:r.err).catch(()=>{});}
        if(sub==='setautoclose'){const h=parseInt(args[1]);if(isNaN(h)||h<0||h>168)return msg.reply(t('ticket.badNum', lang)).catch(()=>{});const r=await saveSetting(client,g.id,'ticketAutoCloseHours',String(h),lang);return msg.reply(r.ok?r.msg:r.err).catch(()=>{});}
        if(sub==='setlimit'){const l=parseInt(args[1]);if(isNaN(l)||l<1||l>10)return msg.reply(t('ticket.badNum', lang)).catch(()=>{});const r=await saveSetting(client,g.id,'ticketLimitPerUser',String(l),lang);return msg.reply(r.ok?r.msg:r.err).catch(()=>{});}
        if(sub==='config'||sub==='setup'){return msg.reply(liveConfig(client,g,lang)).catch(()=>{});}
        if(sub==='myrating'){const rows=(()=>{try{return db.prepare('SELECT stars, comment FROM ticket_ratings WHERE rater_id = ? ORDER BY created_at DESC LIMIT 10').all(msg.author.id);}catch{return [];}})();if(!rows.length)return msg.reply(t('ticket.no_my_ratings', lang)||'No ratings yet.').catch(()=>{});return msg.reply(v2card(0x9b59b6,[{text:'## ⭐ '+(t('ticket.myrating_title',lang)||'Your ratings')},{rule:true},{text:rows.map(r=>'⭐'.repeat(r.stars)+(r.comment?'\n> '+String(r.comment).slice(0,60):'')).join('\n\n')}])).catch(()=>{});}

        if(!es?.ticketCategory&&sub==='panel')return msg.reply(t('ticket.notSet', lang)).catch(()=>{});

        if(sub==='setup'){
            let setupUsage = '';
            try {
                setupUsage = [
                    mentions(client, 'channels', 'set') + ' — ' + (t('ticket.cmd_channels', lang) || 'Set category & log channel'),
                    mentions(client, 'roles', 'set') + ' — ' + (t('ticket.cmd_roles', lang) || 'Set staff role'),
                    mentions(client, 'ticket', 'setautoclose') + ' — ' + (t('ticket.cmd_autoclose', lang) || 'Auto-close hours'),
                    mentions(client, 'ticket', 'setlimit') + ' — ' + (t('ticket.cmd_limit', lang) || 'Max tickets per user'),
                    mentions(client, 'ticket', 'config') + ' — ' + (t('ticket.cmd_config', lang) || 'View config')
                ].join('\n\n');
            } catch(e) { setupUsage = 'Use `/ticket config` to view settings.'; }
            const _v2 = require('../lib/games/v2');
            const setupCard = _v2.card(0x00fbff, [
                { text: '## 🦅 ' + (t('ticket.sTitle', lang) || 'Ticket System') },
                { text: t('ticket.sDesc', lang) || 'Configure your ticket system.' },
                { rule: true },
                { text: setupUsage },
                { rule: true },
                { text: '-# 🦅 ARCHON CG-223 • ' + (g.name || 'Server') }
            ]);
            return msg.reply(setupCard).catch(()=>{});
        }
        if(sub==='panel'){const why=await postPanel(client,g,msg.channel,lang);return why?msg.reply({content:why,allowedMentions:{parse:[]}}).catch(()=>{}):msg.react(`${EMOJIS.check}`).catch(()=>{});}
        if(sub==='close'){const ch=msg.channel,tk=active.get(ch.id);if(!tk)return msg.reply(answer('ticket',msg,'not_a_ticket',lang)).catch(()=>{});if(msg.author.id!==tk.creatorId&&!isStaff(msg.member,es))return msg.reply(answer('lock',msg,'noPerm',lang)).catch(()=>{});await saveTx(ch,tk,msg.author.id,client,es);await msg.reply(t('ticket.closing', lang)).catch(()=>{});active.delete(ch.id);if(db)delTicket(db,ch.id,msg.author.id);logEvent(client,es,g.id,'evClosed',{number:tk.number||'?',user:`<@${msg.author.id}>`});const ex=timers.get(ch.id);if(ex){if(ex.warn)clearTimeout(ex.warn);if(ex.close)clearTimeout(ex.close);timers.delete(ch.id);}setTimeout(()=>ch.delete(`By ${msg.author.tag}`).catch(()=>{}),5000);return;}

        const _v2 = require('../lib/games/v2');
        const helpCard = _v2.card(0x00fbff, [
            { text: '## 🦅 ' + (t('ticket.pTitle', lang) || 'Ticket Commands') },
            { text: '**🎫 Commands**\n\n' + (t('ticket.helpCmds', lang, {prefix: p}) || 'Use /ticket panel to get started.') + '\n\nUsers create tickets via the panel.' },
            { rule: true },
            { text: '-# 🦅 ARCHON CG-223 • ' + (g.name || 'Server') }
        ]);
        msg.reply(helpCard).catch(()=>{});
    },

    execute: async(ix,client)=>{
        const lang = pickLang(client, ix.guildId, ix), sc=ix.options.getSubcommand(), g=ix.guild,u=ix.user,db=client.db,ss=effectiveSettings(client.getServerSettings?.(g?.id)||{},g?.id);
        if(!g)return ix.reply({content:answer('home',ix,'servers_only',lang),flags:1<<6});
        const adm=canConfigure(ix.member);
        const need=['setcategory','setstaffrole','settranscript','setautoclose','setlimit','panel','config','setup'].includes(sc);
        if(need&&!adm)return ix.reply({content:t('ticket.needAdmin', lang, { error: getErrorEmoji(g) }),flags:1<<6});

        if(sc==='setcategory'){const c=ix.options.getChannel('category');if(!c||c.type!==ChannelType.GuildCategory)return ix.reply({content:t('ticket.badCh', lang),flags:1<<6});const r=await saveSetting(client,g.id,'ticketCategory',c.id,lang);return ix.reply({content:r.ok?r.msg:r.err,flags:1<<6});}
        if(sc==='setstaffrole'){const r=ix.options.getRole('role');if(!r)return ix.reply({content:t('ticket.badRole', lang),flags:1<<6});const rs=await saveSetting(client,g.id,'ticketStaffRole',r.id,lang);return ix.reply({content:rs.ok?rs.msg:rs.err,flags:1<<6});}
        if(sc==='settranscript'){const c=ix.options.getChannel('channel');if(!c)return ix.reply({content:t('ticket.badCh', lang),flags:1<<6});const r=await saveSetting(client,g.id,'ticketTranscriptChannel',c.id,lang);return ix.reply({content:r.ok?r.msg:r.err,flags:1<<6});}
        if(sc==='setautoclose'){const h=ix.options.getInteger('hours');const r=await saveSetting(client,g.id,'ticketAutoCloseHours',String(h),lang);return ix.reply({content:r.ok?r.msg:r.err,flags:1<<6});}
        if(sc==='setlimit'){const l=ix.options.getInteger('limit');const r=await saveSetting(client,g.id,'ticketLimitPerUser',String(l),lang);return ix.reply({content:r.ok?r.msg:r.err,flags:1<<6});}
        if(sc==='config'){const e=liveConfig(client,g,lang);return ix.reply({...e, flags:1<<6 | 32768});}
        if(!ss?.ticketCategory&&sc==='panel')return ix.reply({content:t('ticket.notSet', lang),flags:1<<6});
        if(sc==='stats')return ix.reply({...statsCard(db,g.id,lang),flags:1<<6|32768});

        if(sc==='setup'){
            let setupUsage = '';
            try {
                setupUsage = [
                    mentions(client, 'channels', 'set') + ' — ' + (t('ticket.cmd_channels', lang) || 'Set category & log channel'),
                    mentions(client, 'roles', 'set') + ' — ' + (t('ticket.cmd_roles', lang) || 'Set staff role'),
                    mentions(client, 'ticket', 'setautoclose') + ' — ' + (t('ticket.cmd_autoclose', lang) || 'Auto-close hours'),
                    mentions(client, 'ticket', 'setlimit') + ' — ' + (t('ticket.cmd_limit', lang) || 'Max tickets per user'),
                    mentions(client, 'ticket', 'config') + ' — ' + (t('ticket.cmd_config', lang) || 'View config')
                ].join('\n\n');
            } catch(e) { setupUsage = 'Use `/ticket config` to view settings.'; }
            const _v2 = require('../lib/games/v2');
            const setupCard = _v2.card(0x00fbff, [
                { text: '## 🦅 ' + (t('ticket.sTitle', lang) || 'Ticket System') },
                { text: t('ticket.sDesc', lang) || 'Configure your ticket system.' },
                { rule: true },
                { text: setupUsage },
                { rule: true },
                { text: '-# 🦅 ARCHON CG-223 • ' + (g.name || 'Server') }
            ]);
            return ix.reply({ ...setupCard, flags: 1 << 6 | 32768 });
        }
        if(sc==='panel'){await ix.deferReply({flags:1<<6});const why=await postPanel(client,g,ix.channel,lang);return ix.editReply({content:why?`${icon('no',ix)} ${why}`:t('ticket.posted', lang)}).catch(()=>{});}
        if(sc==='close'){const ch=ix.channel,tk=active.get(ch.id);if(!tk)return ix.reply({content:answer('ticket',ix,'not_a_ticket',lang),flags:1<<6});if(u.id!==tk.creatorId&&!isStaff(ix.member,ss))return ix.reply({content:answer('lock',ix,'noPerm',lang),flags:1<<6});await ix.deferReply();await saveTx(ch,tk,u.id,client,ss);await ix.editReply({content:t('ticket.closing', lang)}).catch(()=>{});active.delete(ch.id);if(db)delTicket(db,ch.id,u.id);logEvent(client,ss,g.id,'evClosed',{number:tk.number||'?',user:`<@${u.id}>`});const ex=timers.get(ch.id);if(ex){if(ex.warn)clearTimeout(ex.warn);if(ex.close)clearTimeout(ex.close);timers.delete(ch.id);}setTimeout(()=>ch.delete(`By ${u.tag}`).catch(()=>{}),5000);return;}
        if(sc==='leaderboard'){
            await ix.deferReply({flags:1<<6});
            try {
                const rows = db.prepare('SELECT staff_id, AVG(stars) as avg, COUNT(*) as total FROM ticket_ratings WHERE guild_id = ? AND staff_id IS NOT NULL GROUP BY staff_id ORDER BY avg DESC, total DESC LIMIT 10').all(g.id);
                if(!rows.length) return ix.editReply({content:t('ticket.no_ratings', lang) || 'No ratings found.'});
                const desc = rows.map((r,i) => {
                    const medal = i===0?'🥇':i===1?'🥈':i===2?'🥉':'•';
                    const stars = '⭐'.repeat(Math.round(r.avg));
                    return medal + ' <@' + r.staff_id + '> — ' + stars + ' `' + r.avg.toFixed(1) + '` (' + r.total + ' reviews)';
                }).join('\n');
                const _v2 = require('../lib/games/v2');
                const lbCard = _v2.card(0xffd700, [
                    { text: '## 🦅 ' + (t('ticket.lb_title', lang) || 'Staff Leaderboard') },
                    { text: '**' + (t('ticket.lb_top', lang) || 'Top Staff by Rating') + '**\n\n' + desc },
                    { rule: true },
                    { text: '-# ' + (t('ticket.lb_footer', lang) || 'Based on user ratings') }
                ]);
                return ix.editReply({ ...lbCard, flags: 1 << 6 | 32768 });
            }catch(e){return ix.editReply({content:t('ticket.lb_error', lang, { error: getErrorEmoji(g) })});}
        }
        if(sc==='stats'){
            await ix.deferReply({flags:1<<6});
            try {
                const total = db.prepare('SELECT COUNT(*) as c FROM tickets WHERE guild_id = ?').get(g.id)?.c || 0;
                const open = db.prepare('SELECT COUNT(*) as c FROM tickets WHERE guild_id = ? AND status = ?').get(g.id, 'open')?.c || 0;
                const rated = db.prepare('SELECT COUNT(*) as c FROM ticket_ratings WHERE guild_id = ?').get(g.id)?.c || 0;
                const avg = db.prepare('SELECT AVG(stars) as a FROM ticket_ratings WHERE guild_id = ?').get(g.id)?.a || 0;
                const _v2 = require('../lib/games/v2');
                const statsCard = _v2.card(0x00f0ff, [
                    { text: `## ${em('charts', '📊')} Ticket Analytics` },
                    { rule: true },
                    { text: `**${em('ticket', '🎫')} Total Tickets** · \`${total}\`
**${em('charts', '📊')} Rated** · \`${rated}\`
**${em('star', '⭐')} Avg Rating** · \`${avg.toFixed(1)}\`
**${em('online', em('ic_status_ok', '🟢'))} Open** · \`${open}\`` },
                    { rule: true },
                    { text: '-# ' + (t('ticket.stats_footer', lang) || 'Ticket System Analytics') }
                ]);
                return ix.editReply({ ...statsCard, flags: 1 << 6 | 32768 });
            }catch(e){return ix.editReply({content:t('ticket.stats_error', lang) || 'Failed to load stats.'});}
        }
        if(sc==='myrating'){
            await ix.deferReply({flags:1<<6});
            try {
                const rows = db.prepare('SELECT stars, comment, created_at FROM ticket_ratings WHERE rater_id = ? ORDER BY created_at DESC LIMIT 10').all(u.id);
                if(!rows.length) return ix.editReply({content:t('ticket.no_my_ratings', lang) || 'No ratings yet.'});
                const desc = rows.map(r => {
                    const stars = '⭐'.repeat(r.stars);
                    const note = r.comment ? '\n> *"' + r.comment.substring(0,60) + (r.comment.length>60?'...':'') + '"*' : '';
                    return stars + note;
                }).join('\n\n');
                const _v2 = require('../lib/games/v2');
                const ratingCard = _v2.card(0x9b59b6, [
                    { text: '## ⭐ Your Rating History' },
                    { rule: true },
                    { text: desc },
                    { rule: true },
                    { text: '-# ' + (t('ticket.rating_footer', lang) || 'Thank you for your feedback!') }
                ]);
                return ix.editReply({ ...ratingCard, flags: 1 << 6 | 32768 });
            }catch(e){return ix.editReply({content:t('ticket.ratings_error', lang) || 'Failed to load ratings.'});}
        }
    },

    handleComponent: async(ix,client)=>{
        const lang = pickLang(client, ix.guildId, ix), db=client.db, ss=effectiveSettings(client.getServerSettings?.(ix.guild?.id)||{},ix.guild?.id);

        if(ix.customId?.startsWith('ticket_cfg_')) { await handleLiveConfig(ix, client, lang); return true; }

        if((ix.isStringSelectMenu()&&ix.customId==='ticket_category_select')||(ix.isButton()&&ix.customId.startsWith('ticket_catbtn_'))){
            const g=ix.guild,u=ix.user,cats=getCats(ss, lang),[,btnIdx,btnVal]=ix.isButton()?/^ticket_catbtn_(\d+)_?(.*)$/s.exec(ix.customId)||[]:[],cv=ix.isButton()?(cats.find(c=>btnVal&&String(c.value)===btnVal)||cats[Number(btnIdx)])?.value:ix.values[0],/* the category by its own code: its place in the list may have changed since */cat=cats.find(c=>c.value===cv)||cats[0];
            const full=ticketsFull(ix,ss,lang,db);if(full)return ix.reply({content:full, flags: 64}).catch(()=>{});
            if(!ss?.ticketCategory)return ix.reply({content:answer('clock',ix,'notReady',lang), flags: 64}).catch(()=>{});
            
            const desc = String(cat.desc || '').replace(/\s+/g, ' ').trim();
            const form = new ModalBuilder().setCustomId(`ticket_modal_create_${cat.value}`).setTitle((t('ticket.intake_title', lang, { cat: cat.label }) || `New Ticket: ${cat.label}`).substring(0, 45));
            if (desc) form.addTextDisplayComponents(new TextDisplayBuilder().setContent(desc));   // what this category is for: the panel only shows its name
            form.addLabelComponents(new LabelBuilder().setLabel((t('ticket.intake_label', lang) || 'What do you need help with?').substring(0, 45)).setTextInputComponent(
                new TextInputBuilder().setCustomId('issue_desc').setStyle(TextInputStyle.Paragraph)
                    .setPlaceholder((t('ticket.intake_placeholder', lang) || 'Provide as much detail as possible...').substring(0, 100)).setRequired(true).setMaxLength(1000)));
            return await ix.showModal(form).catch((e) => console.error('[TIX MODAL]', e));
        }

        if (ix.isModalSubmit() && ix.customId.startsWith('ticket_modal_create_')) {
            const catValue = ix.customId.replace('ticket_modal_create_', '');
            const cats = getCats(ss);
            const cat = cats.find(c => c.value === catValue) || cats[0];
            const issueDesc = ix.fields.getTextInputValue('issue_desc');
            const g = ix.guild, u = ix.user;

            // asked again here: a form can stay open while another one is sent
            const full = ticketsFull(ix, ss, lang, db);
            if (full) return ix.reply({ content: full, flags: 64 }).catch(() => {});
            const who = `${g.id}:${u.id}`;
            opening.set(who, (opening.get(who) || 0) + 1);
            const opened = () => { const n = (opening.get(who) || 1) - 1; if (n > 0) opening.set(who, n); else opening.delete(who); };

            try {
                await ix.deferReply({ flags: 64 });
                let tc;
                try { tc = await createCh(g, u.id, u.username, cat, ss, client); } finally { opened(); }
                const n = counters.get(g.id) || 1;
                const td = { creatorId: u.id, creatorTag: u.tag, createdAt: Date.now(), claimedBy: null, category: `${cat.emoji} ${cat.label}`, categoryValue: cat.value, guildId: g.id, number: n, participants: [u.id], issueDesc };
                active.set(tc.id, td); saveTicket(db, tc.id, td); schedulePanelRefresh(client, g.id);
                await welcomeMsg(tc, u, cat, n, lang, false, ss, issueDesc);
                require('../lib/ticket-ai').firstReply(client, tc, td, lang).catch(() => {});
                logEvent(client, ss, g.id, 'evOpened', { number: n, user: `<@${u.id}>`, cat: `${cat.emoji} ${cat.label}` });
                resetACTimer(tc.id, client, ss);
                
                const _v2 = require('../lib/games/v2');
                const e = _v2.card(0x2ecc71, [
                    { text: t('ticket.modal_created_title', lang) || em('ic_ok', '✅') + ' **All set!**' },
                    { text: t('ticket.modal_created_desc', lang, { channel: `<#${tc.id}>` }) || `Your private support channel is ready: <#${tc.id}>.` }
                ]);
                await ix.editReply(e).catch(()=>{});
            } catch(err) {
                console.error('[TIX MODAL]', err.message);
                await ix.editReply({ content: answer('warn',ix,'createErr',lang) }).catch(()=>{});
            }
            return true;
        }

        if(!ix.isButton()||!ix.customId.startsWith('ticket_'))return false;
        const p=ix.customId.split('_'),act=p[1],cid=p[2],crid=p[3],uid=ix.user.id;
        let tk=active.get(cid); if(!tk&&db){tk=loadTicket(db,cid);if(tk)active.set(cid,tk);}
        if(tk&&ix.guildId!==tk.guildId)return ix.reply({content:answer('warn',ix,'wrong_server',lang),flags:1<<6}).catch(()=>{});
        const isC=uid===crid, isS=isStaff(ix.member,ss);
        if(act==='aisolved'||act==='aistaff') return require('../lib/ticket-ai').onButton(ix, act, cid, crid, client, ss, lang, isC, isS);

        if(act==='claim'){
            if(!isS)return ix.reply({content:answer('lock',ix,'staffOnlyClaim',lang),flags:1<<6}).catch(()=>{});
            if(!tk)return ix.reply({content:answer('warn',ix,'data_not_found',lang),flags:1<<6}).catch(()=>{});
            if(tk.claimedBy)return ix.reply({content:answer('claimed',ix,tk.claimedBy===uid?'alreadyYou':'already',lang,{staff:`<@${tk.claimedBy}>`}),flags:1<<6}).catch(()=>{});
            await ix.deferReply({flags:1<<6}).catch(()=>{});
            tk.claimedBy=uid; tk.claimedAt=Date.now(); if(db)saveTicket(db,cid,tk); require('../lib/ticket-ai').silence(client,cid);
            try{
                const msgs=await ix.channel.messages.fetch({limit:10});
                // the opening card (Components V2): a status line, and the Claim button turned off
                const card=msgs.find(m=>m.author.id===client.user.id&&isV2(m)&&JSON.stringify(m.components.map(c=>c.toJSON?.()??c)).includes('ticket_claim_'));
                if(card) await card.edit(claimedCard(card, uid, lang)).catch((e)=>console.error('[TICKET] claim status:', e.message));
                const wm=card?null:msgs.find(m=>m.author.id===client.user.id&&m.embeds?.[0]?.author?.name?.includes('TICKET'));
                if(wm&&wm.embeds[0]){
                    const ne=EmbedBuilder.from(wm.embeds[0]).spliceFields(3,1,{name:t('ticket.st', lang),value:`${t('ticket.claimed2', lang)}\n${t('ticket.claimed', lang)}: <@${uid}>`,inline:true});
                    await wm.edit(fit(wm, {embeds:[ne]})).catch(()=>{});
                }
            }catch(e){}
            await ix.channel.send(takenCard(ix, tk, db, pickLang(client, ix.guildId, null, tk.creatorId))).catch((e) => console.error('[TICKET] claim message:', e.message));
            logEvent(client, ss, ix.guildId, 'evClaimed', { number: tk?.number || '?', staff: `<@${uid}>` });
            await ix.editReply({content:answer('round_ok',ix,'claimed_generic',lang)}).catch(()=>{});
            resetACTimer(cid,client,ss);
            return true;
        }

        if(act==='close'){
            if(!isC&&!isS)return ix.reply({content:answer('lock',ix,'noPerm',lang),flags:1<<6}).catch(()=>{});
            await ix.deferReply({flags:1<<6}).catch(()=>{});
            const e=new EmbedBuilder().setColor('#e74c3c').setTitle(t('ticket.closeQ', lang)).setDescription(t('ticket.closeD', lang));
            const r=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ticket_confirmclose_${cid}_${crid}_${uid}`).setLabel(t('ticket.closeY', lang)).setStyle(ButtonStyle.Danger).setEmoji(icon('ok')),new ButtonBuilder().setCustomId(`ticket_cancelclose_${cid}_${crid}`).setLabel(t('ticket.closeN', lang)).setStyle(ButtonStyle.Secondary).setEmoji(icon('no')));
            await ix.editReply(toV2({embeds:[e],components:[r]})).catch(()=>{});
            return true;
        }

        if(act==='confirmclose'){
            const cl=p[4]||uid;
            await ix.update(fit(ix.message, {content:t('ticket.closing', lang),embeds:[],components:[]})).catch(()=>{});
            const ch=ix.channel;
            const txr = tk ? await saveTx(ch,tk,cl,client,ss) : null;
            await ch.send(t('ticket.closedBy', lang, {user: cl})).catch(()=>{});
            active.delete(cid);
            if(db) delTicket(db,cid,cl);
            schedulePanelRefresh(client, ix.guildId);
            if(tk) logEvent(client,ss,ix.guildId,'evClosed',{number:tk.number||'?',user:`<@${cl}>`});
            const ex=timers.get(cid);
            if(ex){if(ex.warn)clearTimeout(ex.warn);if(ex.close)clearTimeout(ex.close);timers.delete(cid);}
            
            try {
                const creator = await client.users.fetch(tk?.creatorId || crid).catch(()=>null);
                if (creator) {
                    const member = await ix.guild.members.fetch(creator.id).catch(() => null);
                    const isOwner = ix.guild.ownerId === creator.id;
                    const isStaff = member && (member.guild?.ownerId === member.id || member.permissions.has('ManageChannels'));   // has() already counts Administrator
                    
                    if (!isStaff || isOwner) {
                    const _v2 = require('../lib/games/v2');
                    // ticket_rate_<stars>_<guild>_<number>_<staff>_<category>: the log card names the ticket and who handled it
                    const staffId = tk?.claimedBy || cl;
                    const base = `${ix.guild?.id}_${tk?.number || 0}_${staffId || 0}`;
                    const rid = (n) => { const id = `ticket_rate_${n}_${base}${tk?.categoryValue ? `_${tk.categoryValue}` : ''}`; return id.length <= 100 ? id : `ticket_rate_${n}_${base}`; };
                    const ratingRow = new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(rid(1)).setLabel('1').setEmoji(icon('star')).setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder().setCustomId(rid(2)).setLabel('2').setEmoji(icon('star')).setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder().setCustomId(rid(3)).setLabel('3').setEmoji(icon('star')).setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder().setCustomId(rid(4)).setLabel('4').setEmoji(icon('star')).setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder().setCustomId(rid(5)).setLabel('5').setEmoji(icon('star')).setStyle(ButtonStyle.Success),
                    );
                    // their copy of the conversation (.txt, and the .html on Premium servers)
                    const txFiles = txr && txr.buffer ? [txr.html ? { attachment: txr.html, name: txr.htmlName } : { attachment: txr.buffer, name: txr.filename }] : [];   // one file for the member: the .html on Premium, else the .txt
                    const ratingCard = _v2.card(0x00f0ff, [
                        { text: `## ⭐ ${t('ticket.rating_closed', lang)}` },
                        { text: `${t('ticket.rating_how', lang)}\n*${t('ticket.rating_server', lang)} ${ix.guild?.name}*` },
                        ...(txFiles.length ? [{ rule: true }, { text: `-# ${t('ticket.rating_tx', lang)}` }, ...txFiles.map((f) => ({ file: `attachment://${f.name}` }))] : []),
                        { rule: true },
                        { row: ratingRow }
                    ]);
                    await creator.send(txFiles.length ? { ...ratingCard, files: txFiles } : ratingCard).catch(()=>{});
                    }
                }
            } catch(e) {}
            
            setTimeout(()=>ch.delete(`By ${ix.user.tag}`).catch(()=>{}),5000);
            return true;
        }

        if(act==='cancelclose'){await ix.deleteReply().catch(()=>{});return true;}

        if(act==='transcript'){if(!isC&&!isS)return ix.reply({content:answer('lock',ix,'noPerm',lang),flags:1<<6}).catch(()=>{});await ix.deferReply({flags:1<<6});const ch=ix.channel;if(!tk)return ix.editReply({content:answer('warn',ix,'data_not_found',lang)}).catch(()=>{});const hasHuman=[...(await ch.messages.fetch({limit:50}).catch(()=>new Map())).values()].some(m=>!m.author?.bot);if(!hasHuman)return ix.editReply({content:t('ticket.txEmpty', lang)}).catch(()=>{});const lastTx=txCooldown.get(cid)||0;if(!isS&&Date.now()-lastTx<5*60000)return ix.editReply({content:t('ticket.txRecent', lang, {min:Math.max(1,Math.round((Date.now()-lastTx)/60000))})}).catch(()=>{});if(txCooldown.size>2000)txCooldown.clear();txCooldown.set(cid,Date.now());const r=await saveTx(ch,tk,null,client,ss,'saved',uid);if(r&&r.buffer)await ix.editReply({content:t('ticket.txSaved', lang),files:isS?[{attachment:r.buffer,name:r.filename},...(r.html?[{attachment:r.html,name:r.htmlName}]:[])]:[r.html?{attachment:r.html,name:r.htmlName}:{attachment:r.buffer,name:r.filename}]}).catch(()=>{});else await ix.editReply({content:answer('warn',ix,'txFailed',lang)}).catch(()=>{});return true;}

        if(act==='rate'){
            const stars = Math.min(5, Math.max(1, parseInt(p[2]) || 1));
            const gid = p[3];
            const number = p[4] && p[4] !== '0' ? p[4] : null;          // older rating messages carry neither
            const staff = /^\d{15,25}$/.test(p[5] || '') ? p[5] : null;
            const catValue = p.slice(6).join('_') || null;
            const starEmoji = '⭐'.repeat(stars);
            await ix.update(fit(ix.message, { 
                embeds: [new EmbedBuilder().setColor(0x2ecc71)
                    .setDescription(t('ticket.rating_thanks', lang, {stars: starEmoji}))],
                components: [] 
            })).catch(()=>{});
            // /ticket leaderboard and /ticket stats read the ratings from here
            try {
                const seen = number ? db?.prepare('SELECT 1 FROM ticket_ratings WHERE guild_id = ? AND ticket_id = ? AND rater_id = ?').get(gid, String(number), ix.user.id) : null;
                if (db && !seen) db.prepare('INSERT INTO ticket_ratings (guild_id, ticket_id, staff_id, rater_id, stars) VALUES (?, ?, ?, ?, ?)').run(gid, number ? String(number) : null, staff, ix.user.id, stars);
            } catch(e) { console.error('[TICKET] rating save:', e.message); }
            try {
                const ss2 = effectiveSettings(client.getServerSettings?.(gid) || {}, gid);
                const txCh = ss2?.ticketTranscriptChannel;
                if (txCh) {
                    const logCh = await client.channels.fetch(txCh).catch(()=>null);
                    if (logCh) {
                        const cat = catValue ? getCats(ss2).find((c) => c.value === catValue) : null;
                        const logLang = pickLang(client, gid, null) || 'en';
                        await safeSend('ticket-log', logCh, ratingLogCard({ stars, rater: ix.user.id, number, staff, category: cat ? `${cat.emoji} ${cat.label}` : null, lang: logLang, where: logCh }), { guild: logCh.guild });
                    }
                }
            } catch(e) {}
            return true;
        }

        return false;
    },

    setupTicketDB, loadAllTicketsFromDB, onMessageActivity, postPanel,
    _cards: { ticketLogCard, ratingLogCard, openFor, liveConfig, statsCard }
};
