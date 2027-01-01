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
  const allowed = ['site_title', 'contact_phone', 'contact_email', 'announcement', 'announcement_visible'];
  for (const k of allowed) {
    if (body[k] !== undefined) setSetting.run(k, String(body[k]).slice(0, 500));
  }
  res.json({ ok: true });
});
/* public settings read (announcement banner etc.) */
app.get('/api/settings', (req, res) => {
  const rows = db.prepare("SELECT key,value FROM settings WHERE key IN ('announcement','announcement_visible','contact_phone','contact_email')").all();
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
<title>BajajCapital — Admin Console</title>
<style>
  :root{--ink:#0F1D3D;--orange:#D9541E;--paper:#F4F5F7;--line:#E2E4E9;--muted:#41507A;--green:#1E6B4F;--red:#B42318}
  *{box-sizing:border-box}
  body{margin:0;font-family:system-ui,Segoe UI,sans-serif;background:var(--paper);color:var(--ink)}
  header{background:var(--ink);color:#fff;padding:14px 24px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;position:sticky;top:0;z-index:10}
  header h1{font-size:1.05rem;margin:0;font-weight:600;margin-right:auto}
  header input{padding:8px 12px;border-radius:8px;border:1px solid #26345C;background:#1A2A52;color:#fff;min-width:160px}
  header button{padding:8px 16px;border-radius:8px;border:none;background:var(--orange);color:#fff;font-weight:600;cursor:pointer}
  main{max-width:1200px;margin:20px auto;padding:0 16px 60px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:20px}
  .card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px}
  .card b{display:block;font-size:1.7rem}
  .card span{font-size:.78rem;color:var(--muted)}
  .bar{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:center}
  .bar input[type=search]{padding:8px 12px;border-radius:8px;border:1px solid var(--line);min-width:220px}
  .bar .spacer{flex:1}
  .bar button{padding:7px 13px;border-radius:999px;border:1px solid var(--line);background:#fff;cursor:pointer;font-weight:500;font-size:.85rem}
  .bar button.on{background:var(--ink);color:#fff;border-color:var(--ink)}
  .bar button.danger{border-color:#F0C8C4;color:var(--red)}
  .bar button.exp{border-color:#CDD5E4;color:var(--muted)}
  table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:.83rem}
  th,td{text-align:left;padding:9px 11px;border-bottom:1px solid var(--line);vertical-align:top}
  th{background:#EEF0F4;font-size:.7rem;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);white-space:nowrap}
  tr:last-child td{border-bottom:none}
  td.wrap{max-width:320px;word-break:break-word}
  .ok{color:var(--green);font-weight:600}.fail{color:var(--red);font-weight:600}
  .empty{padding:28px;text-align:center;color:var(--muted);background:#fff;border:1px solid var(--line);border-radius:12px}
  .acts{white-space:nowrap}
  .acts button{padding:4px 9px;margin-right:4px;border-radius:6px;border:1px solid var(--line);background:#fff;cursor:pointer;font-size:.78rem}
  .acts button.del{color:var(--red);border-color:#F0C8C4}
  dialog{border:none;border-radius:14px;padding:0;box-shadow:0 20px 60px rgba(15,29,61,.3);max-width:560px;width:calc(100% - 32px)}
  dialog::backdrop{background:rgba(15,29,61,.45)}
  .dlg{padding:22px}
  .dlg h2{margin:0 0 14px;font-size:1.05rem}
  .dlg label{display:block;font-size:.78rem;font-weight:600;color:var(--muted);margin:10px 0 4px}
  .dlg input,.dlg textarea,.dlg select{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;font:inherit}
  .dlg textarea{min-height:120px;resize:vertical}
  .dlg .row{display:flex;gap:10px;margin-top:16px;justify-content:flex-end}
  .dlg .row button{padding:8px 18px;border-radius:8px;border:1px solid var(--line);background:#fff;cursor:pointer;font-weight:600}
  .dlg .row button.primary{background:var(--orange);color:#fff;border-color:var(--orange)}
  .toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--ink);color:#fff;padding:10px 20px;border-radius:999px;font-size:.85rem;opacity:0;transition:opacity .25s;pointer-events:none;z-index:99}
  .toast.show{opacity:1}
</style></head><body>
<header>
  <h1>BajajCapital — Admin Console</h1>
  <input id="key" type="password" placeholder="Admin key" value="bajaj-admin">
  <button onclick="boot()">Connect</button>
</header>
<main>
  <div class="cards" id="cards"></div>
  <div class="bar" id="tabs">
    <button data-t="leads" class="on">Leads</button>
    <button data-t="chats">Chat log</button>
    <button data-t="feedback">Feedback</button>
    <button data-t="newsletter">Newsletter</button>
    <button data-t="settings">Site settings</button>
    <span class="spacer"></span>
    <input type="search" id="q" placeholder="Search…" oninput="render()">
    <button class="exp" id="expBtn" onclick="exportCsv()">Export CSV</button>
    <button class="danger" id="clearBtn" onclick="clearChats()" hidden>Clear chat log</button>
  </div>
  <div id="table"><div class="empty">Enter the admin key and press Connect.</div></div>
</main>
<dialog id="dlg"><form method="dialog" class="dlg" id="dlgForm"></form></dialog>
<div class="toast" id="toast"></div>
<script>
let tab='leads', data={leads:[],chats:[],feedback:[],newsletter:[]}, connected=false;
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('show');clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove('show'),2200);}
async function api(path,opts={}){
  const r=await fetch('/api/admin/'+path,Object.assign({headers:{'X-Admin-Key':$('#key').value,'Content-Type':'application/json'}},opts));
  if(r.status===401)throw new Error('Wrong admin key');
  if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||('HTTP '+r.status));}
  return r.json();
}
async function boot(){
  try{
    const stats=await(await fetch('/api/stats')).json();
    connected=true;
    $('#cards').innerHTML=[['Leads',stats.leads],['Chat questions',stats.chats],['Chat errors',stats.chatErrors],['Helpful votes',stats.feedbackHelpful+' / '+stats.feedbackTotal],['Newsletter',stats.newsletter]]
      .map(([l,v])=>'<div class="card"><b>'+v+'</b><span>'+l+'</span></div>').join('');
    data.leads=await api('leads');data.chats=await api('chats');data.feedback=await api('feedback');data.newsletter=await api('newsletter');
    render();toast('Connected');
  }catch(e){$('#table').innerHTML='<div class="empty" style="color:var(--red)">'+esc(e.message)+'</div>';}
}
$('#tabs').addEventListener('click',e=>{
  const b=e.target.closest('button[data-t]');if(!b)return;
  tab=b.dataset.t;
  document.querySelectorAll('#tabs button[data-t]').forEach(x=>x.classList.toggle('on',x===b));
  $('#q').value='';render();
});
function rows(){
  const q=$('#q').value.trim().toLowerCase();
  const src=data[tab]||[];
  return q?src.filter(r=>JSON.stringify(r).toLowerCase().includes(q)):src;
}
function render(){
  if(!connected)return;
  $('#clearBtn').hidden=tab!=='chats';
  $('#expBtn').hidden=tab==='settings';
  if(tab==='settings')return renderSettings();
  const list=rows();
  if(!list.length){$('#table').innerHTML='<div class="empty">Nothing here yet.</div>';return;}
  let html='';
  if(tab==='leads')html=leadsTable(list);
  else if(tab==='chats')html=chatsTable(list);
  else if(tab==='feedback')html=feedbackTable(list);
  else html=newsTable(list);
  $('#table').innerHTML=html;
}
function leadsTable(list){
  return '<table><thead><tr><th>ID</th><th>Date</th><th>Name</th><th>Phone</th><th>Email</th><th>Page</th><th>IP</th><th></th></tr></thead><tbody>'+
  list.map(r=>'<tr><td>'+r.id+'</td><td>'+esc(r.created_at)+'</td><td class="wrap">'+esc(r.name)+'</td><td>'+esc(r.phone)+'</td><td class="wrap">'+esc(r.email)+'</td><td>'+esc(r.page)+'</td><td>'+esc(r.ip)+'</td>'+
  '<td class="acts"><button onclick="editLead('+r.id+')">Edit</button><button class="del" onclick="delRow(\\'leads\\','+r.id+')">Delete</button></td></tr>').join('')+'</tbody></table>';
}
function chatsTable(list){
  return '<table><thead><tr><th>ID</th><th>Date</th><th>Question</th><th>Answer</th><th>Status</th><th>ms</th><th></th></tr></thead><tbody>'+
  list.map(r=>'<tr><td>'+r.id+'</td><td>'+esc(r.created_at)+'</td><td class="wrap">'+esc(r.question)+'</td><td class="wrap">'+esc(String(r.answer||'').slice(0,300))+'</td><td>'+(r.ok?'<span class="ok">ok</span>':'<span class="fail">fail</span>')+'</td><td>'+esc(r.latency_ms)+'</td>'+
  '<td class="acts"><button onclick="editChat('+r.id+')">View/Edit</button><button class="del" onclick="delRow(\\'chats\\','+r.id+')">Delete</button></td></tr>').join('')+'</tbody></table>';
}
function feedbackTable(list){
  return '<table><thead><tr><th>ID</th><th>Date</th><th>Chat</th><th>Vote</th><th>Note</th><th></th></tr></thead><tbody>'+
  list.map(r=>'<tr><td>'+r.id+'</td><td>'+esc(r.created_at)+'</td><td>'+(r.chat_id==null?'—':r.chat_id)+'</td><td>'+(r.helpful?'<span class="ok">👍 helpful</span>':'<span class="fail">👎 not helpful</span>')+'</td><td class="wrap">'+esc(r.note)+'</td>'+
  '<td class="acts"><button onclick="editFeedback('+r.id+')">Edit</button><button class="del" onclick="delRow(\\'feedback\\','+r.id+')">Delete</button></td></tr>').join('')+'</tbody></table>';
}
function newsTable(list){
  return '<table><thead><tr><th>ID</th><th>Date</th><th>Email</th><th>IP</th><th></th></tr></thead><tbody>'+
  list.map(r=>'<tr><td>'+r.id+'</td><td>'+esc(r.created_at)+'</td><td class="wrap">'+esc(r.email)+'</td><td>'+esc(r.ip)+'</td>'+
  '<td class="acts"><button class="del" onclick="delRow(\\'newsletter\\','+r.id+')">Delete</button></td></tr>').join('')+'</tbody></table>';
}
async function delRow(t,id){
  if(!confirm('Delete '+t+' #'+id+'?'))return;
  try{await api(t+'/'+id,{method:'DELETE'});toast('Deleted');boot();}catch(e){toast(e.message);}
}
async function clearChats(){
  if(!confirm('Delete the ENTIRE chat log? This cannot be undone.'))return;
  try{await api('chats',{method:'DELETE'});toast('Chat log cleared');boot();}catch(e){toast(e.message);}
}
/* ---- dialogs ---- */
function openDlg(title,fields,onSave){
  const f=$('#dlgForm');
  f.innerHTML='<h2>'+esc(title)+'</h2>'+fields.map(x=>
    x.type==='textarea'?'<label>'+esc(x.label)+'</label><textarea id="df_'+x.name+'">'+esc(x.value)+'</textarea>'
    :x.type==='select'?'<label>'+esc(x.label)+'</label><select id="df_'+x.name+'">'+x.options+'</select>'
    :'<label>'+esc(x.label)+'</label><input id="df_'+x.name+'" value="'+esc(x.value)+'"'+(x.type==='number'?' type="number"':'')+'>'
  ).join('')+'<div class="row"><button value="cancel">Cancel</button><button class="primary" id="dlgSave">Save</button></div>';
  $('#dlgSave').onclick=async()=>{
    const vals={};fields.forEach(x=>vals[x.name]=document.getElementById('df_'+x.name).value);
    try{await onSave(vals);$('#dlg').close();toast('Saved');boot();}catch(e){toast(e.message);}
  };
  $('#dlg').showModal();
}
function editLead(id){
  const r=data.leads.find(x=>x.id===id);if(!r)return;
  openDlg('Edit lead #'+id,[
    {name:'name',label:'Name',value:r.name},
    {name:'phone',label:'Phone',value:r.phone},
    {name:'email',label:'Email',value:r.email||''}
  ],v=>api('leads/'+id,{method:'PATCH',body:JSON.stringify(v)}));
}
function editChat(id){
  const r=data.chats.find(x=>x.id===id);if(!r)return;
  openDlg('Chat #'+id+' — '+(r.ok?'ok':'fail'),[
    {name:'question',label:'Question',value:r.question},
    {name:'answer',label:'Answer',value:r.answer||'',type:'textarea'},
    {name:'ok',label:'Status',type:'select',value:r.ok,options:'<option value="1"'+(r.ok?' selected':'')+'>ok</option><option value="0"'+(r.ok?'':' selected')+'>fail</option>'}
  ],v=>api('chats/'+id,{method:'PATCH',body:JSON.stringify({question:v.question,answer:v.answer,ok:Number(v.ok)})}));
}
function editFeedback(id){
  const r=data.feedback.find(x=>x.id===id);if(!r)return;
  openDlg('Feedback #'+id,[
    {name:'helpful',label:'Vote',type:'select',value:r.helpful,options:'<option value="1"'+(r.helpful?' selected':'')+'>helpful</option><option value="0"'+(r.helpful?'':' selected')+'>not helpful</option>'},
    {name:'note',label:'Note',value:r.note||'',type:'textarea'}
  ],v=>api('feedback/'+id,{method:'PATCH',body:JSON.stringify({helpful:Number(v.helpful),note:v.note})}));
}
/* ---- settings ---- */
async function renderSettings(){
  let s={};
  try{s=await api('settings');}catch(e){$('#table').innerHTML='<div class="empty" style="color:var(--red)">'+esc(e.message)+'</div>';return;}
  $('#table').innerHTML='<div class="empty" style="text-align:left"><b>Site settings</b> are stored server-side and served at <code>GET /api/settings</code>.<br><br>'+
    '<label style="display:block;font-size:.78rem;font-weight:600;color:var(--muted);margin:8px 0 4px">Announcement banner text</label><input id="st_ann" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:8px" value="'+esc(s.announcement||'')+'">'+
    '<label style="display:block;font-size:.78rem;font-weight:600;color:var(--muted);margin:8px 0 4px">Show announcement</label><select id="st_vis" style="padding:9px;border:1px solid var(--line);border-radius:8px"><option value="1"'+(s.announcement_visible==='0'?'':' selected')+'>Yes</option><option value="0"'+(s.announcement_visible==='0'?' selected':'')+'>No</option></select><br><br>'+
    '<label style="display:block;font-size:.78rem;font-weight:600;color:var(--muted);margin:8px 0 4px">Contact phone</label><input id="st_phone" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:8px" value="'+esc(s.contact_phone||'')+'">'+
    '<label style="display:block;font-size:.78rem;font-weight:600;color:var(--muted);margin:8px 0 4px">Contact email</label><input id="st_email" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:8px" value="'+esc(s.contact_email||'')+'"><br><br>'+
    '<button onclick="saveSettings()" style="padding:9px 20px;border-radius:8px;border:none;background:var(--orange);color:#fff;font-weight:600;cursor:pointer">Save settings</button></div>';
}
async function saveSettings(){
  try{
    await api('settings',{method:'PUT',body:JSON.stringify({announcement:$('#st_ann').value,announcement_visible:$('#st_vis').value,contact_phone:$('#st_phone').value,contact_email:$('#st_email').value})});
    toast('Settings saved');
  }catch(e){toast(e.message);}
}
/* ---- CSV export ---- */
async function exportCsv(){
  const r=await fetch('/api/admin/export/'+tab,{headers:{'X-Admin-Key':$('#key').value}});
  if(!r.ok){toast('Nothing to export');return;}
  const blob=await r.blob();
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='bajaj-'+tab+'.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}
</script>
</body></html>`;