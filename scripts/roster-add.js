#!/usr/bin/env node
'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// ROSTER ADD — put the weapons of a new CODM season into data/roster.json.
//
//   node scripts/roster-add.js "Assault Rifle" "Krig 6" "AK117 Mk2"
//   node scripts/roster-add.js --dry "SMG" "PP19 Bizon"      (shows what it would do, writes nothing)
//
// The category must be one already in the file; a typo would create a category nothing reads.
// A weapon already there is skipped, comparing the way /build does (case, spaces, dashes and
// dots ignored), and aliases count too: "Krig-6" will not come in beside "Krig 6".
// data/roster.json reloads by itself when its date on disk changes, so the bot needs no restart.
// ═══════════════════════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'roster.json');
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.]/g, '');

const argv = process.argv.slice(2);
const dry = argv[0] === '--dry';
const args = dry ? argv.slice(1) : argv;
const [category, ...names] = args;

const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const known = [...new Set(data.weapons.map((w) => w.category))].sort();

if (!category || !names.length) {
    console.log('Usage: node scripts/roster-add.js [--dry] "<Category>" "<Weapon>" ["<Weapon>" ...]');
    console.log('Categories:', known.join(', '));
    process.exit(1);
}

// the category as it is spelled in the file wins, so a lowercase argument still lands in the right one
const cat = known.find((c) => c.toLowerCase() === category.toLowerCase());
if (!cat) {
    console.error(`Unknown category "${category}".`);
    console.error('Use one of:', known.join(', '));
    process.exit(1);
}

const taken = new Set();
for (const w of data.weapons) {
    taken.add(norm(w.name));
    for (const a of w.aliases || []) taken.add(norm(a));
}

const added = [];
const skipped = [];
for (const raw of names) {
    const name = String(raw).trim();
    if (!name) continue;
    if (taken.has(norm(name))) { skipped.push(name); continue; }
    taken.add(norm(name));
    added.push(name);
    data.weapons.push({ name, category: cat });
}

for (const n of skipped) console.log(`already there, skipped: ${n}`);
for (const n of added) console.log(`added to ${cat}: ${n}`);

if (!added.length) { console.log('Nothing new. File untouched.'); process.exit(0); }
if (dry) { console.log(`\n--dry: ${added.length} would be added, nothing written.`); process.exit(0); }

data.updated = new Date().toISOString().slice(0, 10);
fs.writeFileSync(FILE, JSON.stringify(data, null, 1) + '\n', 'utf8');
console.log(`\n${added.length} added. roster.json now holds ${data.weapons.length} weapons, dated ${data.updated}.`);
