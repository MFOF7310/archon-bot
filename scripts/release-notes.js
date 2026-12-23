// Is a version ready to be published? If so, prints the title, then the notes, of its GitHub page.
//   node scripts/release-notes.js v3.6.0
// Used by .github/workflows/release.yml. The notes come from config/changelog.json, like /changelog in Discord,
// or from .github/releases/v3.6.0.md when that file exists.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const read = (f) => { try { return fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); } catch { return ''; } };
const tag = process.argv[2] || '', version = tag.replace(/^v/, ''), REPO = 'MFOF7310/archon-bot';
const entry = JSON.parse(read('config/changelog.json')).releases.find((r) => r.version === version);
const inPackage = JSON.parse(read('package.json')).version, inFile = read('version.txt').trim();

const wrong = [
    !/^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(tag) && `"${tag}" is not a tag like v3.6.0`,
    inFile !== version && `version.txt says ${inFile}`,
    inPackage !== version && `package.json says ${inPackage}`,
    !entry && `config/changelog.json has no notes for ${version}`,
    entry && !read('CHANGELOG.md').includes(`## ${version} `) && 'CHANGELOG.md is out of date: node scripts/changelog-md.js',
].filter(Boolean);
if (wrong.length) { console.error(`${tag} is not ready:\n- ${wrong.join('\n- ')}`); process.exit(1); }

// The notes in one language
function notes(lang, titles) {
    const out = [];
    for (const key of ['new', 'improved', 'fixed']) {
        const lines = (entry[key] || []).map((x) => (typeof x === 'string' ? x : x[lang])).filter(Boolean);
        if (lines.length) out.push(`**${titles[key]}**`, ...lines.map((x) => `- ${x}`), '');
    }
    return out;
}
// The version before this one, for the link to all the changes
let before = '';
try { before = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', `${tag}^`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* no tag yet */ }

const en = entry.headline?.en, fr = entry.headline?.fr;
console.log(`${tag}${en ? ` — ${en}` : ''}\n`);
console.log(read(`.github/releases/${tag}.md`).trim() || [
    `<p align="center"><img src="https://raw.githubusercontent.com/${REPO}/main/.github/readme/header.png" width="100%"></p>`, '',
    ...notes('en', { new: 'New', improved: 'Improved', fixed: 'Fixed' }),
    '<details>', '<summary><b>Notes en français</b></summary>', '', ...(fr ? [`### ${fr}`, ''] : []),
    ...notes('fr', { new: 'Nouveau', improved: 'Amélioré', fixed: 'Corrigé' }), '</details>',
    ...(before ? ['', `**All the changes:** [${before}...${tag}](https://github.com/${REPO}/compare/${before}...${tag})`] : []),
].join('\n'));
