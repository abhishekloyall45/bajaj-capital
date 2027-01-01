/* ============================================================
   BajajCapital backend â€” Express + SQLite
   - POST /api/chat            proxy to ZenithAI workspace + log Q&A
   - POST /api/leads           callback / lead capture
   - POST /api/newsletter      newsletter signup
   - POST /api/feedback        ðŸ‘/ðŸ‘Ž feedback on chat answers
   - GET  /api/stats           dashboard counters
   - GET  /api/admin/leads|chats|feedback|newsletter   (admin key)
   - GET  /admin               dashboard UI
   Serves the static site too, so one process runs everything.
   ============================================================ */
const path = require('path');
const fs = require('fs');
const express = require('express');
const Database = require('better-sqlite3');

const PORT = process.env.PORT || 8080;
const ADMIN_KEY = process.env.BC_ADMIN_KEY || 'bajaj-admin';
const ZENITH_URL = process.env.ZENITH_URL || 'https://zenithai.dil.in/workspace';
const ZENITH_KEY = process.env.ZENITH_API_KEY || '';
const WORKSPACE_ID = process.env.ZENITH_WORKSPACE_ID || '8c19d1c84f564204897d912ba04b6652';

const ROOT = path.resolve(__dirname, '..');
/* better-sqlite3 needs a writable disk. Vercel serverless only allows /tmp,
   so on serverless the DB lives there (ephemeral while the instance is warm). */
const SERVERLESS = !!process.env.VERCEL;
const DATA_DIR = process.env.BC_DATA_DIR || (SERVERLESS ? '/tmp' : path.join(__dirname, 'data'));
if (!fs.existsSync(DATA_DIR)) { try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {} }

/* ---------------- database ---------------- */
const db = new Database(path.join(DATA_DIR, 'bajaj.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT NOT NULL,
    page TEXT,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session TEXT,
    question TEXT NOT NULL,
    answer TEXT,
    lang TEXT,
    ok INTEGER,
    latency_ms INTEGER,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER,
    helpful INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS newsletter (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(email)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const insLead = db.prepare('INSERT INTO leads (name,email,phone,page,ip) VALUES (?,?,?,?,?)');
const insChat = db.prepare('INSERT INTO chats (session,question,answer,lang,ok,latency_ms,error) VALUES (?,?,?,?,?,?,?)');
const insFeedback = db.prepare('INSERT INTO feedback (chat_id,helpful,note) VALUES (?,?,?)');
const insNewsletter = db.prepare('INSERT OR IGNORE INTO newsletter (email,ip) VALUES (?,?)');

/* ---------------- app ---------------- */
const app = express();
app.use(express.json({ limit: '256kb' }));

/* CORS for the static GitHub Pages site calling this API */
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, X-Admin-Key');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const clientIp = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';

/* ---------------- chat proxy + logging ---------------- */
app.post('/api/chat', async (req, res) => {
  const started = Date.now();
  const question = String((req.body && req.body.question) || '').slice(0, 4000);
  const session = String((req.body && req.body.session) || '').slice(0, 64);
  if (!question) return res.status(400).json({ error: 'question required' });

  const key = req.headers['x-api-key'] || ZENITH_KEY;
  if (!key) {
    insChat.run(session, question, null, null, 0, Date.now() - started, 'no-key');
    return res.status(503).json({ error: 'AI workspace not configured' });
  }
  try {
    const upstream = await fetch(ZENITH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
      body: JSON.stringify({ workspace_id: WORKSPACE_ID, question })
    });
    const text = await upstream.text();
    let answer = null;
    try {
      const data = JSON.parse(text);
      answer = data.answer || (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || null;
    } catch { /* non-JSON body */ }
    const ok = upstream.ok && answer ? 1 : 0;
    const info = insChat.run(session, question, answer, null, ok, Date.now() - started, upstream.ok ? null : 'http-' + upstream.status);
    if (upstream.ok && answer) {
      try {
        const data = JSON.parse(text);
        data.id = Number(info.lastInsertRowid);
        res.status(200).set('Content-Type', 'application/json').send(JSON.stringify(data));
        return;
      } catch { /* fall through, send raw */ }
    }
    res.status(upstream.status).set('Content-Type', 'application/json').send(text);
  } catch (err) {
    insChat.run(session, question, null, null, 0, Date.now() - started, String(err.message || err).slice(0, 200));
    res.status(502).json({ error: 'upstream unreachable', message: String(err.message || err) });
  }
});

/* ---------------- leads ---------------- */
app.post('/api/leads', (req, res) => {
  const name = String((req.body && req.body.name) || '').trim().slice(0, 120);
  const email = String((req.body && req.body.email) || '').trim().slice(0, 200);
  const phone = String((req.body && req.body.phone) || '').replace(/[\s-]/g, '').slice(0, 20);
  const page = String((req.body && req.body.page) || '').slice(0, 200);
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.' });
  if (!/^(\+91)?[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  const info = insLead.run(name, email || null, phone, page, clientIp(req));
  res.status(201).json({ ok: true, id: info.lastInsertRowid });
});

/* ---------------- newsletter ---------------- */
app.post('/api/newsletter', (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  insNewsletter.run(email, clientIp(req));
  res.status(201).json({ ok: true });
});

/* ---------------- feedback ---------------- */
app.post('/api/feedback', (req, res) => {
  const chatId = Number(req.body && req.body.chat_id) || null;
  const helpful = req.body && Number(req.body.helpful) === 1 ? 1 : 0;
  const note = String((req.body && req.body.note) || '').slice(0, 1000);
  insFeedback.run(chatId, helpful, note || null);
  res.status(201).json({ ok: true });
});

/* ---------------- stats (public counters) ---------------- */
app.get('/api/stats', (req, res) => {
  const one = sql => db.prepare(sql).get();
  res.json({
    leads: one('SELECT COUNT(*) n FROM leads').n,
    chats: one('SELECT COUNT(*) n FROM chats').n,
    chatErrors: one('SELECT COUNT(*) n FROM chats WHERE ok=0').n,
    feedbackHelpful: one('SELECT COUNT(*) n FROM feedback WHERE helpful=1').n,
    feedbackTotal: one('SELECT COUNT(*) n FROM feedback').n,
    newsletter: one('SELECT COUNT(*) n FROM newsletter').n
  });
});

/* ---------------- admin ---------------- */
const requireAdmin = (req, res, next) => {
  if ((req.headers['x-admin-key'] || req.query.key) !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
};
app.get('/api/admin/leads', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 500').all());
});
app.get('/api/admin/chats', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT id,session,question,answer,lang,ok,latency_ms,error,created_at FROM chats ORDER BY id DESC LIMIT 500').all());
});
app.get('/api/admin/feedback', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM feedback ORDER BY id DESC LIMIT 500').all());
});
app.get('/api/admin/newsletter', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM newsletter ORDER BY id DESC LIMIT 500').all());
});

/* ---- admin write operations (full management) ---- */
const updLead = db.prepare('UPDATE leads SET name=?, email=?, phone=? WHERE id=?');
const delLead = db.prepare('DELETE FROM leads WHERE id=?');
const updChat = db.prepare('UPDATE chats SET question=?, answer=?, ok=? WHERE id=?');
const delChat = db.prepare('DELETE FROM chats WHERE id=?');
const updFeedback = db.prepare('UPDATE feedback SET helpful=?, note=? WHERE id=?');
const delFeedback = db.prepare('DELETE FROM feedback WHERE id=?');
const delNewsletter = db.prepare('DELETE FROM newsletter WHERE id=?');
const getSetting = db.prepare('SELECT value FROM settings WHERE key=?');
const setSetting = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');

app.patch('/api/admin/leads/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM leads WHERE id=?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const name = String(((req.body && req.body.name) ?? row.name)).trim().slice(0, 120);
  const email = String(((req.body && req.body.email) ?? row.email) || '').trim().slice(0, 200);
  const phone = String(((req.body && req.body.phone) ?? row.phone) || '').replace(/[\s-]/g, '').slice(0, 20);
  if (name.length < 2) return res.status(400).json({ error: 'name too short' });
  if (!/^(\+91)?[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'invalid phone' });
  updLead.run(name, email || null, phone, id);
  res.json({ ok: true });
});
app.delete('/api/admin/leads/:id', requireAdmin, (req, res) => {
  delLead.run(Number(req.params.id));
  res.json({ ok: true });
});
app.patch('/api/admin/chats/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM chats WHERE id=?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const question = String(((req.body && req.body.question) ?? row.question)).slice(0, 4000);
  const answer = String(((req.body && req.body.answer) ?? row.answer) || '').slice(0, 20000);
  const ok = req.body && req.body.ok !== undefined ? (Number(req.body.ok) === 1 ? 1 : 0) : row.ok;
  updChat.run(question, answer || null, ok, id);
  res.json({ ok: true });
});
app.delete('/api/admin/chats/:id', requireAdmin, (req, res) => {
  delChat.run(Number(req.params.id));
  res.json({ ok: true });
});
app.delete('/api/admin/chats', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM chats').run();
  res.json({ ok: true });
});
app.patch('/api/admin/feedback/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM feedback WHERE id=?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const helpful = req.body && req.body.helpful !== undefined ? (Number(req.body.helpful) === 1 ? 1 : 0) : row.helpful;
  const note = String(((req.body && req.body.note) ?? row.note) || '').slice(0, 1000);
  updFeedback.run(helpful, note || null, id);
  res.json({ ok: true });
});
app.delete('/api/admin/feedback/:id', requireAdmin, (req, res) => {
  delFeedback.run(Number(req.params.id));
  res.json({ ok: true });
});
app.delete('/api/admin/newsletter/:id', requireAdmin, (req, res) => {
  delNewsletter.run(Number(req.params.id));
  res.json({ ok: true });
});

/* ---- site settings (editable from admin) ---- */
app.get('/api/admin/settings', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT key,value FROM settings').all();
  res.json(Object.fromEntries(rows.map(r => [r.key, r.value])));
});
app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const body = req.body || {};
  const allowed = ['site_title', 'contact_phone', 'contact_email', 'announcement', 'announcement_visible',
    'home_title', 'home_sub', 'home_cta', 'invest_title', 'invest_sub', 'about_title', 'about_sub'];
  for (const k of allowed) {
    if (body[k] !== undefined) setSetting.run(k, String(body[k]).slice(0, 500));
  }
  res.json({ ok: true });
});
/* public settings read (announcement banner, page headlines etc.) */
app.get('/api/settings', (req, res) => {
  const rows = db.prepare("SELECT key,value FROM settings WHERE key IN ('announcement','announcement_visible','contact_phone','contact_email','home_title','home_sub','home_cta','invest_title','invest_sub','about_title','about_sub')").all();
  res.json(Object.fromEntries(rows.map(r => [r.key, r.value])));
});

/* ---- CSV export ---- */
const csvEscape = v => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
app.get('/api/admin/export/:table', requireAdmin, (req, res) => {
  const table = req.params.table;
  const map = {
    leads: 'SELECT id,created_at,name,phone,email,page,ip FROM leads ORDER BY id DESC',
    chats: 'SELECT id,created_at,session,question,answer,ok,latency_ms,error FROM chats ORDER BY id DESC',
    feedback: 'SELECT id,created_at,chat_id,helpful,note FROM feedback ORDER BY id DESC',
    newsletter: 'SELECT id,created_at,email,ip FROM newsletter ORDER BY id DESC'
  };
  if (!map[table]) return res.status(404).json({ error: 'unknown table' });
  const rows = db.prepare(map[table]).all();
  if (!rows.length) return res.status(404).json({ error: 'no data' });
  const cols = Object.keys(rows[0]);
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => csvEscape(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bajaj-' + table + '.csv"');
  res.send('\uFEFF' + csv);
});

/* ---------------- admin dashboard UI ---------------- */
app.get('/admin', (req, res) => {
  res.type('html').send(ADMIN_HTML);
});

/* ---------------- static site & listen ---------------- */
if (!SERVERLESS) {
  app.use(express.static(ROOT, { extensions: ['html'] }));
  app.listen(PORT, () => {
  console.log(`BajajCapital backend on http://localhost:${PORT}`);
  console.log(`  Admin dashboard: http://localhost:${PORT}/admin (key: ${ADMIN_KEY === 'bajaj-admin' ? 'bajaj-admin â€” change via BC_ADMIN_KEY env var' : '(set)'})`);
  console.log(`  ZenithAI upstream: ${ZENITH_URL} ${ZENITH_KEY ? '(server key set)' : '(uses client X-API-Key)'}`);
  });
} else {
  module.exports = app;
}

/* ---------------- dashboard HTML (single file) ---------------- */
const ADMIN_HTML = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BajajCapital — Admin</title>
<style>
  :root{
    --green:#2FB56B;--green-deep:#1E9A57;--green-dark:#178047;
    --ink:#1F2A37;--muted:#6B7280;--line:#E5E7EB;--bg:#F3F4F6;--card:#FFFFFF;
    --blue:#2563EB;--red:#DC2626;--amber:#F59E0B;--pink:#E0447C;--teal:#0EA5A5;
    --sidebar-w:230px;
  }
  *{box-sizing:border-box}
  body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--ink);font-size:14px}
  /* ---------- login gate ---------- */
  #gate{position:fixed;inset:0;background:linear-gradient(135deg,#1E9A57,#7CCB51);display:grid;place-items:center;z-index:100}
  #gate .box{background:#fff;border-radius:16px;padding:36px;width:min(360px,90vw);box-shadow:0 24px 64px rgba(0,0,0,.25);text-align:center}
  #gate h1{margin:0 0 6px;font-size:1.3rem}
  #gate p{margin:0 0 18px;color:var(--muted);font-size:.85rem}
  #gate input{width:100%;padding:11px 14px;border:1px solid var(--line);border-radius:10px;font:inherit;margin-bottom:12px}
  #gate button{width:100%;padding:11px;border:none;border-radius:10px;background:var(--green);color:#fff;font-weight:600;font-size:1rem;cursor:pointer}
  #gate .err{color:var(--red);font-size:.8rem;min-height:1.2em;margin-bottom:8px}
  /* ---------- layout ---------- */
  #app{display:none}
  .layout{display:grid;grid-template-columns:var(--sidebar-w) 1fr;min-height:100vh}
  aside{background:linear-gradient(180deg,#2FB56B 0%,#6FBF4F 100%);color:#fff;padding:18px 0;position:sticky;top:0;height:100vh;overflow-y:auto}
  aside .logo{font-family:Georgia,serif;font-style:italic;font-weight:700;font-size:1.5rem;padding:0 22px 18px;border-bottom:1px solid rgba(255,255,255,.25);margin-bottom:10px}
  aside .group{font-size:.66rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;opacity:.75;padding:16px 22px 6px}
  aside a{display:flex;align-items:center;gap:10px;color:#fff;text-decoration:none;padding:9px 22px;font-size:.88rem;border-left:3px solid transparent;cursor:pointer}
  aside a:hover{background:rgba(255,255,255,.12)}
  aside a.on{background:rgba(255,255,255,.22);border-left-color:#fff;font-weight:600}
  aside .ico{width:18px;text-align:center;opacity:.9}
  main{padding:0}
  /* topbar */
  .topbar{background:#fff;border-bottom:1px solid var(--line);padding:14px 26px;display:flex;align-items:center;gap:14px;position:sticky;top:0;z-index:10}
  .topbar h1{font-size:1.15rem;margin:0;font-weight:600}
  .topbar .sub{color:var(--muted);font-size:.8rem;margin:2px 0 0}
  .topbar .spacer{flex:1}
  .pill{padding:7px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;cursor:pointer;font-size:.8rem;font-weight:600;color:var(--ink)}
  .pill.primary{background:var(--blue);border-color:var(--blue);color:#fff}
  .pill.green{background:var(--green);border-color:var(--green);color:#fff}
  .pill.danger{background:#fff;border-color:#F3C1C1;color:var(--red)}
  .content{padding:22px 26px 60px;max-width:1280px}
  /* stat cards */
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:16px;margin-bottom:20px}
  .stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;display:flex;gap:14px;align-items:center}
  .stat .bubble{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;font-size:1.2rem;color:#fff;flex:none}
  .stat b{display:block;font-size:1.6rem;line-height:1.1}
  .stat span{font-size:.78rem;color:var(--muted)}
  .stat .delta{font-size:.72rem;font-weight:600}
  .up{color:var(--green-deep)}.down{color:var(--red)}
  /* panels */
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
  .grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:16px}
  @media(max-width:900px){.grid2,.grid3{grid-template-columns:1fr}.layout{grid-template-columns:1fr}aside{position:static;height:auto}}
  .panel{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
  .panel .head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line)}
  .panel .head h2{font-size:.95rem;margin:0;font-weight:600;flex:1}
  .panel .head .dot{width:10px;height:10px;border-radius:50%}
  .panel .body{padding:16px 18px}
  /* tables */
  table{width:100%;border-collapse:collapse;font-size:.82rem}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
  th{font-size:.68rem;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);background:#FAFAFB}
  tr:last-child td{border-bottom:none}
  td.wrap{max-width:300px;word-break:break-word}
  .ok{color:var(--green-deep);font-weight:600}.fail{color:var(--red);font-weight:600}
  .empty{padding:26px;text-align:center;color:var(--muted)}
  .search{padding:7px 12px;border:1px solid var(--line);border-radius:8px;font:inherit;min-width:200px}
  /* bars & sparkline */
  .bars{display:flex;align-items:flex-end;gap:6px;height:120px;padding-top:8px}
  .bars .b{flex:1;background:linear-gradient(180deg,#2FB56B,#7CCB51);border-radius:6px 6px 0 0;min-height:2px;position:relative}
  .bars .b:hover::after{content:attr(data-n);position:absolute;top:-22px;left:50%;transform:translateX(-50%);background:var(--ink);color:#fff;font-size:.68rem;padding:2px 7px;border-radius:6px;white-space:nowrap}
  .barlabels{display:flex;gap:6px;margin-top:6px}
  .barlabels span{flex:1;text-align:center;font-size:.62rem;color:var(--muted)}
  .progress{height:8px;background:#EEF0F4;border-radius:99px;overflow:hidden;margin-top:6px}
  .progress i{display:block;height:100%;background:var(--blue);border-radius:99px}
  /* timeline */
  .timeline{list-style:none;margin:0;padding:0;max-height:300px;overflow-y:auto}
  .timeline li{display:flex;gap:10px;padding:8px 0;border-bottom:1px dashed var(--line);font-size:.82rem;align-items:baseline}
  .timeline li:last-child{border-bottom:none}
  .timeline .tdot{width:9px;height:9px;border-radius:50%;flex:none;margin-top:4px}
  .timeline .t{flex:1}
  .timeline .when{color:var(--muted);font-size:.7rem;white-space:nowrap}
  .badge{display:inline-block;font-size:.62rem;font-weight:700;padding:2px 7px;border-radius:99px;background:#FDE8EF;color:var(--pink);margin-left:6px}
  .badge.g{background:#E4F6EC;color:var(--green-dark)}
  /* forms */
  label.f{display:block;font-size:.72rem;font-weight:700;color:var(--muted);margin:12px 0 4px;text-transform:uppercase;letter-spacing:.04em}
  input.f,textarea.f,select.f{width:100%;padding:9px 12px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff}
  textarea.f{min-height:110px;resize:vertical}
  .row{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
  /* toast */
  .toast{position:fixed;bottom:22px;right:22px;background:var(--ink);color:#fff;padding:11px 20px;border-radius:10px;font-size:.85rem;opacity:0;transform:translateY(8px);transition:.25s;pointer-events:none;z-index:99}
  .toast.show{opacity:1;transform:none}
  /* dialog */
  dialog{border:none;border-radius:14px;padding:0;box-shadow:0 24px 64px rgba(0,0,0,.3);width:min(560px,calc(100vw - 32px))}
  dialog::backdrop{background:rgba(15,23,42,.5)}
  .dlg{padding:22px}
  .dlg h2{margin:0 0 6px;font-size:1.05rem}
  .dlg .row{justify-content:flex-end}
  .dlg .row button{padding:8px 18px;border-radius:9px;border:1px solid var(--line);background:#fff;cursor:pointer;font-weight:600}
  .dlg .row button.primary{background:var(--green);color:#fff;border-color:var(--green)}
  .view{display:none}
  .view.on{display:block}
</style></head><body>

<div id="gate">
  <div class="box">
    <h1>BajajCapital Admin</h1>
    <p>Sign in to manage the website</p>
    <div class="err" id="gateErr"></div>
    <input id="gateKey" type="password" placeholder="Admin key" onkeydown="if(event.key==='Enter')signin()">
    <button onclick="signin()">Sign in</button>
  </div>
</div>

<div id="app">
<div class="layout">
  <aside>
    <div class="logo">Bajaj Capital</div>
    <div class="group">Dashboard</div>
    <a data-v="overview" class="on"><span class="ico">◧</span> Overview</a>
    <div class="group">Manage</div>
    <a data-v="leads"><span class="ico">☎</span> Leads</a>
    <a data-v="chats"><span class="ico">💬</span> Chat log</a>
    <a data-v="feedback"><span class="ico">👍</span> Feedback</a>
    <a data-v="newsletter"><span class="ico">✉</span> Newsletter</a>
    <div class="group">Website content</div>
    <a data-v="content"><span class="ico">✎</span> Page content</a>
    <a data-v="settings"><span class="ico">⚙</span> Settings</a>
    <div class="group">Data</div>
    <a onclick="exportCsv()"><span class="ico">⬇</span> Export CSV</a>
    <a onclick="signout()" style="margin-top:20px"><span class="ico">⏻</span> Sign out</a>
  </aside>
  <main>
    <div class="topbar">
      <div>
        <h1 id="pageTitle">Overview</h1>
        <p class="sub" id="pageSub">Live activity across the website</p>
      </div>
      <div class="spacer"></div>
      <input class="search" id="q" placeholder="Search…" oninput="renderTable()">
      <button class="pill danger" id="clearBtn" onclick="clearChats()" hidden>Clear chat log</button>
      <button class="pill green" onclick="boot()" title="Refresh">⟳ Refresh</button>
    </div>
    <div class="content">

      <!-- OVERVIEW -->
      <section class="view on" id="v-overview">
        <div class="stats" id="statCards"></div>
        <div class="grid2">
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--green)"></span><h2>Activity — last 14 days</h2></div>
            <div class="body">
              <div class="bars" id="actBars"></div>
              <div class="barlabels" id="actLabels"></div>
            </div>
          </div>
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--blue)"></span><h2>Latest activity</h2></div>
            <div class="body"><ul class="timeline" id="timeline"></ul></div>
          </div>
        </div>
        <div class="grid2">
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--amber)"></span><h2>Top chat questions</h2></div>
            <div class="body" id="topQ"></div>
          </div>
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--pink)"></span><h2>Chat health</h2></div>
            <div class="body" id="chatHealth"></div>
          </div>
        </div>
      </section>

      <!-- LEADS -->
      <section class="view" id="v-leads">
        <div class="panel"><div class="body" id="t-leads"></div></div>
      </section>

      <!-- CHATS -->
      <section class="view" id="v-chats">
        <div class="panel"><div class="body" id="t-chats"></div></div>
      </section>

      <!-- FEEDBACK -->
      <section class="view" id="v-feedback">
        <div class="panel"><div class="body" id="t-feedback"></div></div>
      </section>

      <!-- NEWSLETTER -->
      <section class="view" id="v-newsletter">
        <div class="panel"><div class="body" id="t-newsletter"></div></div>
      </section>

      <!-- PAGE CONTENT -->
      <section class="view" id="v-content">
        <div class="grid2">
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--green)"></span><h2>Home page (index.html)</h2></div>
            <div class="body" id="c-index"></div>
          </div>
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--blue)"></span><h2>Invest page (invest.html)</h2></div>
            <div class="body" id="c-invest"></div>
          </div>
        </div>
        <div class="grid2">
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--amber)"></span><h2>About page (about.html)</h2></div>
            <div class="body" id="c-about"></div>
          </div>
          <div class="panel">
            <div class="head"><span class="dot" style="background:var(--pink)"></span><h2>Global (all pages)</h2></div>
            <div class="body" id="c-global"></div>
          </div>
        </div>
        <p style="color:var(--muted);font-size:.78rem">Content edits are stored on the server and applied to the site via <code>GET /api/content</code>. The GitHub Pages site fetches these on load; the locally-served site applies them instantly.</p>
      </section>

      <!-- SETTINGS -->
      <section class="view" id="v-settings">
        <div class="panel" style="max-width:640px">
          <div class="head"><span class="dot" style="background:var(--green)"></span><h2>Site settings</h2></div>
          <div class="body" id="c-settings"></div>
        </div>
      </section>

    </div>
  </main>
</div>
</div>

<dialog id="dlg"><form method="dialog" class="dlg" id="dlgForm"></form></dialog>
<div class="toast" id="toast"></div>

<script>
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
let view='overview', data={leads:[],chats:[],feedback:[],newsletter:[]}, content={};
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('show');clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove('show'),2200);}
function hdrs(){return {'X-Admin-Key':$('#gateKey').value||localStorage.getItem('bc_admin_key')||'','Content-Type':'application/json'};}
async function api(path,opts={}){
  const r=await fetch('/api/admin/'+path,Object.assign({headers:hdrs()},opts));
  if(r.status===401){signout();throw new Error('Wrong admin key');}
  if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||('HTTP '+r.status));}
  return r.json();
}

/* ---------- auth ---------- */
async function signin(){
  const k=$('#gateKey').value;
  try{
    const r=await fetch('/api/admin/leads',{headers:{'X-Admin-Key':k}});
    if(r.status===401){$('#gateErr').textContent='Wrong admin key.';return;}
    localStorage.setItem('bc_admin_key',k);
    $('#gate').style.display='none';$('#app').style.display='block';
    boot();loadContent();
  }catch(e){$('#gateErr').textContent='Cannot reach server.';}
}
function signout(){localStorage.removeItem('bc_admin_key');$('#gate').style.display='';$('#app').style.display='none';$('#gateErr').textContent='';}

/* ---------- nav ---------- */
const TITLES={overview:['Overview','Live activity across the website'],leads:['Leads','Callback requests from the website'],chats:['Chat log','Every question asked to the AI assistant'],feedback:['Feedback','👍 / 👎 votes on AI answers'],newsletter:['Newsletter','Email subscribers'],content:['Page content','Edit what visitors see on each page'],settings:['Settings','Contact details and announcement banner']};
$$('aside a[data-v]').forEach(a=>a.addEventListener('click',()=>{
  view=a.dataset.v;
  $$('aside a[data-v]').forEach(x=>x.classList.toggle('on',x===a));
  $$('.view').forEach(v=>v.classList.remove('on'));
  $('#v-'+view).classList.add('on');
  $('#pageTitle').textContent=TITLES[view][0];
  $('#pageSub').textContent=TITLES[view][1];
  $('#q').value='';$('#clearBtn').hidden=view!=='chats';
  renderTable();
}));

/* ---------- boot ---------- */
async function boot(){
  try{
    const stats=await(await fetch('/api/stats')).json();
    data.leads=await api('leads');data.chats=await api('chats');data.feedback=await api('feedback');data.newsletter=await api('newsletter');
    renderOverview(stats);renderTable();toast('Connected');
  }catch(e){toast(e.message);}
}

/* ---------- overview ---------- */
function renderOverview(stats){
  const today=new Date().toISOString().slice(0,10);
  const leadsToday=data.leads.filter(l=>(l.created_at||'').startsWith(today)).length;
  const chatsToday=data.chats.filter(c=>(c.created_at||'').startsWith(today)).length;
  const helpful=data.feedback.filter(f=>f.helpful===1).length;
  const rate=stats.feedbackTotal?Math.round(helpful/stats.feedbackTotal*100):0;
  $('#statCards').innerHTML=[
    ['☎','var(--amber)',stats.leads,'Total leads','+'+leadsToday+' today','up'],
    ['💬','var(--pink)',stats.chats,'Chat questions','+'+chatsToday+' today','up'],
    ['⚠','var(--red)',stats.chatErrors,'Chat errors',stats.chatErrors?'needs attention':'all good',stats.chatErrors?'down':'up'],
    ['👍','var(--green)',rate+'%','Answer satisfaction',helpful+' of '+stats.feedbackTotal+' votes','up'],
    ['✉','var(--blue)',stats.newsletter,'Newsletter','subscribers','up']
  ].map(([ico,col,big,lab,delta,dir])=>
    '<div class="stat"><div class="bubble" style="background:'+col+'">'+ico+'</div><div><b>'+big+'</b><span>'+lab+'</span><div class="delta '+dir+'">'+delta+'</div></div></div>').join('');

  /* 14-day activity bars (leads + chats combined) */
  const days=[];for(let i=13;i>=0;i--){const d=new Date(Date.now()-i*864e5);days.push(d.toISOString().slice(0,10));}
  const counts=days.map(day=>data.leads.filter(l=>(l.created_at||'').startsWith(day)).length+data.chats.filter(c=>(c.created_at||'').startsWith(day)).length);
  const max=Math.max(1,...counts);
  $('#actBars').innerHTML=counts.map((n,i)=>'<div class="b" style="height:'+Math.max(3,n/max*100)+'%" data-n="'+days[i]+': '+n+'"></div>').join('');
  $('#actLabels').innerHTML=days.map((d,i)=>'<span>'+(i%2?d.slice(5):'')+'</span>').join('');

  /* timeline: latest 12 events */
  const ev=[
    ...data.leads.slice(0,20).map(l=>({t:'Lead: <b>'+esc(l.name)+'</b> ('+esc(l.phone)+')',w:l.created_at,c:'var(--amber)'})),
    ...data.chats.slice(0,20).map(c=>({t:'Chat: '+esc(String(c.question).slice(0,60))+(c.ok?'':' <span class="badge">fail</span>'),w:c.created_at,c:c.ok?'var(--green)':'var(--red)'})),
    ...data.newsletter.slice(0,10).map(n=>({t:'Newsletter: '+esc(n.email),w:n.created_at,c:'var(--blue)'}))
  ].sort((a,b)=>(b.w||'').localeCompare(a.w||'')).slice(0,12);
  $('#timeline').innerHTML=ev.length?ev.map(e=>'<li><span class="tdot" style="background:'+e.c+'"></span><span class="t">'+e.t+'</span><span class="when">'+esc((e.w||'').slice(5,16))+'</span></li>').join(''):'<div class="empty">No activity yet.</div>';

  /* top questions */
  const freq={};data.chats.forEach(c=>{const q=String(c.question).toLowerCase().slice(0,60);freq[q]=(freq[q]||0)+1;});
  const top=Object.entries(freq).sort((a,b)=>b[1]-a[1]).slice(0,6);
  const tmax=Math.max(1,...top.map(x=>x[1]));
  $('#topQ').innerHTML=top.length?top.map(([q,n])=>'<div style="margin-bottom:10px"><div style="display:flex;justify-content:space-between;font-size:.8rem"><span>'+esc(q)+'</span><b>'+n+'</b></div><div class="progress"><i style="width:'+(n/tmax*100)+'%"></i></div></div>').join(''):'<div class="empty">No questions yet.</div>';

  /* chat health */
  const lat=data.chats.map(c=>c.latency_ms).filter(x=>x!=null);
  const avg=lat.length?Math.round(lat.reduce((a,b)=>a+b,0)/lat.length):0;
  $('#chatHealth').innerHTML=
    '<div style="display:flex;gap:18px;flex-wrap:wrap">'+
    [['Avg latency',avg+' ms'],['Success rate',(stats.chats?Math.round((stats.chats-stats.chatErrors)/stats.chats*100):0)+'%'],['Errors',stats.chatErrors],['Sessions',new Set(data.chats.map(c=>c.session)).size]]
    .map(([l,v])=>'<div style="flex:1;min-width:110px;background:#FAFAFB;border:1px solid var(--line);border-radius:10px;padding:12px;text-align:center"><b style="font-size:1.3rem;display:block">'+v+'</b><span style="font-size:.72rem;color:var(--muted)">'+l+'</span></div>').join('')+'</div>';
}

/* ---------- tables ---------- */
function filtered(){
  const q=$('#q').value.trim().toLowerCase();
  const src=data[view]||[];
  return q?src.filter(r=>JSON.stringify(r).toLowerCase().includes(q)):src;
}
function renderTable(){
  if(view==='overview'||view==='content'||view==='settings')return;
  const list=filtered();
  if(view==='leads')$('#t-leads').innerHTML=tbl(['ID','Date','Name','Phone','Email','Page','IP',''],list.map(r=>[r.id,esc(r.created_at),esc(r.name),esc(r.phone),esc(r.email),esc(r.page),esc(r.ip),acts('leads',r.id)]));
  else if(view==='chats')$('#t-chats').innerHTML=tbl(['ID','Date','Question','Answer','Status','ms',''],list.map(r=>[r.id,esc(r.created_at),'<span class="wrap">'+esc(String(r.question).slice(0,120))+'</span>',esc(String(r.answer||'').slice(0,200)),r.ok?'<span class="ok">ok</span>':'<span class="fail">fail</span>',esc(r.latency_ms),acts('chats',r.id)]));
  else if(view==='feedback')$('#t-feedback').innerHTML=tbl(['ID','Date','Chat','Vote','Note',''],list.map(r=>[r.id,esc(r.created_at),r.chat_id==null?'—':r.chat_id,r.helpful?'<span class="ok">👍 helpful</span>':'<span class="fail">👎 not helpful</span>',esc(r.note),acts('feedback',r.id)]));
  else $('#t-newsletter').innerHTML=tbl(['ID','Date','Email','IP',''],list.map(r=>[r.id,esc(r.created_at),esc(r.email),esc(r.ip),'<button class="pill danger" onclick="delRow(\\'newsletter\\','+r.id+')">Delete</button>']));
}
function tbl(headers,rows){
  if(!rows.length)return '<div class="empty">Nothing here yet.</div>';
  return '<table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}
function acts(t,id){return '<button class="pill" onclick="editRow(\\''+t+'\\','+id+')">Edit</button> <button class="pill danger" onclick="delRow(\\''+t+'\\','+id+')">Delete</button>';}
async function delRow(t,id){
  if(!confirm('Delete '+t+' #'+id+'?'))return;
  try{await api(t+'/'+id,{method:'DELETE'});toast('Deleted');boot();}catch(e){toast(e.message);}
}
async function clearChats(){
  if(!confirm('Delete the ENTIRE chat log?'))return;
  try{await api('chats',{method:'DELETE'});toast('Chat log cleared');boot();}catch(e){toast(e.message);}
}
function editRow(t,id){
  if(t==='leads'){const r=data.leads.find(x=>x.id===id);openDlg('Edit lead #'+id,[['name','Name',r.name],['phone','Phone',r.phone],['email','Email',r.email||'']],v=>api('leads/'+id,{method:'PATCH',body:JSON.stringify(v)}));}
  else if(t==='chats'){const r=data.chats.find(x=>x.id===id);openDlg('Chat #'+id,[['question','Question',r.question],['answer','Answer',r.answer||'',1],['ok','Status','']],v=>api('chats/'+id,{method:'PATCH',body:JSON.stringify({question:v.question,answer:v.answer,ok:Number(v.ok||1)})}),r);}
  else{const r=data.feedback.find(x=>x.id===id);openDlg('Feedback #'+id,[['helpful','Vote',''],['note','Note',r.note||'',1]],v=>api('feedback/'+id,{method:'PATCH',body:JSON.stringify({helpful:Number(v.helpful),note:v.note})}),r);}
}
function openDlg(title,fields,onSave,rec){
  const f=$('#dlgForm');
  f.innerHTML='<h2>'+esc(title)+'</h2>'+fields.map(([name,label,val,isTa])=>{
    if(name==='ok')return '<label class="f">'+label+'</label><select class="f" id="df_'+name+'"><option value="1"'+(rec&&rec.ok?' selected':'')+'>ok</option><option value="0"'+(rec&&!rec.ok?' selected':'')+'>fail</option></select>';
    if(name==='helpful')return '<label class="f">'+label+'</label><select class="f" id="df_'+name+'"><option value="1"'+(rec&&rec.helpful?' selected':'')+'>helpful</option><option value="0"'+(rec&&!rec.helpful?' selected':'')+'>not helpful</option></select>';
    return isTa?'<label class="f">'+label+'</label><textarea class="f" id="df_'+name+'">'+esc(val)+'</textarea>':'<label class="f">'+label+'</label><input class="f" id="df_'+name+'" value="'+esc(val)+'">';
  }).join('')+'<div class="row"><button value="cancel">Cancel</button><button class="primary" id="dlgSave">Save</button></div>';
  $('#dlgSave').onclick=async()=>{
    const vals={};fields.forEach(([name])=>vals[name]=document.getElementById('df_'+name).value);
    try{await onSave(vals);$('#dlg').close();toast('Saved');boot();}catch(e){toast(e.message);}
  };
  $('#dlg').showModal();
}

/* ---------- page content ---------- */
const CONTENT_FIELDS={
  index:[['home_title','Hero headline','text'],['home_sub','Hero sub-headline','textarea'],['home_cta','Hero button text','text']],
  invest:[['invest_title','Invest page headline','text'],['invest_sub','Invest page sub-headline','textarea']],
  about:[['about_title','About page headline','text'],['about_sub','About page sub-headline','textarea']],
  global:[['announcement','Announcement banner','text'],['announcement_visible','Show banner','select'],['contact_phone','Contact phone','text'],['contact_email','Contact email','text']]
};
async function loadContent(){
  try{
    const s=await api('settings');
    content=Object.assign({},s);
    renderContentEditors();
  }catch(e){toast(e.message);}
}
function renderContentEditors(){
  for(const [page,fields] of Object.entries(CONTENT_FIELDS)){
    const el=$('#c-'+page);if(!el)continue;
    el.innerHTML=fields.map(([key,label,type])=>{
      const val=content[key]||'';
      if(type==='select')return '<label class="f">'+label+'</label><select class="f" id="ct_'+key+'"><option value="1"'+(val==='0'?'':' selected')+'>Yes</option><option value="0"'+(val==='0'?' selected':'')+'>No</option></select>';
      if(type==='textarea')return '<label class="f">'+label+'</label><textarea class="f" id="ct_'+key+'">'+esc(val)+'</textarea>';
      return '<label class="f">'+label+'</label><input class="f" id="ct_'+key+'" value="'+esc(val)+'">';
    }).join('')+'<div class="row"><button class="pill green" onclick="saveContent(\\''+page+'\\')">Save '+page+'</button></div>';
  }
  const st=$('#c-settings');
  if(st)st.innerHTML='<p style="color:var(--muted)">Content fields now live under <b>Website content → Page content</b>.<br>Announcement banner, contact phone and email are edited on the Global panel.</p>';
}
async function saveContent(page){
  const body={};
  CONTENT_FIELDS[page].forEach(([key])=>{const el=document.getElementById('ct_'+key);if(el)body[key]=el.value;});
  try{await api('settings',{method:'PUT',body:JSON.stringify(body)});toast('Saved — live site updates on next page load');loadContent();}catch(e){toast(e.message);}
}

/* ---------- CSV ---------- */
async function exportCsv(){
  const t=['leads','chats','feedback','newsletter'];
  for(const name of t){
    try{
      const r=await fetch('/api/admin/export/'+name,{headers:hdrs()});
      if(!r.ok)continue;
      const blob=await r.blob();const a=document.createElement('a');
      a.href=URL.createObjectURL(blob);a.download='bajaj-'+name+'.csv';a.click();URL.revokeObjectURL(a.href);
      await new Promise(res=>setTimeout(res,300));
    }catch{}
  }
  toast('Exports downloaded');
}

/* auto-login if key stored */
window.addEventListener('load',async()=>{
  const k=localStorage.getItem('bc_admin_key');
  if(k){$('#gateKey').value=k;try{await api('leads');$('#gate').style.display='none';$('#app').style.display='block';boot();loadContent();}catch{}}
});
</script>
</body></html>`;