/* ============================================================
   BajajCapital redesign — shared behaviour
   1. Chatbot (rule-based, answers from a knowledge base)
   2. 3D helpers (Three.js scenes, graceful degradation)
   3. Count-up figures
   ============================================================ */

/* ---------------- mobile menu ---------------- */
document.addEventListener('click', e => {
  const t = e.target.closest('.menu-toggle');
  if (!t) return;
  const nav = document.getElementById('mainnav');
  const open = nav.classList.toggle('open');
  t.setAttribute('aria-expanded', open);
});

/* ---------------- count-up figures ---------------- */
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmtIN = n => Math.round(n).toLocaleString('en-IN');
const counters = document.querySelectorAll('[data-count]');
if (counters.length) {
  if (reduceMotion) {
    counters.forEach(el => el.textContent = fmtIN(+el.dataset.count));
  } else {
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        const el = e.target, target = +el.dataset.count, t0 = performance.now();
        const tick = t => {
          const p = Math.min((t - t0) / 1400, 1);
          el.textContent = fmtIN(target * (1 - Math.pow(1 - p, 3)));
          if (p < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        io.unobserve(el);
      });
    }, { threshold: .6 });
    counters.forEach(el => io.observe(el));
  }
}

/* ============================================================
   AI chatbot — answers from the BajajCapital knowledge workspace
   via the ZenithAI workspace API, with keyword fallback offline.
   ============================================================ */
const WORKSPACE_ID = '8c19d1c84f564204897d912ba04b6652';
const API_URL = 'https://zenithai.dil.in/workspace';
const API_KEY_STORE = 'bc_ai_key';

function getApiKey() {
  try {
    const stored = localStorage.getItem(API_KEY_STORE);
    if (stored) return stored;
  } catch {}
  return (window.BC_CONFIG && window.BC_CONFIG.zenithApiKey) || '';
}
function setApiKey(k) {
  try { k ? localStorage.setItem(API_KEY_STORE, k) : localStorage.removeItem(API_KEY_STORE); } catch {}
}

async function askWorkspace(question) {
  const key = getApiKey();
  if (!key) throw new Error('no-key');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_id: WORKSPACE_ID, question }),
      signal: ctrl.signal
    });
    if (res.status === 401 || res.status === 403) throw new Error('bad-key');
    if (!res.ok) throw new Error('http-' + res.status);
    const data = await res.json();
    const answer = data.answer || (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
    if (!answer) throw new Error('empty');
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/* plain-text -> safe HTML: escape, then linkify URLs and **bold** */
function renderAnswer(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(https?:\/\/[^\s)<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/\n/g, '<br>');
}

/* keyword fallback (used when no API key is set or the API is unreachable) */
const KB = [
  { k: ['sip', 'mutual fund', 'mf', 'invest monthly', 'systematic'],
    a: 'You can start a SIP from as little as ₹100/month across 30+ fund houses. Log in to <a href="https://mf.bajajcapital.com/app/#/login" target="_blank" rel="noopener">Ameya</a> or try our <a href="invest.html#tools">SIP calculator</a> to see what your money could grow to.' },
  { k: ['insurance', 'health', 'term', 'policy', 'car insurance', 'bike', 'pet'],
    a: 'BajajCapital Insurance protects over a million families. Health plans save tax under Section 80D; term, motor, two-wheeler and even pet insurance are available. Browse options on <a href="invest.html#insurance">our insurance page</a>.' },
  { k: ['fd', 'fixed deposit', 'deposit', 'interest', 'bond', 'ncd'],
    a: 'We pioneered the Company Fixed Deposit in India in 1965. High-rated corporate FDs and bonds are available at <a href="https://fd.bajajcapital.com/" target="_blank" rel="noopener">fd.bajajcapital.com</a> and <a href="https://bonds.bajajcapital.com/" target="_blank" rel="noopener">bonds.bajajcapital.com</a>.' },
  { k: ['retire', 'retirement', 'nps', 'pension'],
    a: 'A good rule of thumb: replace 70–90% of your pre-retirement income. Try the <a href="invest.html#tools">Retirement Goal calculator</a>, or open an NPS account at <a href="https://nps.bajajcapital.com/" target="_blank" rel="noopener">nps.bajajcapital.com</a>.' },
  { k: ['global', 'us stock', 'etf', 'nri', 'foreign'],
    a: 'Bajaj Capital Global Markets is your gateway to US stocks and ETFs — see <a href="https://globalmarkets.bajajcapital.com/" target="_blank" rel="noopener">globalmarkets.bajajcapital.com</a>. Cross-border wealth planning is handled by our Global Private Wealth team.' },
  { k: ['loan', 'borrow', 'against securities', 'liquidity'],
    a: 'You can borrow against your mutual funds, bonds and shares with a Loan Against Securities — no need to unwind investments. Check eligibility at <a href="https://loan.bajajcapital.com/loan-against-securities" target="_blank" rel="noopener">loan.bajajcapital.com</a>.' },
  { k: ['calculator', 'calculate', 'compute', 'tool'],
    a: 'We have three working calculators on the <a href="invest.html#tools">Invest page</a>: SIP Planner, Lumpsum and Retirement Goal. Move the sliders and watch the numbers update.' },
  { k: ['app', 'download', 'mobile', 'android', 'ios'],
    a: 'The BajajCapital app (Ameya) tracks every holding, policy and renewal in one place. Get it on <a href="https://play.google.com/store/apps/details?id=com.bajajcapital.investments" target="_blank" rel="noopener">Google Play</a> or the <a href="https://apps.apple.com/in/app/ameya/id6741098441" target="_blank" rel="noopener">App Store</a>.' },
  { k: ['login', 'sign in', 'password', 'account'],
    a: 'You can log in to your BajajCapital account at <a href="https://sso.bajajcapital.com/sign-in" target="_blank" rel="noopener">sso.bajajcapital.com</a>. If you cannot access your account, call 1800 313 1231.' },
  { k: ['branch', 'office', 'locate', 'visit', 'address'],
    a: 'We have branches across 100+ cities. Find your nearest one on the <a href="https://www.bajajcapital.com/help-centre" target="_blank" rel="noopener">Help Centre</a>, or call 1800 313 1231 (Mon–Sat, 10 AM – 6 PM).' },
  { k: ['contact', 'call', 'phone', 'email', 'talk', 'advisor', 'callback', 'expert'],
    a: 'You can reach us at <a href="tel:1800313123">1800 313 1231</a> (Mon–Sat, 10 AM – 6 PM), email <a href="mailto:contactus@bajajcapital.com">contactus@bajajcapital.com</a>, or leave your details in the <a href="invest.html#start">callback form</a> and a relationship manager will call you.' },
  { k: ['la premier', 'premier', 'hni', 'elite', 'private wealth'],
    a: 'La Premiér is our exclusive wealth management arm for elite investors — an ET Edge Best Brands winner. Ask about it via the <a href="invest.html#start">callback form</a> and we will connect you with a dedicated relationship manager.' },
  { k: ['about', 'history', 'founded', 'story', 'experience', 'old'],
    a: 'BajajCapital was founded in 1964 with India\u2019s first Investment Centre in New Delhi. We pioneered the Company Fixed Deposit in 1965 and today advise 41 lakh+ investors across 100+ cities. Read the full <a href="about.html">story here</a>.' },
  { k: ['hello', 'hi', 'hey', 'namaste'],
    a: 'Namaste! I am the BajajCapital assistant. Ask me about SIPs, insurance, fixed deposits, retirement, loans or how to contact an advisor.' },
];

const FALLBACK = 'I can help with mutual funds & SIP, insurance, fixed deposits & bonds, retirement & NPS, global investing, loans, calculators, the app, or contacting an advisor. What would you like to know?';

function botAnswer(text) {
  const t = text.toLowerCase();
  let best = null, bestScore = 0;
  for (const entry of KB) {
    const score = entry.k.reduce((s, kw) => t.includes(kw) ? s + kw.length : s, 0);
    if (score > bestScore) { bestScore = score; best = entry; }
  }
  return best ? best.a : FALLBACK;
}

function initChatbot() {
  const fab = document.getElementById('chat-fab');
  const panel = document.getElementById('chat-panel');
  if (!fab || !panel) return;
  const log = document.getElementById('chat-log');
  const input = document.getElementById('chat-input');
  let greeted = false;

  const add = (html, who) => {
    const div = document.createElement('div');
    div.className = 'msg ' + who;
    div.innerHTML = html;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  };

  const typing = () => {
    const div = add('<span class="dots"><i></i><i></i><i></i></span>', 'bot');
    return div;
  };

  const ask = async text => {
    text = text.trim();
    if (!text) return;
    add(text.replace(/&/g, '&amp;').replace(/</g, '&lt;'), 'user');
    input.value = '';
    const pending = typing();
    try {
      const answer = await askWorkspace(text);
      pending.innerHTML = renderAnswer(answer);
      log.scrollTop = log.scrollHeight;
    } catch (err) {
      pending.remove();
      if (err.message === 'no-key') {
        add('I am running in offline mode (no API key set). Here is what I know from my keyword guide:', 'bot');
        add(botAnswer(text), 'bot');
        add('For full AI answers, an administrator can set the workspace API key in the browser console with:<br><code>localStorage.setItem(\'bc_ai_key\', \'YOUR_KEY\')</code>', 'bot');
      } else if (err.message === 'bad-key') {
        add('The workspace API key was rejected. Please check the key and try again.', 'bot');
      } else {
        add('I could not reach the knowledge workspace just now. Here is the offline answer:', 'bot');
        add(botAnswer(text), 'bot');
      }
    }
  };

  const open = () => {
    panel.hidden = false;
    if (!greeted) {
      greeted = true;
      add(getApiKey()
        ? 'Namaste! I answer from the BajajCapital knowledge workspace. Ask me anything about our products and services.'
        : 'Namaste! I am the BajajCapital assistant (offline mode). Ask me about SIPs, insurance, fixed deposits, retirement, loans or how to contact an advisor.', 'bot');
    }
    input.focus();
  };
  const close = () => { panel.hidden = true; };

  fab.addEventListener('click', () => panel.hidden ? open() : close());
  document.getElementById('chat-close').addEventListener('click', close);
  document.getElementById('chat-send').addEventListener('click', () => ask(input.value));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') ask(input.value); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });

  document.querySelectorAll('.chat-chips button').forEach(b =>
    b.addEventListener('click', () => ask(b.dataset.q)));
}
document.addEventListener('DOMContentLoaded', initChatbot);

/* ============================================================
   3D helpers — Three.js scenes with graceful degradation.
   Each scene: window.__scene3D(id, mountEl, buildFn)
   buildFn(THREE) returns { scene, camera, tick(t) }
   ============================================================ */
window.scene3D = function (id, mountSel, buildFn) {
  const mount = document.querySelector(mountSel);
  if (!mount) return;
  if (typeof THREE === 'undefined') { mount.innerHTML = '<div class="scene-fallback">3D view unavailable offline — the content below works as normal.</div>'; return; }
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);
    renderer.domElement.classList.add('scene');

    const built = buildFn(THREE);
    const { scene, camera, tick } = built;
    let w = 0, h = 0;

    const resize = () => {
      w = mount.clientWidth; h = mount.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    new ResizeObserver(resize).observe(mount);

    if (reduceMotion) {
      tick(0);
      renderer.render(scene, camera);
    } else {
      const clock = new THREE.Clock();
      let visible = true;
      new IntersectionObserver(es => { visible = es[0].isIntersecting; }, { threshold: 0 }).observe(mount);
      renderer.setAnimationLoop(() => {
        if (!visible) return;
        tick(clock.getElapsedTime());
        renderer.render(scene, camera);
      });
    }
    window['__scene3D_' + id] = true;
  } catch (err) {
    mount.innerHTML = '<div class="scene-fallback">3D view unavailable on this device — everything else works as normal.</div>';
  }
};
