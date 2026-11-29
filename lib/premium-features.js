// Single source of truth for premium features
// Update here → both /premium Discord command and web dashboard stay in sync

module.exports = [
  { emoji: '⚡', name: 'ARCHON AI Actions',     value: 'Change server settings by chatting with the bot',        free: false },
  { emoji: '🛡️', name: 'Raid Detection',        value: 'Auto-detect coordinated attacks and alert instantly',    free: true },
  { emoji: '🔒', name: 'Verification Gates',    value: 'DM-based join verification with instant role lifting',   free: true },
  { emoji: '📊', name: 'Advanced AutoMod',      value: 'Full content moderation suite with custom thresholds',   free: false },
  { emoji: '⭐', name: 'Priority Support',      value: 'Direct support from MFOF7310',                          free: false },
  { emoji: '✨', name: 'Premium Badge',         value: 'Exclusive server badge in all bot responses',            free: false },
];
