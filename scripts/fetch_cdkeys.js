'use strict';

const fs = require('fs');
const path = require('path');

const OUTPUT_PATH = path.resolve(__dirname, '..', 'cdkeys.json');

const SOURCES = [
    'https://www.mrguider.org/codes/family-farm-seaside-codes/',
    'https://progameguides.com/family-farm-seaside/family-farm-seaside-codes/',
    'https://tryhardguides.com/family-farm-seaside-codes/'
];

const CODE_REGEX = /\b[A-Z0-9]{6,16}\b/g;
const EXCLUDED_TOKENS = new Set([
    'FAMILY', 'FARM', 'SEASIDE', 'CODES', 'ACTIVE', 'EXPIRED', 'REWARDS',
    'UPDATE', 'ANDROID', 'IPHONE', 'MOBILE', 'GAMES', 'GUIDE', 'HTTPS',
    'COOKIE', 'PRIVACY', 'POLICY', 'GOOGLE', 'BUTTON', 'SCRIPT', 'WINDOW',
    'DOCUMENT', 'RETURN', 'STRING', 'OBJECT', 'NUMBER', 'LENGTH', 'FILTER'
]);

function extractCodesFromHtml(html) {
    const found = new Set();
    const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ');

    const matches = text.match(CODE_REGEX) || [];
    for (const token of matches) {
        if (EXCLUDED_TOKENS.has(token)) continue;
        if (!/[A-Z]/.test(token) || !/\d/.test(token)) continue;
        found.add(token);
    }
    return Array.from(found);
}

async function fetchSource(url) {
    try {
        const res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; SupremeFarmPro-CDKeyBot/1.0)'
            },
            signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) return [];
        const html = await res.text();
        return extractCodesFromHtml(html);
    } catch {
        return [];
    }
}

async function main() {
    let existing = { updatedAt: new Date().toISOString(), codes: [] };
    if (fs.existsSync(OUTPUT_PATH)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
            if (Array.isArray(parsed)) {
                existing.codes = parsed;
            } else if (parsed && Array.isArray(parsed.codes)) {
                existing = parsed;
            }
        } catch {}
    }

    const byCode = new Map();
    for (const entry of existing.codes) {
        if (entry && entry.code) {
            byCode.set(String(entry.code).trim().toUpperCase(), entry);
        }
    }

    const results = await Promise.all(SOURCES.map(fetchSource));
    const nowIso = new Date().toISOString();
    let added = 0;

    for (const list of results) {
        for (const code of list) {
            if (!byCode.has(code)) {
                byCode.set(code, {
                    code,
                    rewards: [],
                    created_at: nowIso
                });
                added++;
            }
        }
    }

    const merged = Array.from(byCode.values()).slice(0, 100);
    const nextPayload = {
        updatedAt: nowIso,
        codes: merged
    };

    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(nextPayload, null, 2) + '\n', 'utf8');
    console.log(`[fetch_cdkeys] Done. Total: ${merged.length}, Newly added: ${added}`);
}

main().catch((err) => {
    console.error('[fetch_cdkeys] Fatal error:', err);
    process.exit(1);
});
