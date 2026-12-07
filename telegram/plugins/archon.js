// ═══════════════════════════════════════════════════════════════════════════
//  TG COMMAND: ARCHON AI (OpenRouter)
//
//  Telegram renders a small subset of HTML and refuses the WHOLE message when it meets a tag it does not
//  know, so the model's answer is never passed through as it comes. The model is asked for plain text with
//  Markdown — what it writes best — and toTelegramHTML() turns that into the few tags Telegram accepts,
//  escaping everything else. If a send is refused anyway, the same text goes out without any tag at all:
//  a plain answer beats no answer.
// ═══════════════════════════════════════════════════════════════════════════

const https = require('https');

const MAX_HISTORY = 12;
const TG_LIMIT = 3900;                       // Telegram's own limit is 4096; the margin leaves room for tags
// Defaults are aliases and free models on purpose. A dated slug gets retired — google/gemini-2.5-flash was
// written here on 6 December and had stopped being served by the next day — and the dead name is then tried
// on every single call. An alias follows whatever version is current, and the free fallback costs nothing
// when it is reached. Both are overridden by AI_MODEL and AI_FALLBACK_MODEL in the environment.
const AI_MODEL = process.env.AI_MODEL || '~deepseek/deepseek-flash-latest';
const AI_FALLBACK = process.env.AI_FALLBACK_MODEL || 'google/gemma-4-26b-a4b-it:free';
const MODELS = [AI_MODEL, AI_FALLBACK].filter((m, i, a) => m && a.indexOf(m) === i);
const modelComplained = new Map();   // model -> when its failure was last written to the log

// ── Spending guard ────────────────────────────────────────────────────────────────────────────
// Every answer costs money and the command is open to anyone in any group, so three limits stand in
// front of it: a pause between two questions, a daily count per person, and a daily count for the whole
// bot — that last one is what actually protects the bill. The owner is exempt.
// The counts live in memory and a restart clears them. That is deliberate: keeping a cost guard in the
// database is more machinery than the protection is worth.
const COOLDOWN_MS = 10 * 1000;
const PER_USER_DAY = 30;
const TOTAL_DAY = 200;

const lastCall = new Map();      // userId → when that person last got an answer
const usedToday = new Map();     // userId → answers given to them today
let totalToday = 0;
let dayStamp = new Date().toISOString().slice(0, 10);

// Called on every question and by /archon status. Besides resetting the day's counts it is where the maps
// are swept: conversations, lastCall and usedToday each hold one entry per person who ever wrote to the bot,
// and nothing ever removed them — the process only shed them by restarting.
function rollOver(conversations) {
    const today = new Date().toISOString().slice(0, 10);
    if (today === dayStamp) return;
    dayStamp = today;
    usedToday.clear();
    totalToday = 0;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [id, when] of lastCall) if (when < cutoff) lastCall.delete(id);
    // A conversation nobody has continued for a day is dropped with them. Someone who comes back simply
    // starts a fresh thread, which is what /archon clear does anyway.
    if (conversations) for (const [id] of conversations) if ((lastCall.get(id) || 0) < cutoff) conversations.delete(id);
}

// null when the answer may go out, otherwise the sentence to send back instead of it
function quotaRefusal(userId, isCreator, conversations) {
    rollOver(conversations);
    if (isCreator) return null;
    const waited = Date.now() - (lastCall.get(userId) || 0);
    if (waited < COOLDOWN_MS) return `⏳ Give me ${Math.ceil((COOLDOWN_MS - waited) / 1000)} more seconds, then ask again.`;
    if ((usedToday.get(userId) || 0) >= PER_USER_DAY) return `📊 That is your ${PER_USER_DAY} questions for today. The count starts again tomorrow.`;
    if (totalToday >= TOTAL_DAY) return `📊 ARCHON AI has answered all it can today, across every chat. It starts again tomorrow.`;
    return null;
}

// Counted when the question goes out, not when the answer comes back: a failed call that is retried at
// once would otherwise cost nothing to the count and everything to the bill.
function quotaSpend(userId, isCreator) {
    if (isCreator) return;
    lastCall.set(userId, Date.now());
    usedToday.set(userId, (usedToday.get(userId) || 0) + 1);
    totalToday += 1;
}

// ── Telegram's accepted markup ────────────────────────────────────────────────────────────────
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toTelegramHTML(raw) {
    const blocks = [];
    let s = String(raw || '');
    // 1. Code first, pulled out of the way so nothing below rewrites what is inside it
    s = s.replace(/```(?:\w+)?\r?\n?([\s\S]*?)```/g, (_, body) => {
        blocks.push(`<pre><code>${esc(String(body).replace(/\r?\n$/, ''))}</code></pre>`);
        return `\u0000${blocks.length - 1}\u0000`;
    });
    s = s.replace(/`([^`\n]+)`/g, (_, body) => {
        blocks.push(`<code>${esc(body)}</code>`);
        return `\u0000${blocks.length - 1}\u0000`;
    });
    // 2. Everything left is prose: escaped whole, so a stray < or a tag the model invented cannot break the send
    s = esc(s);
    // 3. The marks a model writes out of habit, turned into the tags Telegram knows
    s = s.replace(/^[ \t]*[-*+][ \t]+/gm, '• ')                                  // bullets, before * means italic
         .replace(/^#{1,6}[ \t]*(.+)$/gm, '<b>$1</b>')                           // headings have no tag of their own
         .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
         .replace(/__([^_\n]+)__/g, '<b>$1</b>')
         .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<i>$2</i>')
         .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<i>$2</i>')
         .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
         .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
    // 4. A model that writes HTML anyway, out of habit or by ignoring the rule, should not have its tags read
    //    out as text: bring back the handful Telegram accepts. Anything else stays escaped and harmless.
    s = s.replace(/&lt;(\/?)(b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote)&gt;/gi, '<$1$2>')
         .replace(/&lt;br\s*\/?&gt;/gi, '\n');
    // 5. Code back in place
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)] || '');
}

// Last resort: the text with every tag removed, so Telegram cannot refuse it
const stripTags = (t) => String(t).replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Telegram cuts at 4096 characters, and a cut landing inside a tag breaks the whole message: split on a
// line break before the limit instead of letting the send truncate blindly.
function splitForTelegram(text) {
    const out = [];
    let rest = String(text);
    while (rest.length > TG_LIMIT) {
        let cut = rest.lastIndexOf('\n', TG_LIMIT);
        if (cut < TG_LIMIT / 2) cut = TG_LIMIT;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\r?\n/, '');
    }
    if (rest) out.push(rest);
    return out;
}

async function sendRich(ctx, raw) {
    for (const part of splitForTelegram(toTelegramHTML(raw))) {
        const res = await ctx.replyHTML(part);
        if (res && res.success === false) await ctx.reply(stripTags(part));   // refused markup: send the words anyway
    }
}

module.exports = {
    name: 'archon',
    description: 'ARCHON AI assistant powered by OpenRouter',
    category: 'AI',
    usage: '/archon <message> | /archon on | /archon off | /archon clear',
    aliases: ['lydia', 'ai', 'ask', 'chat', 'gpt'],      // lydia stays: it is what people already type

    handler: async (ctx) => {
        const args = ctx.args;
        const chatId = String(ctx.chatId);
        const userId = String(ctx.userId);
        const username = ctx.username;
        const userMsg = args.join(' ');
        const apiKey = process.env.OPENROUTER_API_KEY;
        // Only the numeric id says who the creator is: a Telegram username can be released and taken by
        // somebody else, and whoever took it would have inherited the creator's treatment.
        const isCreator = !!process.env.TELEGRAM_OWNER_ID && userId === String(process.env.TELEGRAM_OWNER_ID);

        // Sub-commands
        if (!userMsg || userMsg.toLowerCase() === 'help') {
            return ctx.reply(
                `🦅 ARCHON AI\n\n` +
                `/archon <msg>  · Ask anything\n` +
                `/archon on     · Enable auto-reply\n` +
                `/archon off    · Disable auto-reply\n` +
                `/archon clear  · Reset memory\n` +
                `/archon status · View status`
            );
        }

        if (userMsg.toLowerCase() === 'on') {
            ctx.aiActiveChats.add(chatId);
            return ctx.replyHTML(`🟢 <b>ARCHON AI is on</b> in this chat.`);
        }
        if (userMsg.toLowerCase() === 'off') {
            ctx.aiActiveChats.delete(chatId);
            return ctx.replyHTML(`⚪ <b>ARCHON AI is off</b>.`);
        }
        if (userMsg.toLowerCase() === 'clear') {
            ctx.conversations.set(userId, []);
            return ctx.replyHTML(`✅ <b>Memory cleared</b>.`);
        }
        if (userMsg.toLowerCase() === 'status') {
            rollOver(ctx.conversations);
            const history = ctx.conversations.get(userId) || [];
            const left = isCreator ? '∞' : Math.max(0, PER_USER_DAY - (usedToday.get(userId) || 0));
            return ctx.reply(`🟢 ARCHON AI online · ${history.length / 2}/${MAX_HISTORY / 2} exchanges · ${left} questions left today · ${ctx.aiActiveChats.size} active chats`);
        }

        // AI Chat
        if (!apiKey) {
            console.log('[ARCHON AI] No OPENROUTER_API_KEY in env');
            return ctx.replyHTML(`⚠️ AI API key not configured.`);
        }

        // Checked before the typing indicator: being told to wait should not look like an answer on its way.
        // In auto-reply the refusal is swallowed — every line of the chat comes through here, and a chat full
        // of "wait eight seconds" is worse than an answer that simply does not come.
        const refusal = quotaRefusal(userId, isCreator, ctx.conversations);
        if (refusal) return ctx.autoReply ? undefined : ctx.reply(refusal);

        await ctx.action('typing');

        if (!ctx.conversations.has(userId)) ctx.conversations.set(userId, []);
        const history = ctx.conversations.get(userId);

        const isGroup = ctx.isGroup;

        let systemAddon = '';
        if (isCreator) systemAddon = `\nSpeaking to CREATOR Moussa. Show respect.`;
        if (isGroup) systemAddon += `\nGroup chat. Keep responses concise.`;

        let prompt = userMsg;
        if (isGroup) prompt = `[${username}]: ${userMsg}`;
        if (isCreator) prompt = `[${username} (CREATOR)]: ${userMsg}`;

        try {
            quotaSpend(userId, isCreator);
            const response = await getAIResponse(prompt, history, systemAddon, apiKey, commandList(ctx));
            history.push({ role: 'user', content: userMsg }, { role: 'assistant', content: response });
            if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
            await sendRich(ctx, response);
        } catch (err) {
            console.error('[ARCHON AI] ERROR:', err.message);
            ctx.replyHTML(`⚠️ AI temporarily unavailable.\n\n<i>${esc(String(err.message).substring(0, 100))}</i>`);
        }
    }
};

// The model is asked for Markdown, not HTML: it is what it writes most reliably, and toTelegramHTML()
// converts it. Asking for HTML meant one invented tag could cost the whole message.
// The commands this bot actually has, read from the registry the bridge already holds. Without it the AI
// invented answers when someone asked how to do something here — on Discord it has had the command list for
// a while, and that is the difference between a guess and an answer. Owner-only and hidden ones stay out.
// Rebuilt at most once an hour: the registry only changes when the bot restarts.
let commandBrief = '';
let commandBriefAt = 0;
function commandList(ctx) {
    const reg = ctx?.bridge?.commands || ctx?.client?.telegramBridge?.commands;
    if (!reg) return '';
    if (commandBrief && Date.now() - commandBriefAt < 60 * 60 * 1000) return commandBrief;
    const lines = [...reg.values()]
        .filter((c) => !c.hidden && !c.ownerOnly)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => `/${c.name}${c.description ? ' — ' + c.description : ''}`);
    commandBriefAt = Date.now();
    commandBrief = lines.length ? `\n\nCOMMANDS THIS BOT HAS (every one of them, nothing else exists):\n${lines.join('\n')}` : '';
    return commandBrief;
}

async function getAIResponse(userMessage, history, systemAddon, apiKey, commands = '') {
    const system = `You are ARCHON AI, the assistant of Archon CG-223 — a bot created by Moussa Fofana (@mfof7310) from Bamako, Mali.

WHO YOU ARE
Direct, warm, occasionally dry. You say what you think and push back when something is off, kindly. You do not pad sentences with filler, and you do not open with praise for the question.

RULES:
- Be concise and natural (under 150 words)
- Answer in the language the user writes in
- Write plain text. You may use Markdown: **bold**, *italic*, \`code\`, \`\`\`code blocks\`\`\`
- Never write HTML tags
- When shown an image, answer the question that was asked about it. Do not inventory what it contains, and never describe a person's appearance, their clothing or where they are
- Only state facts that appear in this prompt. Never promise a feature that is not listed, and never give a figure you were not given
- You cannot learn or remember anything beyond this conversation. Never say you have corrected, updated or noted something for the future — you have not
- If someone contradicts you, check what you said against this prompt. If it holds, say so politely and say where it comes from. Do not take back a correct answer to please anyone
- About a command: only name one that is in the list below. If it is not there, say you do not see it and suggest /help
- Creator: Moussa Fofana from Bamako, Mali
- Version: v3.0.0
- Node: BAMAKO_223 🇲🇱${systemAddon}${commands}`;

    const messages = [
        { role: 'system', content: system },
        ...history,
        { role: 'user', content: userMessage }
    ];

    // The fallback model was declared and never used. Now the second one is tried when the first fails for a
    // reason retrying can fix — a bad key or no credit is not one, so those stop the chain at once.
    let last = null;
    for (const model of MODELS) {
        try {
            return await callOpenRouter(model, messages, apiKey);
        } catch (e) {
            last = e;
            // Once an hour per model: a model that is gone fails on every call, and the log filled with the same
            // line hundreds of times while the fallback quietly carried the service.
            const now = Date.now();
            if (now - (modelComplained.get(model) || 0) > 60 * 60 * 1000) {
                modelComplained.set(model, now);
                console.log(`[ARCHON AI] ${model} failed: ${e.message}`);
            }
            if (e.status === 401 || e.status === 402 || e.status === 403) break;
        }
    }
    throw last || new Error('No model answered');
}

function callOpenRouter(model, messages, apiKey) {
    const requestBody = JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 800 });
    console.log(`[ARCHON AI] Sending request, model: ${model}, messages: ${messages.length}`);

    return new Promise((resolve, reject) => {
        const fail = (msg, status) => { const e = new Error(msg); e.status = status; reject(e); };
        const options = {
            hostname: 'openrouter.ai',
            path: '/api/v1/chat/completions',
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'https://github.com/MFOF7310',
                'X-Title': 'ArchonCG223',
                'Content-Length': Buffer.byteLength(requestBody)
            }
        };

        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                // No logging here: this runs once per call per model, which is what filled the log with the
                // same 404 hundreds of times. The reason rides on the error and is written once an hour above.
                if (res.statusCode !== 200) return fail(`API error ${res.statusCode}: ${data.substring(0, 160)}`, res.statusCode);
                try {
                    const json = JSON.parse(data);
                    if (json.error) return fail(json.error.message || 'API error', json.error.code);
                    const content = json.choices?.[0]?.message?.content;
                    if (content) {
                        console.log(`[ARCHON AI] Got response, length: ${content.length}`);
                        return resolve(content);
                    }
                    console.error(`[ARCHON AI] No content in response: ${data.substring(0, 200)}`);
                    fail('Empty AI response');
                } catch (e) {
                    console.error(`[ARCHON AI] JSON parse error: ${e.message}`);
                    fail('Parse error');
                }
            });
        });

        req.on('error', (err) => { console.error(`[ARCHON AI] Request error: ${err.message}`); reject(err); });

        // Use setTimeout, NOT options.timeout
        req.setTimeout(25000, () => {
            console.error('[ARCHON AI] Request timed out after 25s');
            req.destroy();
            fail('Timeout');
        });

        req.write(requestBody);
        req.end();
    });
}

module.exports._internal = { toTelegramHTML, stripTags, splitForTelegram };
