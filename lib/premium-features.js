// Single source of truth for premium features
// Update here → both /premium Discord command and web dashboard stay in sync
//
// key  : préfixe des clés de traduction dans lang/<langue>/premium.json
//        (key = titre, key + "Desc" = description)
// icon : clé dans config/emojis.js ; emoji sert de secours si elle manque

module.exports = [
  { emoji: '⚡',  icon: 'ic_brain',        key: 'featAi',          name: 'ARCHON AI Actions',  value: 'Change server settings by chatting with the bot',      free: false },
  { emoji: '🛡️', icon: 'ic_shield',       key: 'featRaid',        name: 'Raid Detection',     value: 'Auto-detect coordinated attacks and alert instantly', free: true  },
  { emoji: '🔒', icon: 'ic_gate',         key: 'featVerify',      name: 'Verification Gates', value: 'DM-based join verification with instant role lifting', free: true  },
  { emoji: '📊', icon: 'ic_shield_check', key: 'featAutomod',     name: 'Advanced AutoMod',   value: 'Full content moderation suite with custom thresholds', free: false },
  { emoji: '📄', icon: 'ic_file',         key: 'featTranscripts', name: 'HTML Transcripts',   value: 'Closed tickets archived as a readable page',           free: false },
  { emoji: '⭐', icon: 'ic_lifebuoy',     key: 'featSupport',     name: 'Priority Support',   value: 'Direct support from MFOF7310',                        free: false },
  { emoji: '✨', icon: 'ic_star',         key: 'featBadge',       name: 'Premium Badge',      value: 'Exclusive server badge in all bot responses',         free: false },
];
