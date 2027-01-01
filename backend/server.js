/* ============================================================
   BajajCapital backend — Express + SQLite
   - POST /api/chat            proxy to ZenithAI workspace + log Q&A
   - POST /api/leads           callback / lead capture
   - POST /api/newsletter      newsletter signup
   - POST /api/feedback        👍/👎 feedback on chat answers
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
const DATA_DIR = process.env.BC_DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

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

/* ---------------- admin dashboard UI ---------------- */
app.get('/admin', (req, res) => {
  res.type('html').send(ADMIN_HTML);
});

/* ---------------- static site ---------------- */
app.use(express.static(ROOT, { extensions: ['html'] }));

app.listen(PORT, () => {
  console.log(`BajajCapital backend on http://localhost:${PORT}`);
  console.log(`  Admin dashboard: http://localhost:${PORT}/admin (key: ${ADMIN_KEY === 'bajaj-admin' ? 'bajaj-admin — change via BC_ADMIN_KEY env var' : '(set)'})`);
  console.log(`  ZenithAI upstream: ${ZENITH_URL} ${ZENITH_KEY ? '(server key set)' : '(uses client X-API-Key)'}`);
});

/* ---------------- dashboard HTML (single file) ---------------- */
const ADMIN_HTML = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BajajCapital — Admin</title>
<style>
  :root{--ink:#0F1D3D;--orange:#D9541E;--paper:#F4F5F7;--line:#E2E4E9;--muted:#41507A}
  *{box-sizing:border-box}body{margin:0;font-family:system-ui,Segoe UI,sans-serif;background:var(--paper);color:var(--ink)}
  header{background:var(--ink);color:#fff;padding:16px 24px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
  header h1{font-size:1.1rem;margin:0;font-weight:600}
  header input{padding:8px 12px;border-radius:8px;border:1px solid #26345C;background:#1A2A52;color:#fff}
  header button{padding:8px 16px;border-radius:8px;border:none;background:var(--orange);color:#fff;font-weight:600;cursor:pointer}
  main{max-width:1100px;margin:24px auto;padding:0 16px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin-bottom:24px}
  .card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px}
  .card b{display:block;font-size:1.8rem}
  .card span{font-size:.8rem;color:var(--muted)}
  nav{display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap}
  nav button{padding:8px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;cursor:pointer;font-weight:500}
  nav button.on{background:var(--ink);color:#fff;border-color:var(--ink)}
  table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:.85rem}
  th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
  th{background:#EEF0F4;font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
  tr:last-child td{border-bottom:none}
  td.q{max-width:340px}td.a{max-width:420px;color:var(--muted)}
  .err{color:#B42318;font-weight:600}
  .empty{padding:32px;text-align:center;color:var(--muted)}
</style></head><body>
<header>
  <h1>BajajCapital — Admin</h1>
  <input id="key" type="password" placeholder="Admin key" value="bajaj-admin">
  <button onclick="load()">Load</button>
</header>
<main>
  <div class="cards" id="cards"></div>
  <nav id="tabs">
    <button data-t="leads" class="on">Leads</button>
    <button data-t="chats">Chat log</button>
    <button data-t="feedback">Feedback</button>
    <button data-t="newsletter">Newsletter</button>
  </nav>
  <div id="table"><div class="empty">Enter the admin key and press Load.</div></div>
</main>
<script>
let tab='leads';
const $=s=>document.querySelector(s);
$('#tabs').addEventListener('click',e=>{if(e.target.dataset.t){tab=e.target.dataset.t;
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on',b===e.target));load();}});
async function api(p){
  const r=await fetch('/api/admin/'+p,{headers:{'X-Admin-Key':$('#key').value}});
  if(r.status===401)throw new Error('Wrong admin key');
  if(!r.ok)throw new Error('HTTP '+r.status);
  return r.json();
}
async function load(){
  try{
    const stats=await(await fetch('/api/stats')).json();
    $('#cards').innerHTML=[['Leads',stats.leads],['Chat questions',stats.chats],['Chat errors',stats.chatErrors],['Helpful votes',stats.feedbackHelpful+' / '+stats.feedbackTotal],['Newsletter',stats.newsletter]]
      .map(([l,v])=>'<div class="card"><b>'+v+'</b><span>'+l+'</span></div>').join('');
    const rows=await api(tab);
    if(!rows.length){$('#table').innerHTML='<div class="empty empty-table">Nothing here yet.</div>';return;}
    const cols={leads:['id','created_at','name','phone','email','page','ip'],
      chats:['id','created_at','question','answer','ok','latency_ms','error'],
      feedback:['id','created_at','chat_id','helpful','note'],
      newsletter:['id','created_at','email','ip']}[tab];
    $('#table').innerHTML='<table><thead><tr>'+cols.map(c=>'<th>'+c+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(r=>'<tr>'+cols.map(c=>{
        let v=r[c];if(v==null)v='';
        if(tab==='chats'&&c==='question')v='<span class="q">'+esc(v)+'</span>';
        if(tab==='chats'&&c==='answer')v='<span class="a">'+esc(String(v))+'</span>';
        if(tab==='chats'&&c==='ok')v=v?'<span style="color:#1E6B4F">ok</span>':'<span class="err">fail</span>';
        return '<td>'+v+'</td>';}).join('')+'</tr>').join('')+'</tbody></table>';
  }catch(e){$('#table').innerHTML='<div class="empty err">'+esc(e.message)+'</div>';}
}
function esc(s){return String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));}
</script>
</body></html>`;