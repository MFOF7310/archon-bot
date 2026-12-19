'use strict';
// Shows the fact sheet ARCHON AI is given about ARCHON itself, and how much of a prompt it costs.
//   node scripts/facts-sheet.js           the whole sheet, then its size
//   node scripts/facts-sheet.js --size    the size only
// The sheet has three layers (lib/archon-facts.js): the hand-written facts, the command list read from the
// plugins, and the latest releases read from config/changelog.json. Run this after adding a command to see it appear.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true });
const { loadPlugins } = require('../lib/slash-payload');
const facts = require('../lib/archon-facts');

const { plugins, failed } = loadPlugins();
const sheet = facts.sheet(plugins);

if (!process.argv.includes('--size')) console.log(`${sheet}\n`);
console.log(`Plugins loaded: ${plugins.length}${failed.length ? `, ${failed.length} could not be read` : ''}`);
for (const f of failed) console.log(`  - ${f}`);
console.log(`Hand-written facts: ${facts.text.length} characters`);
console.log(`Command list: ${facts.commandList(plugins).length} characters`);
console.log(`Recent releases: ${facts.recentChanges().length} characters`);
console.log(`Whole sheet: ${sheet.length} characters, roughly ${Math.round(sheet.length / 4)} tokens on every answer.`);
