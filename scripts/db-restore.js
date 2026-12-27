#!/usr/bin/env node
// 🔓 Şifreli veritabanı geri yükleme — Telegram (.backup-ref.json) veya
// şifreli repo yedeği (.db-backup.enc) üzerinden geri yükler.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { decryptBuffer } = require('./db-crypto');

const REF_PATH = process.env.BACKUP_REF_PATH || path.join(__dirname, '..', '.backup-ref.json');
const ENCRYPTED_BACKUP_PATH = process.env.ENCRYPTED_BACKUP_PATH || path.join(__dirname, '..', '.db-backup.enc');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'dist', 'data.db');
const LEGACY_PATH = process.env.LEGACY_DB_PATH || path.join(__dirname, '..', 'dist', 'data.db.enc');
const TOKEN = (process.env.TELEGRAM_TOKEN || '').trim();

function fail(msg) {
    console.error(`🚨 ${msg}`);
    process.exit(1);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function api(pathname, attempts = 3) {
    let lastErr;
    for (let i = 1; i <= attempts; i++) {
        try {
            const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${pathname}`);
            const j = await res.json();
            if (!res.ok || !j.ok) {
                throw new Error(`HTTP ${res.status}: ${(j.description || res.statusText).slice(0, 200)}`);
            }
            return j;
        } catch (e) {
            lastErr = e;
            console.warn(`⚠️  Telegram isteği başarısız (deneme ${i}/${attempts}): ${e.message}`);
            if (i < attempts) await sleep(2000);
        }
    }
    throw lastErr;
}

function restoreFromEncryptedFile(encPath, label) {
    const plain = decryptBuffer(fs.readFileSync(encPath));
    fs.writeFileSync(DB_PATH, plain);
    console.log(`🔓 ${label} geri yüklendi: ${encPath} → ${DB_PATH} (${plain.length} bayt).`);
    return true;
}

async function main() {
    const hasTelegramToken = Boolean(TOKEN && /^\d+:[A-Za-z0-9_-]{30,40}$/.test(TOKEN));

    // 1) Telegram referansı ve geçerli TOKEN varsa önce Telegram'dan indir
    if (fs.existsSync(REF_PATH) && hasTelegramToken) {
        try {
            const ref = JSON.parse(fs.readFileSync(REF_PATH, 'utf8'));
            if (!ref.file_id) throw new Error('Referansta file_id yok.');

            const g = await api(`getFile?file_id=${encodeURIComponent(ref.file_id)}`);
            const filePath = g.result && g.result.file_path;
            if (!filePath) throw new Error('getFile file_path döndürmedi.');

            let buf = null;
            for (let i = 1; i <= 5; i++) {
                try {
                    const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${filePath}`);
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    buf = Buffer.from(await res.arrayBuffer());
                    break;
                } catch (e) {
                    if (i < 5) await sleep(2000);
                    else throw e;
                }
            }

            const plain = decryptBuffer(buf);
            if (ref.sha256) {
                const actual = crypto.createHash('sha256').update(plain).digest('hex');
                if (actual !== ref.sha256) {
                    throw new Error(`SHA-256 uyuşmazlığı (beklenen ${ref.sha256.slice(0, 12)}, gelen ${actual.slice(0, 12)})`);
                }
            }
            fs.writeFileSync(DB_PATH, plain);
            console.log(`🔓 Telegram yedeği geri yüklendi: ${DB_PATH} (${plain.length} bayt).`);
            return;
        } catch (err) {
            console.warn(`⚠️ Telegram geri yükleme başarısız (${err.message}); şifreli repo yedeği deneniyor...`);
        }
    }

    // 2) Şifreli repo yedeği (.db-backup.enc)
    if (fs.existsSync(ENCRYPTED_BACKUP_PATH)) {
        try {
            restoreFromEncryptedFile(ENCRYPTED_BACKUP_PATH, 'Şifreli repo yedeği');
            return;
        } catch (e) {
            fail(`Şifreli repo yedeği çözülemedi (DB_KEY uyumsuz olabilir): ${e.message}`);
        }
    }

    // 3) Eski repo yedeği (dist/data.db.enc)
    if (fs.existsSync(LEGACY_PATH)) {
        try {
            restoreFromEncryptedFile(LEGACY_PATH, 'Eski repo yedeği');
            return;
        } catch (e) {
            fail(`Eski repo yedeği çözülemedi (DB_KEY uyumsuz olabilir): ${e.message}`);
        }
    }

    console.log('ℹ️  Yedek bulunamadı — ilk çalıştırma, yeni veritabanıyla başlanıyor.');
}

main().catch((err) => {
    fail(`Geri yükleme hatası: ${err.message}`);
});
