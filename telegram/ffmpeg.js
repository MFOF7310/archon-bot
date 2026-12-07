'use strict';
// ═══════════════════════════════════════════════════════════════════════════
//  FFMPEG — the video work of the download commands, run OFF the event loop.
//
//  These two jobs used execSync, which stops Node dead until the command returns: one compression froze
//  the whole bot — Discord included — for as long as it took, which is also how slash commands came to
//  miss Discord's three-second window ("Unknown interaction"). Same work, awaited instead of blocking.
//
//  execFile, not exec: the arguments go as a list, so a file name holding a quote or a space can never be
//  read as part of a shell command.
// ═══════════════════════════════════════════════════════════════════════════
const { execFile } = require('child_process');
const fs = require('fs');

const run = (bin, args, timeout) => new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

// Why it failed, in words: a timeout kills the process, and the raw message for that says nothing useful
const why = (e) => (e.killed ? 'took too long and was stopped' : String(e.message || e).slice(0, 160));

async function duration(inputPath) {
    try {
        const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1', inputPath], 30000);
        return parseFloat(out.trim()) || 30;
    } catch {
        return 30;                               // a guess is fine here: it only sets the target bitrate
    }
}

// Re-encode down to roughly targetMB. Nothing waits on the event loop while it runs.
async function compressVideo(inputPath, outputPath, targetMB = 45, tag = 'FFMPEG') {
    try {
        const secs = await duration(inputPath);
        const bitrate = Math.floor((targetMB * 8192) / secs);
        await run('ffmpeg', ['-y', '-i', inputPath,
            '-b:v', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`, '-maxrate', `${Math.floor(bitrate * 1.2)}k`,
            '-c:a', 'copy', '-movflags', '+faststart', outputPath], 180000);
        return fs.existsSync(outputPath);
    } catch (e) {
        console.error(`[${tag}] Compress error: ${why(e)}`);
        return false;
    }
}

// Telegram cannot decode some audio codecs (Opus in MP4, for one) and the video then plays silent.
// Remux with the audio turned into AAC; the video stream is copied, so this is quick.
async function normalizeAudio(inputPath, outputPath, tag = 'FFMPEG') {
    try {
        await run('ffmpeg', ['-y', '-i', inputPath, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
            '-movflags', '+faststart', outputPath], 120000);
        return fs.existsSync(outputPath);
    } catch (e) {
        console.error(`[${tag}] Normalize error: ${why(e)}`);
        return false;
    }
}

module.exports = { compressVideo, normalizeAudio, duration };
