'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const DB_FILE = path.join(ROOT, 'data', 'songshu.db');
const DIR = path.join(ROOT, 'backups');
const KEEP = 30;

try {
  if (!fs.existsSync(DB_FILE)) {
    console.log('no db file, skip');
    process.exit(0);
  }
  fs.mkdirSync(DIR, { recursive: true });

  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes());
  const out = path.join(DIR, 'songshu-' + stamp + '.db');

  const db = new DatabaseSync(DB_FILE);
  db.exec("VACUUM INTO '" + out.replace(/'/g, "''") + "'");
  db.close();

  const files = fs
    .readdirSync(DIR)
    .filter((f) => /^songshu-\d{8}-\d{4}\.db$/.test(f))
    .map((f) => ({ f, t: fs.statSync(path.join(DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  files.slice(KEEP).forEach((x) => {
    try { fs.unlinkSync(path.join(DIR, x.f)); } catch (e) {}
  });

  const size = fs.statSync(out).size;
  console.log('backup ok ' + path.basename(out) + ' ' + Math.round(size / 1024) + 'KB, kept ' + Math.min(files.length, KEEP));
} catch (e) {
  console.error('backup failed: ' + e.message);
  process.exit(1);
}
