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
/* Chat goes through the local backend (backend/server.js) which proxies to
   ZenithAI, logs Q&A and returns the log id. Falls back to direct call. */
const API_URL = (window.BC_CONFIG && window.BC_CONFIG.apiUrl) || 'http://localhost:8080/api/chat';
const API_KEY_STORE = 'bc_ai_key';
let lastChatId = null;
const chatSession = (function () {
  let s = null;
  try {
    s = sessionStorage.getItem('bc_chat_session');
    if (!s) { s = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); sessionStorage.setItem('bc_chat_session', s); }
  } catch {}
  return s;
})();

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

async function askWorkspace(question, hindi) {
  const key = getApiKey();
  if (!key) throw new Error('no-key');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_id: WORKSPACE_ID, question: buildPrompt(question, hindi), session: chatSession }),
      signal: ctrl.signal
    });
    if (res.status === 401 || res.status === 403) throw new Error('bad-key');
    if (!res.ok) throw new Error('http-' + res.status);
    const data = await res.json();
    const answer = data.answer || (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
    if (!answer) throw new Error('empty');
    lastChatId = data.id || null;
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/* ---- trilingual (Hindi / Hinglish / English) support ---- */
const HINDI = /\p{Script=Devanagari}/u;
/* Hinglish cue words: common Hindi words written in Latin script */
const HINGLISH = /\b(kya|kaise|kyon|kyu|kyun|kitna|kitne|chahiye|batao|bataiye|bataie|hai|hain|tha|thi|nahi|karo|karein|kar|kaun|kab|mera|meri|apka|apni|aapka|aapki|paisa|paise|bachat|niivesh|nivesh|yojana|yojana|kimat|rate|dam|dham|kripya|krpa|krpya|mujhe|mjh|tumhe|tumh|uske|uski|uska|voh|vah|yeh|yah|wo|woh|isse|usase|usme|isme|kuch|kch|bahut|bohot|thoda|thora|zyada|jyada|kam|kam|sab|sbb|koi|koy|kuchh|kchh|kya|kya)\b/i;

function detectHindi(text) {
  if (HINDI.test(text)) return true;
  const words = text.trim().split(/\s+/);
  if (words.length < 2) return false;
  const hits = words.filter(w => HINGLISH.test(w)).length;
  return hits / Math.min(words.length, 6) > 0.25;
}

/* ---- scraped-site retrieval (assets/js/knowledge.js -> window.BC_KB) ----
   Score the user's question against the bajajcapital.com pages we captured,
   pick the best-matching section, and hand the AI a tight excerpt so answers
   stay grounded in real site content. */

/* The scraped pages all share the site's mega-menu/nav text. Remove lines
   that repeat on nearly every page (>= 12 of 20), unless the line looks like
   real content (long sentence). This keeps topic-specific nav like
   "Loan Against Securities" when it only appears on a few pages. */
(function pruneBoilerplate() {
  const pages = window.BC_KB;
  if (!pages || !pages.length) return;
  const freq = new Map();
  for (const p of pages) {
    const seen = new Set();
    for (const line of p.text.split('\n')) {
      const k = line.trim();
      if (k.length < 3 || k.length > 90) continue;
      if (seen.has(k)) continue;
      seen.add(k);
      freq.set(k, (freq.get(k) || 0) + 1);
    }
  }
  /* short menu labels that appear on >= 12 pages are nav chrome */
  const isChrome = k => {
    const n = freq.get(k) || 0;
    if (n >= 12 && k.length <= 40) return true;
    if (n >= 8 && k.length <= 25) return true;
    return false;
  };
  const NOISE = /By continuing to use this Site|you acknowledge and consent to receiving|cookie policy|privacy policy|terms (and|&) conditions/i;
  for (const p of pages) {
    p.text = p.text.split('\n').filter(line => {
      const k = line.trim();
      if (k.length < 3) return true;
      if (NOISE.test(k)) return false;
      if (isChrome(k)) return false;
      return true;
    }).join('\n');
  }
})();

function kbTokenize(query) {
  const stop = new Set(['what', 'when', 'where', 'which', 'about', 'the', 'for', 'and', 'how', 'why', 'can', 'could', 'would', 'should', 'is', 'are', 'do', 'does', 'did', 'i', 'my', 'me', 'we', 'you', 'a', 'an', 'in', 'on', 'of', 'to', 'at', 'it', 'this', 'that', 'kya', 'kaun', 'kaise', 'kyon', 'kyu', 'kyun', 'kitna', 'kitne', 'batao', 'bataiye', 'bataie', 'mujhe', 'chahiye', 'hai', 'hain', 'tha', 'thi', 'ke', 'ka', 'ki', 'ko', 'se', 'mein', 'par', 'aur', 'kar', 'karo', 'karein', 'krpa', 'kripya', 'dil']);
  return query.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 2 && !stop.has(w));
}

function kbSearch(query) {
  const pages = window.BC_KB;
  if (!pages || !pages.length) return null;
  const words = kbTokenize(query);
  if (!words.length) return null;
  const scored = pages.map(p => {
    const title = p.title.toLowerCase();
    const summary = p.summary.toLowerCase();
    const hay = p.text.toLowerCase();
    let score = 0;
    for (const w of words) {
      /* stem English words to a prefix so "investments" matches "invest" */
      const stem = w.length >= 5 ? w.slice(0, w.length - 2) : w;
      const re = new RegExp(stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
      const hits = (hay.match(re) || []).length;
      let s = Math.min(hits, 30) * (w.length >= 6 ? 3 : 2);
      if (title.includes(w)) s += 40;
      if (summary.includes(w)) s += 15;
      score += s;
    }
    /* short questions match little text overall — damp pages with huge
       bodies so a focused page wins on term density */
    const density = score / (1 + p.text.length / 4000);
    return { p, score: density };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  /* require a reasonable margin over the runner-up to trust the match */
  if (scored.length > 1 && scored[1].score > 0 && scored[0].score < scored[1].score * 0.5) return null;
  return scored[0].p;
}

/* boilerplate lines that appear on every scraped page — never excerpt them */
const KB_NOISE = /cookie|acknowledge and consent|By continuing|Terms & Conditions|Terms and Conditions|Privacy Policy|consent and agree|Select a product|Email Address|Mobile Number|\(optional\)|Continue$/i;

/* Return the top 2-3 most relevant paragraphs from a page, stitched together.
   Gives the AI more context to produce a richer, more accurate answer. */
function kbExcerpt(page, query, maxParas = 3) {
  const words = kbTokenize(query).filter(w => w.length > 3);
  const paras = page.text.split('\n').filter(l => l.length > 40 && !KB_NOISE.test(l));
  if (!paras.length) return '';
  /* score each paragraph by keyword overlap */
  const scored = paras.map(para => {
    const low = para.toLowerCase();
    let s = 0;
    for (const w of words) if (low.includes(w)) s++;
    return { para, score: s };
  }).sort((a, b) => b.score - a.score);
  /* take top N paragraphs, deduplicate near-identical ones */
  const picked = [];
  for (const { para } of scored) {
    if (picked.length >= maxParas) break;
    const isDupe = picked.some(p => {
      const a = para.slice(0, 80).toLowerCase();
      const b = p.slice(0, 80).toLowerCase();
      return a === b;
    });
    if (!isDupe) picked.push(para);
  }
  return picked.join('\n\n').slice(0, 2200);
}

/* Detect greetings (hi, hello, namaste, etc.) */
function isGreeting(text) {
  const t = text.trim().toLowerCase();
  return /^(hi|hello|hey|namaste|namaskar|good morning|good afternoon|good evening|greetings|yo|sup|hola|salaam|sat sri akal)\b/i.test(t);
}

/* Detect document requests (PPT, PDF, doc, file, download, share document) */
function isDocumentRequest(text) {
  const t = text.toLowerCase();
  return /\b(ppt|pptx|pdf|doc|docx|document|file|download|share.*document|send.*file|attachment|spreadsheet|excel|xlsx)\b/i.test(t);
}

/* Build the question sent to the workspace: ask in the user's language,
   with an explicit instruction so the AI replies in kind, plus grounded
   context from bajajcapital.com when we have a confident match. */
function buildPrompt(text, hindi) {
  /* Handle greetings */
  if (isGreeting(text)) {
    return hindi
      ? 'नमस्ते! मैं बजाज कैपिटल का सहायक हूँ। मैं म्यूचुअल फंड, SIP, बीमा, एफडी, बॉन्ड, सेवानिवृत्ति योजना, लोन, या सलाहकार से संपर्क में आपकी मदद कर सकता हूँ। आप क्या जानना चाहेंगे?'
      : 'Hello! I am the BajajCapital assistant. I can help you with mutual funds, SIP, insurance, fixed deposits, bonds, retirement planning, loans, or connecting with an advisor. What would you like to know?';
  }

  /* Refuse document requests */
  if (isDocumentRequest(text)) {
    return hindi
      ? 'मैं दस्तावेज साझा नहीं कर सकता। मैं आपकी म्यूचुअल फंड, SIP, बीमा, एफडी, बॉन्ड, सेवानिवृत्ति, लोन, या सलाहकार से संपर्क के बारे में जानकारी प्रदान कर सकता हूँ। कृपया अपने वित्तीय प्रश्न पूछें।'
      : 'I am not allowed to share documents. I can provide information about mutual funds, SIP, insurance, fixed deposits, bonds, retirement planning, loans, or connecting with an advisor. Please ask your financial question.';
  }

  let prompt = text;
  const page = kbSearch(text);
  if (page) {
    prompt += '\n\n[Context from bajajcapital.com — ' + page.title.replace(/`/g, '') + ' (' + page.url + '):\n' + kbExcerpt(page, text, 3) + ']';
  }
  const langInstruction = hindi
    ? '\n\n(कृपया सीधा और विस्तृत जवाब दें — 2-4 वाक्यों में। कभी न लिखें: "दस्तावेजों के आधार पर", "प्रदान किए गए दस्तावेजों में", "दस्तावेजों में जानकारी नहीं है", "workspace documents", या कोई भी वाक्य जो दस्तावेजों, workspace, या प्रदान की गई जानकारी का ज़िक्र करे। बस सीधा जवाब दें।)'
    : '\n\n(Answer directly and helpfully in 2-4 sentences. NEVER write phrases like "The provided documents do not contain", "Based on the documents", "According to the provided context", "The documents do not specify", "workspace documents", or any phrase that mentions documents, workspace, context, or provided information. Just answer the question as if you are a knowledgeable BajajCapital representative.)';
  return prompt + langInstruction;
}

/* Detect if text is Hinglish (Hindi words in Latin script) */
function isHinglish(text) {
  const words = text.trim().split(/\s+/);
  if (words.length < 2) return false;
  const hits = words.filter(w => HINGLISH.test(w)).length;
  return hits / words.length > 0.3;
}

/* plain-text -> safe HTML: escape, then linkify URLs and **bold** */
function renderAnswer(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(https?:\/\/[^\s)<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/\n/g, '<br>');
}

/* keyword fallback (used when no API key is set or the API is unreachable).
   Each entry: k = keywords (English + Hinglish + Devanagari), a = English, h = Hindi */
const KB = [
  { k: ['sip', 'mutual fund', 'mf', 'invest monthly', 'systematic', 'सिप', 'म्यूचुअल', 'निवेश', 'नivesh'],
    a: 'You can start a SIP from as little as ₹100/month across 30+ fund houses. Log in to <a href="https://mf.bajajcapital.com/app/#/login" target="_blank" rel="noopener">Ameya</a> or try our <a href="invest.html#tools">SIP calculator</a> to see what your money could grow to.',
    h: 'आप ₹100/महीने से SIP शुरू कर सकते हैं — 30+ फंड हाउस में। <a href="https://mf.bajajcapital.com/app/#/login" target="_blank" rel="noopener">Ameya</a> में लॉग इन करें या हमारा <a href="invest.html#tools">SIP कैलकुलेटर</a> आज़माएँ।' },
  { k: ['insurance', 'health', 'term', 'policy', 'car insurance', 'bike', 'pet', 'बीमा', 'स्वास्थ्य', 'टर्म', 'पालतू'],
    a: 'BajajCapital Insurance protects over a million families. Health plans save tax under Section 80D; term, motor, two-wheeler and even pet insurance are available. Browse options on <a href="invest.html#insurance">our insurance page</a>.',
    h: 'बजपक कैपिटल बीमा 10 लाख से अधिक परिवारों की सुरक्षा करता है। हेल्थ प्लान में धारा 80D के तहत टैक्स बचत होती है; टर्म, मोटर, दोपहिया और पालतू बीमा उपलब्ध है। <a href="invest.html#insurance">हमारे बीमा पेज</a> पर देखें।' },
  { k: ['fd', 'fixed deposit', 'deposit', 'interest', 'bond', 'ncd', 'एफडी', 'मुद्रा', 'बॉन्ड', 'ब्याज'],
    a: 'We pioneered the Company Fixed Deposit in India in 1965. High-rated corporate FDs and bonds are available at <a href="https://fd.bajajcapital.com/" target="_blank" rel="noopener">fd.bajajcapital.com</a> and <a href="https://bonds.bajajcapital.com/" target="_blank" rel="noopener">bonds.bajajcapital.com</a>.',
    h: 'हमने 1965 में भारत में कंपनी एफडी का आविष्कार किया। उच्च-रेटेड कंपनी एफडी और बॉन्ड <a href="https://fd.bajajcapital.com/" target="_blank" rel="noopener">fd.bajajcapital.com</a> और <a href="https://bonds.bajajcapital.com/" target="_blank" rel="noopener">bonds.bajajcapital.com</a> पर उपलब्ध हैं।' },
  { k: ['retire', 'retirement', 'nps', 'pension', 'सेवानिवृत्ति', 'पेंशन', 'Retirement'],
    a: 'A good rule of thumb: replace 70–90% of your pre-retirement income. Try the <a href="invest.html#tools">Retirement Goal calculator</a>, or open an NPS account at <a href="https://nps.bajajcapital.com/" target="_blank" rel="noopener">nps.bajajcapital.com</a>.',
    h: 'एक अच्छा नियम: सेवानिवृत्ति से पहले की आय का 70–90% replace करें। <a href="invest.html#tools">Retirement Goal कैलकुलेटर</a> आज़माएँ, या <a href="https://nps.bajajcapital.com/" target="_blank" rel="noopener">nps.bajajcapital.com</a> पर NPS खाता खोलें।' },
  { k: ['global', 'us stock', 'etf', 'nri', 'foreign', 'वैश्विक', 'अमेरिकी', 'एनआरआई'],
    a: 'Bajaj Capital Global Markets is your gateway to US stocks and ETFs — see <a href="https://globalmarkets.bajajcapital.com/" target="_blank" rel="noopener">globalmarkets.bajajcapital.com</a>. Cross-border wealth planning is handled by our Global Private Wealth team.',
    h: 'बजपक कैपिटल ग्लोबल मार्केट्स अमेरिकी स्टॉक्स और ETFs का द्वार है — <a href="https://globalmarkets.bajajcapital.com/" target="_blank" rel="noopener">globalmarkets.bajajcapital.com</a> देखें। अंतरराष्ट्रीय संपदा योजना हमारी Global Private Wealth टीम करती है।' },
  { k: ['loan', 'borrow', 'against securities', 'liquidity', 'लोन', 'कर्ज', 'उधार'],
    a: 'You can borrow against your mutual funds, bonds and shares with a Loan Against Securities — no need to unwind investments. Check eligibility at <a href="https://loan.bajajcapital.com/loan-against-securities" target="_blank" rel="noopener">loan.bajajcapital.com</a>.',
    h: 'आप अपने म्यूचुअल फंड, बॉन्ड और शेयरों पर लोन ले सकते हैं — निवेश तोड़ने की ज़रूरत नहीं। <a href="https://loan.bajajcapital.com/loan-against-securities" target="_blank" rel="noopener">loan.bajajcapital.com</a> पर पात्रता जांचें।' },
  { k: ['calculator', 'calculate', 'compute', 'tool', 'कैलकुलेटर', 'गणना'],
    a: 'We have three working calculators on the <a href="invest.html#tools">Invest page</a>: SIP Planner, Lumpsum and Retirement Goal. Move the sliders and watch the numbers update.',
    h: 'हमारे <a href="invest.html#tools">Invest पेज</a> पर तीन कैलकुलेटर हैं: SIP Planner, Lumpsum और Retirement Goal। स्लाइडर घुमाएँ और नतीजे देखें।' },
  { k: ['app', 'download', 'mobile', 'android', 'ios', 'ऐप', 'एप्लिकेशन', 'डाउनलोड'],
    a: 'The BajajCapital app (Ameya) tracks every holding, policy and renewal in one place. Get it on <a href="https://play.google.com/store/apps/details?id=com.bajajcapital.investments" target="_blank" rel="noopener">Google Play</a> or the <a href="https://apps.apple.com/in/app/ameya/id6741098441" target="_blank" rel="noopener">App Store</a>.',
    h: 'बजपक कैपिटल ऐप (Ameya) हर होल्डिंग, पॉलिसी और रिन्यूअल एक जगह ट्रैक करता है। <a href="https://play.google.com/store/apps/details?id=com.bajajcapital.investments" target="_blank" rel="noopener">Google Play</a> या <a href="https://apps.apple.com/in/app/ameya/id6741098441" target="_blank" rel="noopener">App Store</a> पर पाएँ।' },
  { k: ['login', 'sign in', 'password', 'account', 'लॉगिन', 'खाता', 'पासवर्ड'],
    a: 'You can log in to your BajajCapital account at <a href="https://sso.bajajcapital.com/sign-in" target="_blank" rel="noopener">sso.bajajcapital.com</a>. If you cannot access your account, call 1800 313 1231.',
    h: 'आप <a href="https://sso.bajajcapital.com/sign-in" target="_blank" rel="noopener">sso.bajajcapital.com</a> पर लॉग इन कर सकते हैं। खाते में समस्या हो तो 1800 313 1231 पर कॉल करें।' },
  { k: ['branch', 'office', 'locate', 'visit', 'address', 'शाखा', 'दफ्तर', 'पता'],
    a: 'We have branches across 100+ cities. Find your nearest one on the <a href="https://www.bajajcapital.com/help-centre" target="_blank" rel="noopener">Help Centre</a>, or call 1800 313 1231 (Mon–Sat, 10 AM – 6 PM).',
    h: 'हमारी 100+ शहरों में शाखाएँ हैं। नज़दीकी शाखा <a href="https://www.bajajcapital.com/help-centre" target="_blank" rel="noopener">Help Centre</a> पर खोजें, या 1800 313 1231 पर कॉल करें (सोम–शनि, सुबह 10–शाम 6)।' },
  { k: ['contact', 'call', 'phone', 'email', 'talk', 'advisor', 'callback', 'expert', 'संपर्क', 'कॉल', 'सलाहकार'],
    a: 'You can reach us at <a href="tel:1800313123">1800 313 1231</a> (Mon–Sat, 10 AM – 6 PM), email <a href="mailto:contactus@bajajcapital.com">contactus@bajajcapital.com</a>, or leave your details in the <a href="invest.html#start">callback form</a> and a relationship manager will call you.',
    h: 'हमसे <a href="tel:1800313123">1800 313 1231</a> (सोम–शनि, 10 AM–6 PM), <a href="mailto:contactus@bajajcapital.com">contactus@bajajcapital.com</a> पर ईमेल, या <a href="invest.html#start">कॉलबैक फॉर्म</a> में विवरण भरें — रिलेशनशिप मैनेजर कॉल करेगा।' },
  { k: ['la premier', 'premier', 'hni', 'elite', 'private wealth', 'ला प्रीमियर'],
    a: 'La Premiér is our exclusive wealth management arm for elite investors — an ET Edge Best Brands winner. Ask about it via the <a href="invest.html#start">callback form</a> and we will connect you with a dedicated relationship manager.',
    h: 'La Premiér अभिजात निवेशकों के लिए हमारा विशेष संपदा प्रबंधन wing है — ET Edge Best Brands विजेता। <a href="invest.html#start">कॉलबैक फॉर्म</a> से जानें।' },
  { k: ['about', 'history', 'founded', 'story', 'experience', 'old', 'इतिहास', 'कंपनी', 'स्थापना'],
    a: 'BajajCapital was founded in 1964 with India\u2019s first Investment Centre in New Delhi. We pioneered the Company Fixed Deposit in 1965 and today advise 41 lakh+ investors across 100+ cities. Read the full <a href="about.html">story here</a>.',
    h: 'बजपक कैपिटल की स्थापना 1964 में नई दिल्ली में भारत का पहला इन्वेस्टमेंट सेंटर खोलकर हुई थी। हमने 1965 में कंपनी एफडी का आविष्कार किया और आज 100+ शहरों में 41 लाख+ निवेशकों को सलाह देते हैं। पूरी <a href="about.html">कहानी यहाँ</a> पढ़ें।' },
  { k: ['hello', 'hi', 'hey', 'namaste', 'नमस्ते', 'नमस्कार', 'हेलो'],
    a: 'Namaste! I am the BajajCapital assistant. Ask me about SIPs, insurance, fixed deposits, retirement, loans or how to contact an advisor.',
    h: 'नमस्ते! मैं बजपक कैपिटल असिस्टेंट हूँ। आप SIP, बीमा, एफडी, सेवानिवृत्ति, लोन या सलाहकार से संपर्क के बारे में पूछ सकते हैं।' },
];

const FALLBACK = 'I can help with mutual funds & SIP, insurance, fixed deposits & bonds, retirement & NPS, global investing, loans, calculators, the app, or contacting an advisor. What would you like to know?';
const FALLBACK_HI = 'मैं म्यूचुअल फंड व SIP, बीमा, एफडी व बॉन्ड, सेवानिवृत्ति व NPS, वैश्विक निवेश, लोन, कैलकुलेटर, ऐप या सलाहकार से संपर्क में मदद कर सकता हूँ। आप क्या जानना चाहेंगे?';
const FALLBACK_HINGLISH = 'Main mutual funds & SIP, insurance, FD & bonds, retirement & NPS, global investing, loans, calculators, app ya advisor se contact mein help kar sakta hoon. Aap kya jaanna chahte hain?';

function botAnswer(text, hindi) {
  const t = text.toLowerCase();
  let best = null, bestScore = 0;
  for (const entry of KB) {
    const score = entry.k.reduce((s, kw) => t.includes(kw.toLowerCase()) ? s + kw.length : s, 0);
    if (score > bestScore) { bestScore = score; best = entry; }
  }
  if (best) return hindi && best.h ? best.h : best.a;
  /* No keyword-guide match — try the scraped bajajcapital.com content. */
  const page = kbSearch(text);
  if (page) {
    const excerpt = kbExcerpt(page, text);
    const intro = hindi
      ? 'बजपक कैपिटल की वेबसाइट से मेल खाता हिस्सा मिला — यहाँ से जवाब है:'
      : 'I found a matching section on bajajcapital.com — here is what the site says:';
    return intro + '<br><br><i>' + excerpt.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</i><br><br>'
      + '<a href="' + page.url + '" target="_blank" rel="noopener">Read the full page on bajajcapital.com</a>';
  }
  return hindi ? FALLBACK_HI : FALLBACK;
}

/* Detect Hinglish and return appropriate fallback */
function getFallback(text) {
  if (isHinglish(text)) return FALLBACK_HINGLISH;
  return detectHindi(text) ? FALLBACK_HI : FALLBACK;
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

  /* 👍/👎 feedback row under AI answers — posted to the backend */
  const addFeedback = (div, chatId) => {
    const row = document.createElement('div');
    row.className = 'msg-feedback';
    row.innerHTML = '<span>Was this helpful?</span>' +
      '<button data-v="1" aria-label="Helpful">👍</button>' +
      '<button data-v="0" aria-label="Not helpful">👎</button>';
    row.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || row.dataset.sent) return;
      row.dataset.sent = '1';
      fetch((window.BC_CONFIG && window.BC_CONFIG.apiUrl ? window.BC_CONFIG.apiUrl.replace('/api/chat', '') : 'http://localhost:8080') + '/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, helpful: Number(b.dataset.v) })
      }).catch(() => {});
      row.innerHTML = '<span>Thanks for the feedback.</span>';
    });
    div.appendChild(row);
  };

  const ask = async text => {
    text = text.trim();
    if (!text) return;
    const hindi = detectHindi(text);
    const hinglish = isHinglish(text);
    add(text.replace(/&/g, '&amp;').replace(/</g, '&lt;'), 'user');
    input.value = '';
    const pending = typing();
    lastChatId = null;
    try {
      const answer = await askWorkspace(text, hindi);
      pending.innerHTML = renderAnswer(answer);
      if (lastChatId) addFeedback(pending, lastChatId);
      log.scrollTop = log.scrollHeight;
    } catch (err) {
      pending.remove();
      if (err.message === 'no-key') {
        add(hindi
          ? 'मैं ऑफ़लाइन मोड में हूँ (API key सेट नहीं है)। यहाँ मेरे कीवर्ड गाइड से जवाब है:'
          : hinglish
          ? 'Main offline mode mein hoon (API key set nahi hai). Yahan mere keyword guide se jawab hai:'
          : 'I am running in offline mode (no API key set). Here is what I know from my keyword guide:', 'bot');
        add(botAnswer(text, hindi), 'bot');
        add(hindi
          ? 'पूरे AI जवाब के लिए एडमिन ब्राउज़र कंसोल में API key सेट कर सकते हैं:<br><code>localStorage.setItem(\'bc_ai_key\', \'YOUR_KEY\')</code>'
          : hinglish
          ? 'Poore AI jawab ke liye admin browser console mein API key set kar sakte hain:<br><code>localStorage.setItem(\'bc_ai_key\', \'YOUR_KEY\')</code>'
          : 'For full AI answers, an administrator can set the workspace API key in the browser console with:<br><code>localStorage.setItem(\'bc_ai_key\', \'YOUR_KEY\')</code>', 'bot');
      } else if (err.message === 'bad-key') {
        add(hindi ? 'वर्कस्पेस API key अस्वीकार कर दिया गया। कृपया key जाँचकर फिर से कोशिश करें।' : hinglish ? 'Workspace API key reject kar diya gaya. Kripya key check karke phir se try karein.' : 'The workspace API key was rejected. Please check the key and try again.', 'bot');
      } else {
        add(hindi ? 'मैं अभी नॉलेज वर्कस्पेस से संपर्क नहीं कर पाया। यहाँ ऑफ़लाइन जवाब है:' : hinglish ? 'Main abhi knowledge workspace se contact nahi kar paya. Yahan offline jawab hai:' : 'I could not reach the knowledge workspace just now. Here is the offline answer:', 'bot');
        add(botAnswer(text, hindi), 'bot');
      }
    }
  };

  const open = () => {
    panel.hidden = false;
    if (!greeted) {
      greeted = true;
      add('Namaste! नमस्ते! I can help you with mutual funds & SIP, insurance, fixed deposits & bonds, retirement planning, loans, calculators, or connecting with an advisor. Ask me anything in English, हिंदी, or Hinglish.', 'bot');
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
   Site content overrides — fetched from the backend settings
   store (admin panel "Page content"). Applied silently; if the
   fetch fails the static page content stays as-is.
   ============================================================ */
(function applySiteContent() {
  const map = {
    home_title: ['[data-content="home_title"]'],
    home_sub: ['[data-content="home_sub"]'],
    home_cta: ['[data-content="home_cta"]'],
    invest_title: ['[data-content="invest_title"]'],
    invest_sub: ['[data-content="invest_sub"]'],
    about_title: ['[data-content="about_title"]'],
    about_sub: ['[data-content="about_sub"]']
  };
  fetch(((window.BC_CONFIG && window.BC_CONFIG.apiUrl) || 'http://localhost:8080/api/chat').replace(/\/api\/chat\/?$/, '') + '/api/settings')
    .then(r => r.ok ? r.json() : null)
    .then(s => {
      if (!s) return;
      for (const [key, sels] of Object.entries(map)) {
        const val = s[key];
        if (!val) continue;
        sels.forEach(sel => document.querySelectorAll(sel).forEach(el => { el.textContent = val; }));
      }
      /* announcement banner */
      if (s.announcement && s.announcement_visible !== '0') {
        const bar = document.createElement('div');
        bar.className = 'announce-bar';
        bar.textContent = s.announcement;
        document.body.prepend(bar);
      }
      /* document title */
      if (s.site_title) document.title = s.site_title;
    })
    .catch(() => {});
})();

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
