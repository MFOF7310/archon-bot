// ═══════════════════════════════════════════════════════════════════════════
// ARCHON — the display fonts the canvas cards are drawn with
//   Oswald Bold        → level banner and rank card (plugins/leveling.js)
//   Chakra Petch Bold  → welcome cards (plugins/welcome-style.js)
//
// Registered here, once, instead of inside each plugin. welcome-style.js used to register Chakra Petch at its own
// module load, so a card drawn by a plugin that had not required it yet got no font at all and quietly fell back —
// nothing in the logs, just the wrong typeface. Requiring this module is now the only thing either plugin needs.
//
// Both files are under the SIL Open Font License; their licence texts sit beside them in assets/fonts.
// ═══════════════════════════════════════════════════════════════════════════
const path = require('path');
const { GlobalFonts } = require('@napi-rs/canvas');

const DIR = path.join(__dirname, '..', 'assets', 'fonts');
// [file, the family name a ctx.font string asks for]. Both declare weight 700 inside the file, so `bold 52px
// "Oswald"` matches the real bold face rather than having canvas thicken a regular one and blur the edges.
const FACES = [
    ['Oswald-Bold.ttf', 'Oswald'],
    ['ChakraPetch-Bold.ttf', 'Chakra Petch'],
];

let done = false;
function register() {
    if (done) return;
    done = true;
    for (const [file, family] of FACES) {
        try {
            GlobalFonts.registerFromPath(path.join(DIR, file), family);
            console.log(`[FONTS] ${family} registered`);
        } catch (e) {
            console.error(`[FONTS] ${family} could not be registered:`, e.message);
        }
    }
}
register();

module.exports = { register };
