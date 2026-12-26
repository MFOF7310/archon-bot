'use strict';
// START-UP DM: the message ARCHON sends its owner after a restart. It answers one question: is there something to do?
//   send(client, db)               → builds and sends the card
//   noteStop(db, signal, reason)   → called while ARCHON shuts down, so the next start knows why it stopped
const { execFileSync } = require('child_process');
const path = require('path');
const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const ROOT = path.join(__dirname, '..');
const WINDOW = 30 * 60000;   // restarts closer than this share one message
const RED = 0xe24b4a;
const em = (k, fb) => { try { return require('../config/emojis')[k] || fb; } catch { return fb; } };
const git = (...args) => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function getMeta(db, k) { try { return db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(k)?.value ?? null; } catch { return null; } }
function setMeta(db, k, v) { try { db.prepare('INSERT OR REPLACE INTO bot_meta (key, value) VALUES (?, ?)').run(k, String(v)); } catch { /* the DM matters more */ } }

// ── Why ARCHON stopped ──
// SIGINT and SIGTERM are a stop somebody asked for (a deploy, pm2 restart). Anything else is a crash.
function noteStop(db, signal, reason) {
    const asked = signal === 'SIGINT' || signal === 'SIGTERM';
    setMeta(db, 'last_stop', asked ? 'asked' : `crash:${String(reason || signal).split('\n')[0].slice(0, 200)}`);
}

// ── Does the AI really answer? This reads the key's status at OpenRouter: free, no message is generated ──
async function checkAI() {
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) return { problem: 'OPENROUTER_API_KEY is missing from the .env' };
    try {
        const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
        if (r.status === 401 || r.status === 403) return { problem: 'OpenRouter refuses the key' };
        if (!r.ok) return { unsure: true };
        const left = (await r.json())?.data?.limit_remaining;
        return typeof left === 'number' && left <= 0 ? { problem: 'The key has reached its spending limit' } : { ok: true };
    } catch { return { unsure: true }; }   // no answer in 5 seconds: not proof that the AI is down
}

// ── What was pushed since the last message ──
function changesSince(from) {
    // only a real commit hash is accepted (the value comes from the database)
    if (!/^[0-9a-f]{40}$/.test(String(from || ''))) return [];
    try { return git('log', '--no-merges', '--format=%s', `${from}..HEAD`).split('\n').filter(Boolean); }
    catch { return []; }   // the old commit is gone
}
// "feat(welcome): a drawn banner" → { title: 'New in welcome', text: 'A drawn banner' }
function readable(line) {
    const m = /^(\w+)(?:\(([^)]+)\))?!?:\s*(.+)$/.exec(line);
    const [type, scope, rest] = m ? [m[1], m[2], m[3]] : ['', '', line];
    const [icon, word] = type === 'feat' ? [em('ic_new', '✨'), 'New'] : type === 'fix' ? [em('ic_tool', '🔧'), 'Fixed'] : [em('ic_refresh', '🔄'), 'Changed'];
    let text = rest.split(/;\s|\s\(/)[0];
    if (text.length > 110) text = text.slice(0, 110).replace(/\s+\S*$/, '') + '…';
    return { title: `${icon} **${word}${scope ? ` in ${scope}` : ''}**`, text: cap(text) };
}
function changeList(lines, max = 6) {
    const groups = new Map();
    for (const { title, text } of lines.slice(0, max).map(readable)) groups.set(title, [...(groups.get(title) || []), text]);
    const out = [...groups].map(([title, texts]) => `${title}\n${texts.join('\n')}`);
    if (lines.length > max) out.push(`-# and ${lines.length - max} more`);
    return out.join('\n');
}
function repoUrl() {
    try { return String(require('../package.json').repository.url).replace(/^git\+/, '').replace(/\.git$/, ''); } catch { return null; }
}

async function send(client, db) {
    const owner = await client.users.fetch(process.env.OWNER_ID).catch(() => null);
    if (!owner) return;
    const now = Date.now();
    let head = null;
    try { head = git('rev-parse', 'HEAD'); } catch { /* not a git checkout */ }

    // ── Real checks ──
    const problems = [], running = ['Discord'];
    const check = (name, ok, icon, title, text) => (ok ? running.push(name) : problems.push(`${icon} **${title}**\n${text}`));
    let dbOk = true;
    try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
    check('database', dbOk, em('ic_database', '💿'), 'The database does not answer', 'Levels, credits and settings cannot be read');
    const ai = await checkAI();
    if (!ai.unsure) check('AI', ai.ok, em('ai_assistant', '🤖'), 'The AI cannot answer', ai.problem);
    if (client.telegramBridge?.status?.()?.configured) check('Telegram', client.telegramBridge.enabled, em('ic_telegram', '✈️'), 'Telegram did not start', 'It is set up, but the bridge is off');
    const failed = (client.failedPlugins || []).map((f) => String(f.file).replace(/\.js$/, ''));
    check('plugins', !failed.length, em('ic_plug_off', '🔌'), `${failed.length} plugin${failed.length === 1 ? '' : 's'} did not load`, failed.slice(0, 6).join(', ') + (failed.length > 6 ? '…' : ''));

    // ── Why it stopped. Still "running" here means it had no time to say goodbye: killed, out of memory, power cut ──
    const stop = getMeta(db, 'last_stop');
    const crash = stop?.startsWith('crash:') ? stop.slice(6).replace(/`/g, "'") : null;
    const cut = stop === 'running';
    const bad = problems.length > 0 || !!crash || cut;

    // ── Restarts close together edit the same message. Bad news is always a new one: an edit sends no notification ──
    const lastId = getMeta(db, 'boot_dm_id'), lastAt = Number(getMeta(db, 'boot_dm_at')) || 0, last = getMeta(db, 'boot_dm_commit');
    const recent = !bad && !!lastId && now - lastAt < WINDOW;
    const from = (recent && getMeta(db, 'boot_dm_from')) || last;
    const count = recent ? (Number(getMeta(db, 'boot_dm_count')) || 1) + 1 : 1;
    const changes = changesSince(from);
    const servers = client.guilds.cache.size;
    const before = getMeta(db, recent ? 'boot_dm_servers_from' : 'boot_dm_servers');
    const diff = before === null ? 0 : servers - Number(before);

    // ── The card: a coloured side bar only when something is wrong ──
    const c = new ContainerBuilder();
    if (bad) c.setAccentColor(RED);
    const say = (text) => c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    const rule = () => c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    const title = problems.length ? `${em('ic_warn', '⚠️')} ARCHON needs you`
        : crash ? `${em('ic_warn', '⚠️')} ARCHON crashed and came back`
        : cut ? `${em('ic_warn', '⚠️')} ARCHON was cut off and came back`
        : changes.length ? `${em('ic_rocket', '🚀')} Update is live`
        : `${em('ic_refresh', '🔄')} ARCHON restarted`;
    say(`## ${title}\n-# v${client.version} · <t:${Math.floor(now / 1000)}:R>${count > 1 ? ` · ${count} restarts in 30 minutes` : ''}`);
    rule();
    if (problems.length) say(problems.join('\n'));
    if (crash) say(`**What stopped it**\n\`${crash}\``);
    if (cut) say('**It stopped without a word**\nThe server may have rebooted or run out of memory');
    if (bad) say('-# Details: pm2 logs Architect-CG223');
    if (changes.length) say(changeList(changes));
    else if (!bad) say('No new code. Somebody asked for this restart.');
    rule();

    const ping = client.ws?.ping > 0 ? ` · ${Math.round(client.ws.ping)} ms` : '';
    const list = running.length > 1 ? `${running.slice(0, -1).join(', ')} and ${running.at(-1)} are running` : 'Discord is running';
    const state = problems.length || ai.unsure ? list : 'Everything is running';
    const growth = diff ? `, ${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than last time` : '';
    say(`${state}\n-# ${servers} servers${growth}${ping}${ai.unsure ? '\n-# OpenRouter did not answer, so the AI was not checked' : ''}`);

    const link = (label, url, emoji) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url).setEmoji(emoji);
    const row = new ActionRowBuilder().addComponents(link('Dashboard', 'https://archon223.com', em('globe', '🌐')));
    const repo = repoUrl();
    if (changes.length && repo) row.addComponents(link('Code', changes.length === 1 ? `${repo}/commit/${head}` : `${repo}/compare/${from}...${head}`, em('ic_code', '💻')));
    c.addActionRowComponents(row);

    let sent = null;
    if (recent) {
        try { const dm = await owner.createDM(); const m = await dm.messages.fetch(lastId); sent = await m.edit({ components: [c] }); } catch { sent = null; }
    }
    if (!sent) sent = await owner.send({ components: [c], flags: MessageFlags.IsComponentsV2 });
    const edited = sent.id === lastId;
    setMeta(db, 'last_stop', 'running');
    setMeta(db, 'boot_dm_id', sent.id);
    setMeta(db, 'boot_dm_at', edited ? lastAt : now);   // the 30 minutes start with the first restart
    setMeta(db, 'boot_dm_count', edited ? count : 1);
    setMeta(db, 'boot_dm_servers', servers);
    if (!edited) setMeta(db, 'boot_dm_servers_from', before ?? servers);
    if (from) setMeta(db, 'boot_dm_from', from);
    if (head) setMeta(db, 'boot_dm_commit', head);
    console.log(`[DM] Boot DM ${edited ? 'updated' : 'sent'} for ${owner.tag}`);
}

module.exports = { send, noteStop };
