#!/usr/bin/env node
// ☁️ Şifreli veritabanı yedeği — Telegram Bot API + Repo içi şifreli yedek (.db-backup.enc).
//
// 1) TELEGRAM_TOKEN ve TELEGRAM_CHAT_ID geçerliyse: DB_KEY ile şifrelenip Telegram'a
//    yüklenir ve işaretçi .backup-ref.json'a yazılır.
// 2) TELEGRAM_CHAT_ID tanımlı değilse veya Telegram yüklemesi başarısız olursa:
//    DB_KEY (AES-256-GCM) ile şifrelenmiş kopya .db-backup.enc olarak kaydedilir.
//    (DB_KEY olmadan hiç kimse çözemez; veri asla kaybolmaz.)
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { encryptToBuffer } = require('./db-crypto');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'dist', 'data.db');
const REF_PATH = process.env.BACKUP_REF_PATH || path.join(__dirname, '..', '.backup-ref.json');
const ENCRYPTED_BACKUP_PATH = process.env.ENCRYPTED_BACKUP_PATH || path.join(__dirname, '..', '.db-backup.enc');
const TOKEN = (process.env.TELEGRAM_TOKEN || '').trim();
const CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const STATE_FILE = path.join(os.tmpdir(), 'db-backup-last-hash');

function fail(msg) {
    console.error(msg);
    process.exit(1);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function upload(buffer, filename) {
    const url = `https://api.telegram.org/bot${TOKEN}/sendDocument`;
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const form = new FormData();
            form.append('chat_id', CHAT_ID);
            form.append('document', new Blob([buffer], { type: 'application/octet-stream' }), filename);
            const res = await fetch(url, { method: 'POST', body: form });
            const j = await res.json();
            if (!res.ok || !j.ok) {
                throw new Error(`HTTP ${res.status}: ${(j.description || '').slice(0, 300)}`);
            }
            const fileId = j.result && j.result.document && j.result.document.file_id;
            if (!fileId) throw new Error('Yanıtta file_id yok.');
            return fileId;
        } catch (err) {
            lastErr = err;
            console.warn(`⚠️  Deneme ${attempt}/3 başarısız: ${err.message}`);
            if (attempt < 3) await sleep(3000);
        }
    }
    throw lastErr;
}

async function main() {
    if (!fs.existsSync(DB_PATH)) {
        fail(`🚨 Veritabanı bulunamadı: ${DB_PATH}`);
    }

    const plain = fs.readFileSync(DB_PATH);
    const hash = crypto.createHash('sha256').update(plain).digest('hex');

    let last = null;
    try {
        last = fs.readFileSync(STATE_FILE, 'utf8').trim();
    } catch {}

    if (last === hash && fs.existsSync(ENCRYPTED_BACKUP_PATH)) {
        console.log('⏭️  Veritabanı değişmemiş — yedek atlandı.');
        process.exit(0);
    }

    // 🔒 Önce DB_KEY ile AES-256-GCM şifrele
    const { buffer } = encryptToBuffer(DB_PATH);

    // Her zaman şifreli yerel/repo yedeğini güncelle (devir teslimde asla sıfırlanmasın)
    const tmpEnc = `${ENCRYPTED_BACKUP_PATH}.tmp`;
    fs.writeFileSync(tmpEnc, buffer);
    fs.renameSync(tmpEnc, ENCRYPTED_BACKUP_PATH);
    console.log(`🔒 Şifreli yedek yazıldı: ${ENCRYPTED_BACKUP_PATH} (${buffer.length} bayt, ${hash.slice(0, 12)}…)`);

    const hasTelegramToken = Boolean(TOKEN && /^\d+:[A-Za-z0-9_-]{30,40}$/.test(TOKEN));
    const hasChatId = Boolean(CHAT_ID && /^(-?\d+|@[\w-]+)$/.test(CHAT_ID));

    if (hasTelegramToken && hasChatId) {
        try {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const filename = `db-${stamp}.enc`;
            const fileId = await upload(buffer, filename);
            const ref = { file_id: fileId, date: new Date().toISOString(), sha256: hash };
            fs.writeFileSync(REF_PATH, JSON.stringify(ref, null, 2));
            console.log(`✅ Telegram yedeği tamam: ${filename}`);
        } catch (err) {
            console.warn(`⚠️ Telegram yedeği başarısız (şifreli repo yedeği korundu): ${err.message}`);
        }
    }

    try {
        fs.writeFileSync(STATE_FILE, hash, 'utf8');
    } catch {}
}

main().catch((err) => {
    console.error(`🚨 Yedekleme başarısız: ${err.message}`);
    process.exit(1);
});
