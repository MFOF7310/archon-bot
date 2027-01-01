'use strict';
// Plays whole giveaways on a pretend Discord and kills ARCHON at every step, to check that nothing is lost.
//   npm run check              ALL OK, or the list of what broke (run it after changing a giveaway file, before a push)
//   npm run check -- --verbose also shows the messages people would read, and ARCHON's own logs
// Nothing real is touched: no connection to Discord, no token, and the database only lives in memory during the check.
// How it works: the code of ARCHON is the real one. Only what is around it is pretend: one channel, a few members, a
// button. boot() forgets everything ARCHON has in memory, as a restart does, but keeps the database and the messages.
process.env.MEMBER_LANG_DB = '/nowhere/member-lang.sqlite';   // lib/member-lang.js would open the real database otherwise

const path = require('path');
const ROOT = path.join(__dirname, '..');
const lib = (name) => require(path.join(ROOT, 'lib', name));
const VERBOSE = process.argv.includes('--verbose');
const print = console.log;
if (!VERBOSE) console.log = console.warn = console.error = () => {};
const show = (text) => { if (VERBOSE) print('       ' + String(text).replace(/\n/g, '\n       ')); };

// ── The clock: checks jump 48 hours ahead without waiting ──
const HOUR = 3600e3, realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

// ── The database, in memory ──
const db = new (require('better-sqlite3'))(':memory:');

// ── The pretend Discord ──
let world;
const newWorld = () => ({ posts: new Map(), dms: [], count: 0, left: new Set(), closed: new Set(), stuck: null, noChannel: false, refuse: false, down: false, lang: 'en' });
const NEVER = new Promise(() => {});                       // an answer that never comes: ARCHON was killed while waiting
const failure = (code) => Object.assign(new Error('Discord error ' + code), { code });
// All the text of a message: what is written on the card and on its buttons
function textOf(payload) {
    const out = [payload.content || ''];
    const walk = (x) => {
        if (Array.isArray(x)) return x.forEach(walk);
        if (!x || typeof x !== 'object') return;
        for (const [k, v] of Object.entries(x)) if (typeof v === 'string' && (k === 'content' || k === 'label')) out.push(v); else walk(v);
    };
    walk(JSON.parse(JSON.stringify(payload.components || [])));
    return out.filter(Boolean).join('\n');
}

let tick, onInteraction, command, current;
function boot() {
    for (const file of Object.keys(require.cache)) {
        if (file.startsWith(ROOT + path.sep) && !file.includes('node_modules') && file !== __filename) delete require.cache[file];
    }
    const canPost = lib('canPost'), problems = lib('postProblems'), banner = lib('giveaway-banner');
    canPost.diagnose = () => ({ ok: !world.refuse, reason: 'perms', missing: [] });
    problems.failed = problems.sent = () => null;
    banner.open = banner.ended = async () => Buffer.from('picture');   // drawing takes time and isn't what is checked here

    const message = (id) => ({ id, edit: async (p) => { world.posts.set(id, textOf(p)); } });
    const channel = {
        id: 'c', permissionsFor: () => ({ has: () => true }),
        send: async (p) => {
            if (world.stuck === 'before sending') return NEVER;
            const id = 'm' + (++world.count);
            world.posts.set(id, textOf(p));
            return world.stuck === 'after sending' ? NEVER : message(id);
        },
        messages: {
            fetch: async (id) => { if (world.stuck === 'card') return NEVER; if (!world.posts.has(id)) throw failure(10008); return message(id); },
            edit: async (id, p) => { world.posts.set(id, textOf(p)); },
        },
    };
    const guild = {
        id: '1', name: 'Test server', channels: { cache: { get: () => (world.noChannel ? undefined : channel) } },
        members: { me: {}, fetch: async (u) => { if (world.stuck === 'members') return NEVER; if (world.left.has(u)) throw failure(10007); return { id: u }; } },
    };
    channel.guild = guild;
    const user = (id) => ({
        id, username: 'user' + id, displayAvatarURL: () => 'https://example.com/a.png',
        send: async (p) => { if (world.stuck === 'private message') return NEVER; if (world.closed.has(id)) throw failure(50007); world.dms.push(id + ': ' + textOf(p)); return {}; },
    });
    const client = {
        isReady: () => true, on: (_, f) => { onInteraction = f; }, user: user('archon'),
        guilds: { cache: { get: () => (world.down ? undefined : guild) } }, channels: { fetch: async () => (world.noChannel ? null : channel) },
        users: { cache: new Map(), fetch: async (id) => user(id) },
        getServerSettings: () => ({ language: world.lang }), detectLanguage: () => world.lang, addCredits: (u, g, n) => { paid.push(u + ':' + n); },
    };
    const every = global.setInterval;                      // the 15-second check is run by hand, see run()
    global.setInterval = (f, ms, ...a) => (ms === 15000 ? (tick = f, 1) : every(f, ms, ...a));
    const giveaway = require(path.join(ROOT, 'plugins', 'giveaway'));
    giveaway.init(client, db);
    current = client;
    global.setInterval = every;
    world.stuck = null;
    command = async (sub) => {
        let answer = '';
        await giveaway.execute({
            guildId: '1', guild, channel, user: { id: 'host' }, member: { permissions: { has: () => true } }, options: { getSubcommand: () => sub, getString: () => 'g' },
            deferReply: async () => {}, reply: async (p) => { answer = p.content; }, editReply: async (p) => { answer = p.content; },
        }, client, db);
        return answer;
    };
}

// ── What the checks use ──
let paid = [], good = 0;
const broken = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = () => Promise.race([tick(), wait(150)]);       // one 15-second check; a stuck one is left behind, like a killed bot
const restart = async () => { boot(); await run(); };
function start({ people = ['A', 'B', 'C'], winners = 1, amount = 0 } = {}) {
    world = newWorld(); ahead = 0; paid = [];
    boot();
    for (const table of ['giveaways', 'giveaway_entries', 'giveaway_winners', 'giveaway_claims']) db.exec('DELETE FROM ' + table);
    world.posts.set('g', 'the gold card');
    db.prepare(`INSERT INTO giveaways (id, guild_id, channel_id, message_id, host_id, prize, amount, winners, end_timestamp, status, min_level, min_credits)
        VALUES ('G', '1', 'c', 'g', 'host', 'Nitro', ?, ?, ?, 'active', 0, 0)`).run(amount, winners, Date.now() - 1);
    for (const u of people) db.prepare("INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES ('G', ?)").run(u);
}
async function press(user, message, button = 'gw_claim_G') {
    let answer = '';
    await onInteraction({
        isButton: () => true, customId: button, guildId: '1', user: { id: user }, message: { id: message },
        reply: async (p) => { answer = textOf(p); }, update: async (p) => { answer = p.content || 'claimed'; world.posts.set(message, textOf(p)); },
    });
    return answer;
}
// /giveaway start on a server whose members have these levels: { level: how many }. The host and a bot are there too
async function setup(byLevel, { partial = false, lang = 'en' } = {}) {
    start(); world.lang = lang;
    db.exec('CREATE TABLE IF NOT EXISTS users (id TEXT, guild_id TEXT, level INTEGER, xp INTEGER, credits INTEGER); DELETE FROM users');
    const cache = new Map([['host', { id: 'host', user: { bot: false } }], ['bot', { id: 'bot', user: { bot: true } }]]);
    const add = db.prepare("INSERT INTO users VALUES (?, '1', 1, ?, 0)");   // the saved level lags behind: only the XP counts
    add.run('host', 1e6); add.run('gone', 1e6);                              // 'gone' left the server
    for (const [level, n] of Object.entries(byLevel)) for (let k = 0; k < n; k++) {
        const id = level + '-' + k;
        cache.set(id, { id, user: { bot: false } });
        if (level > 1) add.run(id, ((level - 1) * 10) ** 2);                 // a member who never wrote has no row
    }
    const guild = { id: '1', memberCount: cache.size + (partial ? 50 : 0), members: { cache, fetch: async () => cache }, channels: { cache: new Map() } };
    let card, answer = '', pressed;
    const put = async (p) => { card = p; };
    const say = async (p) => { answer = p.content; };
    const base = { user: { id: 'host', username: 'host' }, reply: say, update: put, followUp: say, deferUpdate: async () => {}, editReply: put };
    await require(path.join(ROOT, 'plugins', 'giveaway')).execute({
        ...base, guildId: '1', guild, channel: { id: 'c', permissionsFor: () => ({ has: () => true }) }, member: { permissions: { has: () => true } },
        options: { getSubcommand: () => 'start' }, deferReply: async () => {},
        fetchReply: async () => ({ createMessageComponentCollector: () => ({ on: (e, f) => { if (e === 'collect') pressed = f; }, stop: () => {} }) }),
    }, current, db);
    const press = (id, more = {}) => { answer = ''; return pressed({ ...base, id: 'x', customId: id, ...more }); };
    return {
        press, text: () => textOf(card), raw: () => JSON.stringify(card), card: () => card, answer: () => answer,
        form: (f) => press('gw_edit_all', { showModal: async () => {}, awaitModalSubmit: async () => ({ ...base, fields: { getTextInputValue: (k) => f[k], getField: () => null } }) }),
    };
}
const claims = () => db.prepare('SELECT * FROM giveaway_claims ORDER BY rowid').all();
const count = (state) => claims().filter((r) => r.state === state).length;
const winner = () => claims().find((r) => r.state === 'waiting')?.user_id;
const status = () => db.prepare('SELECT status FROM giveaways').get().status;
const buttons = () => [...world.posts.values()].filter((x) => x.includes('Claim my prize')).length;
const toHost = () => world.dms.filter((x) => x.startsWith('host:'));
const near = (ms, target) => Math.abs(ms - target) < 5000;
function check(name, passed) {
    if (passed) { good++; if (VERBOSE) print('  ok   ' + name); return; }
    broken.push(name);
    print('  FAIL ' + name);
    show(JSON.stringify({ claims: claims(), posts: [...world.posts], dms: world.dms }, null, 1));
}

(async () => {
    // the usual path
    start(); await run();
    const first = winner();
    show(world.posts.get('m1')); show(world.dms[0]);
    check('the winner is drawn, announced and told in private', first && buttons() === 1 && world.dms.length === 1 && world.posts.get('g').includes('Congratulations'));
    check('somebody else cannot claim', (await press('Z', 'm1')).includes('Only the winner'));
    check('the winner claims', (await press(first, 'm1')) === 'claimed' && count('claimed') === 1 && buttons() === 0);
    show(world.posts.get('m1')); show(toHost()[0]);
    check('the host is told once', toHost().length === 1 && claims()[0].host_told === 1);
    check('a second press changes nothing', (await press(first, 'm1')).includes('already'));
    ahead = 60 * HOUR; await run(); await restart();
    check('a claimed prize stays claimed, even after 60 hours and a restart', claims().length === 1 && count('claimed') === 1);
    check('/giveaway reroll is refused once claimed', (await command('reroll')).includes('already claimed'));

    // no answer
    start(); await run();
    const silent = winner();
    ahead = 47 * HOUR; await run();
    check('47 hours: nothing happens', claims().length === 1);
    ahead = 48 * HOUR + 1000; await run();
    check('48 hours: somebody else is drawn', count('late') === 1 && winner() !== silent && buttons() === 1);
    show(world.posts.get('m2'));
    check('the first winner is too late', (await press(silent, 'm1')).includes('Too late'));
    check('the new winner has 48 hours too', near(claims()[1].deadline, Date.now() + 48 * HOUR));
    check('the new winner claims', (await press(winner(), 'm2')) === 'claimed');

    start({ people: ['A'] }); await run(); ahead = 49 * HOUR; await run();
    check('nobody else to draw: the winner stays, with no time limit', winner() === 'A' && claims()[0].deadline === null && toHost().length === 1);
    ahead = 99 * HOUR; await run();
    check('  and the host is not told again and again', toHost().length === 1);
    check('  and the winner can still claim', (await press('A', 'm1')) === 'claimed');

    // ARCHON is killed
    for (const [step, name] of [['members', 'while choosing the winner'], ['card', 'while turning the card green'], ['before sending', 'just before the announcement']]) {
        start(); world.stuck = step; await run(); await restart();
        check('killed ' + name + ': the draw is finished after the restart', count('waiting') === 1 && claims()[0].message_id && buttons() === 1 && world.posts.get('g').includes('Congratulations'));
    }
    start(); world.stuck = 'after sending'; await run(); await restart();
    check('killed right after the announcement: said twice at worst, still one winner', count('waiting') === 1 && claims().length === 1);
    check('  and the first message works', (await press(winner(), 'm1')) === 'claimed');
    start(); await run(); world.stuck = 'private message';
    await Promise.race([press(winner(), 'm1'), wait(150)]);
    check('killed before telling the host', count('claimed') === 1 && claims()[0].host_told === 0);
    await restart();
    check('  the host is told after the restart', toHost().length === 1 && claims()[0].host_told === 1);
    start(); await run(); ahead = 48 * HOUR + 1000; world.stuck = 'members'; await run(); await restart();
    check('killed during the new draw: finished after the restart', claims().length === 2 && count('waiting') === 1 && buttons() === 1);
    start(); await run(); ahead = 72 * HOUR; await restart();
    check('ARCHON was off at the deadline: 6 more hours', claims().length === 1 && near(claims()[0].deadline, Date.now() + 6 * HOUR));
    ahead = 79 * HOUR; await run();
    check('  then somebody else is drawn', claims().length === 2);

    // Discord and people
    start(); await run(); ahead = 48 * HOUR + 1000;
    await Promise.all([run(), press(winner(), 'm1')]);
    check('pressed in the very second of the deadline: one prize, one winner', count('waiting') + count('claimed') === 1);
    start({ people: ['A', 'B', 'C', 'D'] }); world.left = new Set(['A', 'B', 'C']); await run();
    check('members who left are never drawn', winner() === 'D');
    start(); world.refuse = true; await run();
    check('ARCHON cannot write in the channel: the 48 hours do not start', !claims()[0].message_id && claims()[0].deadline === null);
    world.refuse = false; ahead = 11 * 60e3; await run();
    check('  and the winner is announced once it can', buttons() === 1);
    start(); world.noChannel = true; await run(); await run();
    check('the channel was deleted: the host is told, once', toHost().length === 1);
    start(); world.down = true; await run();
    check('Discord is down: the giveaway waits', status() === 'active');
    world.down = false; await run();
    check('  and is drawn when Discord is back', count('waiting') === 1);
    start(); await run(); world.closed.add('host'); await press(winner(), 'm1');
    check("the host's private messages are closed: told in the channel", [...world.posts.values()].some((x) => x.startsWith('<@host>')) && claims()[0].host_told === 1);

    // several winners, commands, credits
    start({ winners: 3, people: ['A', 'B', 'C', 'D'] }); await run(); await press(winner(), 'm1'); ahead = 49 * HOUR; await run();
    check('three winners, one claims, one person left: one is replaced, one stays', count('claimed') === 1 && count('late') === 1 && count('waiting') === 2);
    check('/giveaway reroll with nobody left says so', (await command('reroll')).includes('Nobody else'));
    start(); await run();
    const replaced = winner();
    check('/giveaway reroll replaces the winner', (await command('reroll')).includes('drawn') && winner() !== replaced && (await press(replaced, 'm1')).includes('Too late'));
    start(); db.exec("UPDATE giveaways SET status = 'ended'; INSERT INTO giveaway_winners VALUES ('G', 'A')"); await command('reroll');
    check('a giveaway drawn before the button existed can be drawn again', winner() && winner() !== 'A');
    start({ amount: 900, winners: 3 }); await run();
    check('credits are paid once, with no button', paid.length === 3 && !claims().length && buttons() === 0);
    await restart();
    check('  and not again after a restart', paid.length === 3);
    start(); await command('cancel'); await run();
    check('a cancelled giveaway is never drawn', status() === 'cancelled' && !claims().length);
    start({ people: [] }); await run();
    check('nobody entered: said in the channel', [...world.posts.values()].some((x) => x.includes('Nobody entered')));
    start();
    check('entering between the end and the draw is refused', (await press('Z', 'g', 'gw_enter_G')).includes('is over'));

    // the Enter button, while the giveaway runs
    db.exec('CREATE TABLE IF NOT EXISTS users (id TEXT, guild_id TEXT, level INTEGER, xp INTEGER, credits INTEGER)');
    const open = (level = 0) => { start(); db.exec('DELETE FROM users'); db.prepare('UPDATE giveaways SET end_timestamp = ?, min_level = ?').run(Date.now() + 48 * HOUR, level); };
    const tap = (u, what = 'enter') => press(u, 'e', `gw_${what}_G`);
    const isIn = (u) => db.prepare('SELECT COUNT(*) n FROM giveaway_entries WHERE user_id = ?').get(u).n;
    open();
    check('one tap enters', (await tap('Z')).includes("You're in") && isIn('Z') === 1);
    check('  a second tap changes nothing and offers to leave', (await tap('Z')).includes('Leave the giveaway') && isIn('Z') === 1);
    check('  leaving takes them out, and only them', (await tap('Z', 'leave')).includes("You're out") && !isIn('Z') && isIn('A') === 1);
    check('  pressing Leave twice is harmless', (await tap('Z', 'leave')).includes("You're out"));
    check('  they can come back', (await tap('Z')).includes("You're in") && isIn('Z') === 1);
    check('  the host cannot enter', (await tap('host')).includes('yours') && !isIn('host'));
    ahead = 49 * HOUR;
    check('  too late to leave once it is over', (await tap('Z', 'leave')).includes('is over') && isIn('Z') === 1);
    open(2);
    check('level too low: one level away', (await tap('Z')).includes("Almost! You need level 2, and you're level 1") && !isIn('Z'));
    open(10);
    check('  far away', (await tap('Z')).includes('Not yet: you need level 10'));
    open(2); db.prepare("INSERT INTO users VALUES ('Z', '1', 1, 100, 0)").run();
    check('  the level reached by XP is enough', (await tap('Z')).includes("You're in"));
    for (const lang of ['fr', 'zh', 'ar', 'bm']) {
        open(2); world.lang = lang;
        const said = [await tap('Z'), await tap('A'), await tap('A', 'leave'), await tap('host')]; said.forEach(show);
        check('  no missing word in ' + lang, !/\{\w+\}|giveaway\.\w|gx[A-Z]/.test(said.join()));
    }

    // the setup card: how many members can enter with the level chosen, before the launch
    let s1 = await setup({ 1: 95, 2: 23, 3: 11 });
    check('setup: no level, everyone can enter, no coloured line', s1.text().includes('Everyone can enter') && !s1.raw().includes('accent_color":'));
    await s1.press('gw_type_custom'); await s1.press('gw_launch');
    check('setup: a custom prize without a name is not launched', s1.answer().includes('Give the prize a name'));
    await s1.form({ prize: ' ', dur: '3d', win: '1', level: '3' });
    check('  an empty prize name says so, and the rest is kept', s1.answer().includes('Give the prize a name') && !s1.answer().includes('credits') && s1.text().includes('1 winner · 3 days'));
    check('  too high a level is said (bots and the host left out)', s1.text().includes('Level 3: only 11 of 129 members can enter') && s1.text().includes('Level 2 would let 34 in'));
    await s1.press('gw_level_2');
    check('  one press takes the lower level', s1.text().includes('Level 2: 34 of 129 members can enter') && !s1.text().includes('Use level'));
    s1 = await setup({ 1: 110, 2: 8, 3: 11 }); await s1.form({ prize: '500', dur: '2h', win: '1', level: '3' });
    check('  level 2 is offered even below 1 in 5, then no level at all', s1.text().includes('Use level 2') && (await s1.press('gw_level_2'), s1.text().includes('Remove the level')) && (await s1.press('gw_level_0'), s1.text().includes('Everyone can enter')));
    await s1.form({ prize: '500', dur: '2h', win: '1', level: '50' });
    check('  a level nobody has', s1.text().includes('Level 50: nobody can enter yet'));
    s1 = await setup({ 1: 5, 2: 1 }, { partial: true }); await s1.form({ prize: '500', dur: '2h', win: '2', level: '2' });
    check('  the member list is not complete: the rule alone, no wrong number', s1.text().includes('Level 2 or higher') && !s1.text().includes(' of '));
    for (const lang of ['fr', 'zh', 'ar', 'bm']) {
        s1 = await setup({ 1: 95, 2: 23, 3: 11 }, { lang }); await s1.form({ prize: '500', dur: '2h', win: '3', level: '3' }); show(s1.text());
        check('  no missing word in ' + lang, !/\{\w+\}|gx[A-Z]|mock[A-Z]/.test(s1.text()));
    }
    for (const lang of ['fr', 'zh', 'ar', 'bm']) { start(); world.lang = lang; await run(); show(world.posts.get('m1')); check('no missing word in ' + lang, !/\{\w+\}|gx[A-Z]/.test([...world.posts.values(), ...world.dms].join())); }

    print(broken.length ? `${broken.length} broken, ${good} fine. Don't push yet.` : `ALL OK (${good} checks)`);
    process.exit(broken.length ? 1 : 0);
})().catch((e) => { print('The check itself stopped:', e.stack); process.exit(1); });
