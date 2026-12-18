'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

/* ------------------------------------------------------------------ *
 * 配置
 * ------------------------------------------------------------------ */
const PORT = Number(process.env.PORT || 8080);
const ALT_PORT = Number(process.env.ALT_PORT || 18080);
const APP_SECRET = process.env.APP_SECRET || 'songshu-edu-local-2026';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'songshu.db');
const TOKEN_TTL = 7 * 24 * 3600 * 1000;

const VOLS = ['3a', '3b', '4a', '4b', '5a', '5b', '6a', '6b'];
const TYPES = { zh: '看词选义', listen: '听音选词', spell: '听写拼词' };

/* ------------------------------------------------------------------ *
 * 数据库
 * ------------------------------------------------------------------ */
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS teachers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account    TEXT NOT NULL UNIQUE,
  pass       TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS classes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  grade      TEXT,
  code       TEXT NOT NULL UNIQUE,
  teacher_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS students (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id   INTEGER NOT NULL,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(class_id, name)
);
CREATE TABLE IF NOT EXISTS assignments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id   INTEGER NOT NULL,
  title      TEXT NOT NULL,
  vol        TEXT NOT NULL,
  type       TEXT NOT NULL,
  count      INTEGER NOT NULL,
  items      TEXT NOT NULL,
  due_at     TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL,
  class_id      INTEGER NOT NULL,
  student_id    INTEGER NOT NULL,
  score         INTEGER NOT NULL,
  total         INTEGER NOT NULL,
  detail        TEXT,
  duration_ms   INTEGER,
  submitted_at  TEXT NOT NULL,
  UNIQUE(assignment_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_assign_class ON assignments(class_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_assign ON submissions(assignment_id);
`);

const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */
const ok = (res, data) => res.json({ ok: true, data: data === undefined ? null : data });
const fail = (res, code, msg) => res.status(code).json({ ok: false, error: msg });

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function hashPass(pwd) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
  return salt + ':' + key;
}
function checkPass(pwd, stored) {
  if (!stored || stored.indexOf(':') < 0) return false;
  const [salt, key] = stored.split(':');
  const calc = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
  const a = Buffer.from(calc, 'hex');
  const b = Buffer.from(key, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function signToken(role, id) {
  const exp = Date.now() + TOKEN_TTL;
  const body = role + '.' + id + '.' + exp;
  const sig = crypto.createHmac('sha256', APP_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function readToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [role, id, exp, sig] = parts;
  const calc = crypto.createHmac('sha256', APP_SECRET).update(role + '.' + id + '.' + exp).digest('base64url');
  if (calc !== sig) return null;
  if (Number(exp) < Date.now()) return null;
  return { role, id };
}
function auth(role) {
  return (req, res, next) => {
    const raw = req.get('authorization') || '';
    const token = raw.replace(/^Bearer\s+/i, '') || req.query.token;
    const info = readToken(token);
    if (!info || info.role !== role) return fail(res, 401, '登录已失效，请重新登录');
    req.uid = Number(info.id);
    next();
  };
}

function genClassCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}

/* ------------------------------------------------------------------ *
 * 题库
 * ------------------------------------------------------------------ */
const volCache = new Map();

function getWords(vol) {
  if (volCache.has(vol)) return volCache.get(vol);
  const file = path.join(PUBLIC_DIR, 'data', vol, 'words.json');
  if (!fs.existsSync(file)) throw new Error('没有找到 ' + vol + ' 的题库文件');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const words = [];
  for (const unit of raw.units || []) {
    for (const w of unit.words || []) {
      words.push({
        id: w.id,
        lemma: w.lemma,
        phonetic: w.phonetic || '',
        meaning: w.meaning,
        unit: unit.unitId || unit.index || '',
        page: w.page
      });
    }
  }
  volCache.set(vol, words);
  return words;
}

function buildPaper(vol, type, count) {
  const all = getWords(vol);
  if (!all.length) throw new Error('这个册次还没有词条，换一册试试');
  const n = Math.max(1, Math.min(Number(count) || 10, all.length, 60));
  const picked = shuffle(all).slice(0, n);
  return picked.map((w, i) => {
    const pool = all.filter((x) => x.id !== w.id && x.meaning !== w.meaning);
    const distract = shuffle(pool).slice(0, 3);
    const opts = shuffle([w].concat(distract)).map((x) => ({ lemma: x.lemma, meaning: x.meaning }));
    return {
      idx: i + 1,
      wordId: w.id,
      lemma: w.lemma,
      phonetic: w.phonetic,
      meaning: w.meaning,
      audioUk: 'data/' + vol + '/audio/uk/' + encodeURIComponent(w.lemma) + '.mp3',
      audioUs: 'data/' + vol + '/audio/us/' + encodeURIComponent(w.lemma) + '.mp3',
      options: opts,
      answer: type === 'zh' ? w.meaning : w.lemma
    };
  });
}

function gradePaper(items, answers) {
  let score = 0;
  const detail = [];
  const map = new Map();
  for (const a of answers || []) map.set(Number(a.idx), a.value);
  for (const it of items) {
    const got = map.has(it.idx) ? String(map.get(it.idx)).trim() : '';
    let right;
    if (it.answer === it.lemma) {
      right = got.toLowerCase().replace(/\s+/g, '') === String(it.lemma).toLowerCase().replace(/\s+/g, '');
    } else {
      right = got === it.answer;
    }
    if (right) score++;
    detail.push({ idx: it.idx, right, got, answer: it.answer, lemma: it.lemma });
  }
  return { score, total: items.length, detail };
}

/* ------------------------------------------------------------------ *
 * 应用
 * ------------------------------------------------------------------ */
const app = express();
app.use(express.json({ limit: '4mb' }));

// 跨域：原生 App / 独立 H5 / 本地 file:// 调试都能直连
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/api/health', (req, res) => {
  const v = VOLS.map((x) => {
    try {
      return { id: x, words: getWords(x).length };
    } catch (e) {
      return { id: x, words: 0 };
    }
  });
  ok(res, {
    service: 'songshu-edu-api',
    version: 2,
    storage: 'sqlite',
    dbfile: path.basename(DB_FILE),
    time: now(),
    volumes: v
  });
});

/* ------------------------------ 老师端 ------------------------------ */

app.post('/api/t/register', (req, res) => {
  try {
    const { account, password, name } = req.body || {};
    if (!account || !password) return fail(res, 400, '账号和密码都要填');
    if (String(password).length < 6) return fail(res, 400, '密码至少 6 位');
    const acc = String(account).trim().toLowerCase();
    const has = db.prepare('SELECT id FROM teachers WHERE account = ?').get(acc);
    if (has) return fail(res, 409, '这个账号已经注册过了');
    const info = db
      .prepare('INSERT INTO teachers (account, pass, name, created_at) VALUES (?,?,?,?)')
      .run(acc, hashPass(password), String(name || '老师').trim(), now());
    const id = Number(info.lastInsertRowid);
    ok(res, { teacherId: id, token: signToken('t', id), name: String(name || '老师').trim() });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.post('/api/t/login', (req, res) => {
  try {
    const { account, password } = req.body || {};
    const t = db.prepare('SELECT * FROM teachers WHERE account = ?').get(String(account || '').trim().toLowerCase());
    if (!t || !checkPass(password, t.pass)) return fail(res, 401, '账号或密码不对');
    ok(res, { teacherId: t.id, token: signToken('t', t.id), name: t.name });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.post('/api/t/class', auth('t'), (req, res) => {
  try {
    const { name, grade } = req.body || {};
    if (!name) return fail(res, 400, '班级名不能空');
    let code = '';
    for (let i = 0; i < 30; i++) {
      const c = genClassCode();
      if (!db.prepare('SELECT id FROM classes WHERE code = ?').get(c)) {
        code = c;
        break;
      }
    }
    if (!code) return fail(res, 500, '班级码生成失败，请重试');
    const info = db
      .prepare('INSERT INTO classes (name, grade, code, teacher_id, created_at) VALUES (?,?,?,?,?)')
      .run(String(name).trim(), String(grade || '').trim(), code, req.uid, now());
    ok(res, { classId: Number(info.lastInsertRowid), code, name: String(name).trim(), grade: String(grade || '').trim() });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.get('/api/t/classes', auth('t'), (req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.grade, c.code, c.created_at,
                (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS students
         FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC`
      )
      .all(req.uid);
    ok(res, rows.map((r) => ({ classId: r.id, name: r.name, grade: r.grade, code: r.code, students: r.students })));
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.post('/api/t/assign', auth('t'), (req, res) => {
  try {
    const { classCode, title, vol, type, count, dueAt } = req.body || {};
    if (!classCode) return fail(res, 400, '要指定班级');
    if (!TYPES[type]) return fail(res, 400, '题型只能是 zh / listen / spell');
    const cls = db.prepare('SELECT * FROM classes WHERE code = ?').get(String(classCode).toUpperCase().trim());
    if (!cls) return fail(res, 404, '班级码不对');
    if (cls.teacher_id !== req.uid) return fail(res, 403, '这不是你的班');
    const items = buildPaper(vol, type, count);
    const t = String(title || (vol + ' ' + TYPES[type])).trim();
    const info = db
      .prepare('INSERT INTO assignments (class_id, title, vol, type, count, items, due_at, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(cls.id, t, vol, type, items.length, JSON.stringify(items), dueAt ? new Date(dueAt).toISOString() : null, now());
    ok(res, { assignmentId: Number(info.lastInsertRowid), count: items.length, title: t });
  } catch (e) {
    fail(res, 400, e.message);
  }
});

app.get('/api/t/assignments', auth('t'), (req, res) => {
  try {
    const code = String(req.query.classCode || '').toUpperCase().trim();
    const base = `SELECT a.*, c.name AS class_name, c.code AS class_code,
                (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) AS submitted,
                (SELECT COUNT(*) FROM students st WHERE st.class_id = a.class_id) AS students
             FROM assignments a JOIN classes c ON c.id = a.class_id
             WHERE c.teacher_id = ?`;
    const rows = code
      ? db.prepare(base + ' AND c.code = ? ORDER BY a.created_at DESC LIMIT 100').all(req.uid, code)
      : db.prepare(base + ' ORDER BY a.created_at DESC LIMIT 100').all(req.uid);
    ok(
      res,
      rows.map((r) => ({
        assignmentId: r.id,
        title: r.title,
        vol: r.vol,
        type: r.type,
        typeName: TYPES[r.type] || r.type,
        count: r.count,
        classId: r.class_id,
        classCode: r.class_code,
        className: r.class_name,
        dueAt: r.due_at,
        submitted: r.submitted,
        students: r.students,
        createdAt: r.created_at
      }))
    );
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.get('/api/t/stats', auth('t'), (req, res) => {
  try {
    const id = Number(req.query.assignmentId);
    if (!id) return fail(res, 400, '作业编号不对');
    const a = db.prepare('SELECT a.*, c.name AS class_name FROM assignments a JOIN classes c ON c.id=a.class_id WHERE a.id = ?').get(id);
    if (!a) return fail(res, 404, '作业不存在');
    const students = db.prepare('SELECT id, name FROM students WHERE class_id = ? ORDER BY id').all(a.class_id);
    const subs = db.prepare('SELECT * FROM submissions WHERE assignment_id = ?').all(id);
    const byStudent = new Map(subs.map((s) => [s.student_id, s]));
    const rows = students.map((s) => {
      const sub = byStudent.get(s.id);
      return {
        studentId: s.id,
        name: s.name,
        score: sub ? sub.score : null,
        total: sub ? sub.total : a.count,
        submittedAt: sub ? sub.submitted_at : null,
        durationMs: sub ? sub.duration_ms : null
      };
    });
    const done = rows.filter((r) => r.score !== null);
    const scores = done.map((r) => r.score);
    ok(res, {
      assignmentId: id,
      title: a.title,
      type: a.type,
      typeName: TYPES[a.type] || a.type,
      count: a.count,
      className: a.class_name,
      students: students.length,
      submitted: done.length,
      avg: scores.length ? Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 10) / 10 : 0,
      max: scores.length ? Math.max.apply(null, scores) : 0,
      min: scores.length ? Math.min.apply(null, scores) : 0,
      rows
    });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

/* ---------------------- 老师端：名单 / 撤回 / 导出 ---------------------- */

// 班级学生名单
app.get('/api/t/students', auth('t'), (req, res) => {
  try {
    const code = String(req.query.classCode || '').toUpperCase().trim();
    if (!code) return fail(res, 400, '要指定班级码');
    const cls = db.prepare('SELECT * FROM classes WHERE code = ?').get(code);
    if (!cls) return fail(res, 404, '班级码不对');
    if (cls.teacher_id !== req.uid) return fail(res, 403, '这不是你的班');
    const rows = db
      .prepare(
        `SELECT s.id, s.name, s.created_at,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.student_id = s.id) AS done,
                (SELECT COUNT(*) FROM assignments a WHERE a.class_id = s.class_id) AS total_assign
         FROM students s WHERE s.class_id = ? ORDER BY s.id`
      )
      .all(cls.id);
    ok(
      res,
      rows.map((r) => ({
        studentId: r.id,
        name: r.name,
        joinedAt: r.created_at,
        doneCount: r.done,
        totalCount: r.total_assign
      }))
    );
  } catch (e) {
    fail(res, 500, e.message);
  }
});

// 批量导入名单（老师预置学生，学生端输名字即可对上，避免同名冲突）
app.post('/api/t/students/bulk', auth('t'), (req, res) => {
  try {
    const { classCode, names } = req.body || {};
    const code = String(classCode || '').toUpperCase().trim();
    if (!code) return fail(res, 400, '要指定班级码');
    if (!Array.isArray(names) || !names.length) return fail(res, 400, 'names 要是姓名数组');
    const cls = db.prepare('SELECT * FROM classes WHERE code = ?').get(code);
    if (!cls) return fail(res, 404, '班级码不对');
    if (cls.teacher_id !== req.uid) return fail(res, 403, '这不是你的班');
    const ins = db.prepare('INSERT OR IGNORE INTO students (class_id, name, created_at) VALUES (?,?,?)');
    let added = 0;
    for (const raw of names) {
      const n = String(raw || '').trim().slice(0, 20);
      if (!n) continue;
      const info = ins.run(cls.id, n, now());
      if (info.changes) added++;
    }
    const total = db.prepare('SELECT COUNT(*) AS c FROM students WHERE class_id = ?').get(cls.id).c;
    ok(res, { added, skipped: names.length - added, total });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

// 撤回作业（连带清掉已交记录）
app.delete('/api/t/assign/:id', auth('t'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const a = db
      .prepare('SELECT a.*, c.teacher_id FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?')
      .get(id);
    if (!a) return fail(res, 404, '作业不存在');
    if (a.teacher_id !== req.uid) return fail(res, 403, '这不是你的班');
    db.prepare('DELETE FROM submissions WHERE assignment_id = ?').run(id);
    db.prepare('DELETE FROM assignments WHERE id = ?').run(id);
    ok(res, { assignmentId: id, removed: true });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

// 导出某次作业成绩为 CSV（Excel 直接打开，带 BOM 防中文乱码）
app.get('/api/t/export', auth('t'), (req, res) => {
  try {
    const id = Number(req.query.assignmentId);
    if (!id) return fail(res, 400, '作业编号不对');
    const a = db
      .prepare('SELECT a.*, c.name AS class_name, c.teacher_id FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?')
      .get(id);
    if (!a) return fail(res, 404, '作业不存在');
    if (a.teacher_id !== req.uid) return fail(res, 403, '这不是你的班');
    const students = db.prepare('SELECT id, name FROM students WHERE class_id = ? ORDER BY id').all(a.class_id);
    const subs = db.prepare('SELECT * FROM submissions WHERE assignment_id = ?').all(id);
    const byStudent = new Map(subs.map((s) => [s.student_id, s]));

    const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const lines = [['姓名', '得分', '总分', '得分率', '用时(秒)', '交卷时间'].map(esc).join(',')];
    for (const s of students) {
      const sub = byStudent.get(s.id);
      const rate = sub && sub.total ? Math.round((sub.score / sub.total) * 100) + '%' : '';
      lines.push(
        [
          s.name,
          sub ? sub.score : '',
          sub ? sub.total : a.count,
          rate,
          sub && sub.duration_ms ? Math.round(sub.duration_ms / 100) / 10 : '',
          sub ? sub.submitted_at : '未交'
        ]
          .map(esc)
          .join(',')
      );
    }
    const csv = '\ufeff' + lines.join('\r\n');
    const fn = encodeURIComponent(a.class_name + '-' + a.title + '.csv');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + fn);
    res.send(csv);
  } catch (e) {
    fail(res, 500, e.message);
  }
});

/* ------------------------------ 学生端 ------------------------------ */

app.post('/api/s/join', (req, res) => {
  try {
    const { classCode, name } = req.body || {};
    if (!classCode || !name) return fail(res, 400, '班级码和姓名都要填');
    const cls = db.prepare('SELECT * FROM classes WHERE code = ?').get(String(classCode).toUpperCase().trim());
    if (!cls) return fail(res, 404, '班级码不对，问一下老师');
    const clean = String(name).trim().slice(0, 20);
    let s = db.prepare('SELECT * FROM students WHERE class_id = ? AND name = ?').get(cls.id, clean);
    if (!s) {
      const info = db.prepare('INSERT INTO students (class_id, name, created_at) VALUES (?,?,?)').run(cls.id, clean, now());
      s = { id: Number(info.lastInsertRowid), name: clean };
    }
    ok(res, {
      studentId: s.id,
      name: s.name,
      className: cls.name,
      classCode: cls.code,
      token: signToken('s', s.id)
    });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.get('/api/s/todo', auth('s'), (req, res) => {
  try {
    const s = db.prepare('SELECT * FROM students WHERE id = ?').get(req.uid);
    if (!s) return fail(res, 401, '学生不存在');
    const rows = db.prepare('SELECT * FROM assignments WHERE class_id = ? ORDER BY created_at DESC LIMIT 50').all(s.class_id);
    const out = rows.map((a) => {
      const sub = db.prepare('SELECT score FROM submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, s.id);
      const dueMs = a.due_at ? Date.parse(a.due_at) : null;
      const expired = dueMs !== null && Date.now() > dueMs;
      return {
        assignmentId: a.id,
        title: a.title,
        type: a.type,
        typeName: TYPES[a.type] || a.type,
        count: a.count,
        dueAt: a.due_at || null,
        expired: expired,
        createdAt: a.created_at,
        done: !!sub,
        score: sub ? sub.score : null
      };
    });
    ok(res, out);
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.get('/api/s/paper/:id', auth('s'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(id);
    if (!a) return fail(res, 404, '作业不存在');
    const s = db.prepare('SELECT * FROM students WHERE id = ?').get(req.uid);
    if (!s || s.class_id !== a.class_id) return fail(res, 403, '这不是你们班的作业');
    if (a.due_at && Date.now() > Date.parse(a.due_at)) return fail(res, 403, '这次作业已经截止了');
    const items = JSON.parse(a.items).map((it) => ({
      idx: it.idx,
      wordId: it.wordId,
      lemma: it.lemma,
      phonetic: it.phonetic,
      meaning: it.meaning,
      audioUk: it.audioUk,
      audioUs: it.audioUs,
      options: it.options
    }));
    ok(res, {
      assignmentId: a.id,
      title: a.title,
      vol: a.vol,
      type: a.type,
      typeName: TYPES[a.type] || a.type,
      count: a.count,
      items
    });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

app.post('/api/s/submit', auth('s'), (req, res) => {
  try {
    const { assignmentId, answers, durationMs } = req.body || {};
    const id = Number(assignmentId);
    const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(id);
    if (!a) return fail(res, 404, '作业不存在');
    const exist = db.prepare('SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?').get(id, req.uid);
    if (exist) return fail(res, 409, '这次作业已经交过了');
    if (a.due_at && Date.now() > Date.parse(a.due_at)) return fail(res, 403, '这次作业已经截止了');
    const g = gradePaper(JSON.parse(a.items), answers);
    db.prepare(
      'INSERT INTO submissions (assignment_id, class_id, student_id, score, total, detail, duration_ms, submitted_at) VALUES (?,?,?,?,?,?,?,?)'
    ).run(id, a.class_id, req.uid, g.score, g.total, JSON.stringify(g.detail), Number(durationMs) || 0, now());
    ok(res, { score: g.score, total: g.total, detail: g.detail });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

// 学生自己的信息（App 冷启动恢复登录用）
app.get('/api/s/profile', auth('s'), (req, res) => {
  try {
    const row = db
      .prepare(
        `SELECT s.id, s.name, s.class_id, s.created_at, c.name AS class_name, c.code AS class_code
         FROM students s JOIN classes c ON c.id = s.class_id WHERE s.id = ?`
      )
      .get(req.uid);
    if (!row) return fail(res, 401, '学生不存在');
    ok(res, {
      studentId: row.id,
      name: row.name,
      classId: row.class_id,
      className: row.class_name,
      classCode: row.class_code,
      joinedAt: row.created_at
    });
  } catch (e) {
    fail(res, 500, e.message);
  }
});

// 学生历次成绩（错题本 / 成长曲线用）
app.get('/api/s/history', auth('s'), (req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT sub.id, sub.assignment_id, sub.score, sub.total, sub.duration_ms, sub.submitted_at, sub.detail,
                a.title, a.type, a.vol, a.count
         FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id
         WHERE sub.student_id = ? ORDER BY sub.submitted_at DESC LIMIT 200`
      )
      .all(req.uid);
    ok(
      res,
      rows.map((r) => {
        let wrong = [];
        try {
          wrong = (JSON.parse(r.detail) || [])
            .filter((d) => !d.right)
            .map((d) => ({ lemma: d.lemma, answer: d.answer, got: d.got }));
        } catch (e) {}
        return {
          submissionId: r.id,
          assignmentId: r.assignment_id,
          title: r.title,
          type: r.type,
          vol: r.vol,
          score: r.score,
          total: r.total,
          rate: r.total ? Math.round((r.score / r.total) * 100) : 0,
          durationMs: r.duration_ms,
          submittedAt: r.submitted_at,
          wrong
        };
      })
    );
  } catch (e) {
    fail(res, 500, e.message);
  }
});

/* ------------------------------ 静态站点 ------------------------------ */
app.use(express.static(PUBLIC_DIR, { extensions: ['html'], maxAge: '5m' }));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return fail(res, 404, '接口不存在');
  res.status(404).send('Not Found');
});

app.listen(PORT, () => {
  console.log('[songshu-edu-api] http://127.0.0.1:' + PORT);
  console.log('[songshu-edu-api] db file: ' + DB_FILE);
});

// 备用端口：部分运营商封 80/8080/443，换高位端口绕开。
// 备用端口被占用时只告警，不能影响主端口服务。
if (ALT_PORT && ALT_PORT !== PORT) {
  const altServer = app.listen(ALT_PORT, () => {
    console.log('[songshu-edu-api] alt port: ' + ALT_PORT);
  });
  altServer.on('error', (e) => {
    console.log('[songshu-edu-api] 备用端口 ' + ALT_PORT + ' 不可用（' + e.code + '），主端口照常运行');
  });
}
