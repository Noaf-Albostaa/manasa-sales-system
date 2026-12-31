'use strict';
/* نظام مبيعات Manasa Digital — خادم Node بلا اعتماديات خارجية.
   واتساب عبر WhatsApp Business Platform الرسمي (Cloud API) فقط. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const channels = require('./src/channels');

const PORT = process.env.PORT || 4180;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const WA = {
  token: process.env.WHATSAPP_TOKEN || '',
  phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
  appSecret: process.env.WHATSAPP_APP_SECRET || '',
  template: process.env.WHATSAPP_FOLLOWUP_TEMPLATE || '',
  graphBase: process.env.WHATSAPP_GRAPH_BASE || 'https://graph.facebook.com/v21.0'
};
const AI_KEY = process.env.AI_API_KEY || '';
const AI_PROVIDER = process.env.AI_PROVIDER || ''; // gemini | openrouter

function loadDb() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { leads: [], messages: [], bookings: [], followups: [], seq: 1 }; }
}
let db = loadDb();
function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
const id = p => p + '_' + (db.seq++);
/* مراحل CRM اليدوية في اللوحة — منفصلة عن حالة الحجز الفعلية حتى لا تُزوَّر */
const STAGES = ['new', 'qualified', 'booked', 'followup'];
function stageOf(lead) {
  if (STAGES.includes(lead.stage)) return lead.stage;
  if (db.followups.some(f => f.leadId === lead.id && ['scheduled', 'ready_manual'].includes(f.status))) return 'followup';
  if (lead.status === 'booked' || lead.step === 'done') return 'booked';
  if (['slot', 'phone'].includes(lead.step) || lead.phone) return 'qualified';
  return 'new';
}
const STEP_ORDER = ['name', 'sector', 'size', 'goal', 'timing', 'phone', 'slot', 'done'];
const now = () => new Date().toISOString();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- التوفر والحجز ---------- */
const SLOT_HOURS = (process.env.SLOT_HOURS || '10,12,14,16').split(',').map(Number);
function upcomingSlots(days = 7) {
  const slots = [];
  const booked = new Set(db.bookings.filter(b => b.status === 'confirmed').map(b => b.slot));
  for (let d = 1; d <= days; d++) {
    const date = new Date(); date.setDate(date.getDate() + d);
    if (date.getDay() === 5) continue; // الجمعة إجازة
    for (const h of SLOT_HOURS) {
      const dt = new Date(date); dt.setHours(h, 0, 0, 0);
      const key = dt.toISOString();
      if (!booked.has(key)) slots.push({ slot: key, label: dt.toLocaleString('ar-SY', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }) });
    }
  }
  return slots.slice(0, 12);
}

/* ---------- محرك التأهيل (قواعد عربية) ---------- */
const SECTORS = ['عيادة', 'متجر', 'مطعم', 'مركز تدريب', 'شركة خدمات', 'عقارات', 'أخرى'];
const GOALS = ['الرد على الزبائن', 'الحجز والمواعيد', 'المتابعة والمبيعات', 'تقارير وإدارة', 'تدريب الفريق'];
function packageFor(lead) {
  if (lead.goal === 'تدريب الفريق') return 'تدريب احترافي بالذكاء الاصطناعي والأتمتة لفريقك';
  if (lead.goal === 'تقارير وإدارة') return 'حلول للشركات والمعاهد: لوحات وتقارير تشغيل';
  if (lead.size === 'أكثر من 20') return 'وكيل ذكي مخصص + أتمتة أعمال وربط أدوات';
  return 'أتمتة أعمال وربط أدوات + وكيل رد وحجز';
}
function faq(text) {
  const t = text.toLowerCase();
  if (/سعر|كلفة|تكلفة|قديش|كم/.test(t)) return 'السعر ما بينحط برقم جاهز: بيتحدد بعد مراجعة طلبك وحجم شغلك، والاستشارة التعريفية الأولى مجانية 30 دقيقة.';
  if (/مين|من هو|نواف/.test(t)) return 'أنا نظام Manasa Digital، بناه نواف البوسطة، مدرب ذكاء اصطناعي ومؤسس Manasa Digital.';
  if (/واتساب/.test(t)) return 'النظام بيشتغل على واتساب الرسمي للشركات، وبيرد وبيأهل وبيحجز وبيتابع.';
  return null;
}
async function aiReply(lead, text) {
  // طبقة اختيارية بمفتاح نواف؛ غير مختبرة بمفتاح حقيقي حتى الآن.
  if (!AI_KEY || !AI_PROVIDER) return null;
  try {
    const prompt = `أنت مساعد مبيعات عربي لشركة Manasa Digital. رد بجملة أو جملتين، بلا أسعار مخترعة وبلا وعود مبيعات. سياق العميل: ${JSON.stringify(lead.answers)}. رسالته: ${text}`;
    let url, headers, body;
    if (AI_PROVIDER === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent';
      headers = { 'Content-Type': 'application/json', 'x-goog-api-key': AI_KEY };
      body = { contents: [{ parts: [{ text: prompt }] }] };
    } else {
      url = 'https://openrouter.ai/api/v1/chat/completions';
      headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + AI_KEY };
      body = { model: 'openrouter/free', messages: [{ role: 'user', content: prompt }] };
    }
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const j = await r.json();
    return j.candidates?.[0]?.content?.parts?.[0]?.text || j.choices?.[0]?.message?.content || null;
  } catch { return null; }
}

function logMsg(leadId, dir, text, channel) {
  db.messages.push({ id: id('msg'), leadId, dir, text, channel, at: now() });
}
function scheduleFollowups(lead) {
  for (const days of [1, 3, 7]) {
    db.followups.push({
      id: id('fu'), leadId: lead.id, days,
      dueAt: new Date(Date.now() + days * 864e5).toISOString(),
      status: 'scheduled',
      text: `مرحباً ${lead.answers.name || ''}، معك Manasa Digital. حجزنا استشارتك التعريفية، وحابين نتأكد إن الموعد مناسب أو إذا عندك سؤال قبلها.`
    });
  }
}

async function processMessage(lead, text, channel) {
  logMsg(lead.id, 'in', text, channel);
  const replies = [];
  const a = lead.answers;
  const answer = faq(text);
  if (answer && lead.step !== 'slot') replies.push(answer);
  switch (lead.step) {
    case 'name':
      if (text.trim().length < 2) { replies.push('أهلاً فيك بـManasa Digital. شو اسمك واسم شركتك؟'); break; }
      a.name = text.trim().slice(0, 80); lead.step = 'sector';
      replies.push(`تشرفنا ${a.name}. شو قطاع شركتك؟`, 'الخيارات: ' + SECTORS.join('، '));
      break;
    case 'sector': {
      const s = SECTORS.find(x => text.includes(x)) || text.trim().slice(0, 40);
      a.sector = s; lead.step = 'size';
      replies.push('كم شخص بيرد على الزبائن وبيتابعهم عندك؟ (1، 2-5، 6-20، أكثر من 20)');
      break;
    }
    case 'size':
      a.size = /أكثر|اكثر|\+?20/.test(text) ? 'أكثر من 20' : /6|7|8|9|1[0-9]|20/.test(text) ? '6-20' : /[2-5]/.test(text) ? '2-5' : '1';
      lead.step = 'goal';
      replies.push('شو أكثر شي واجعك اليوم؟', 'الخيارات: ' + GOALS.join('، '));
      break;
    case 'goal': {
      a.goal = GOALS.find(g => text.includes(g.split(' ')[0])) || text.trim().slice(0, 60);
      lead.step = 'timing';
      replies.push('وإمتى حابب تبدأ؟ (الآن، خلال شهر، عم استكشف)');
      break;
    }
    case 'timing':
      a.timing = /الآن|الان|فورا|فوراً/.test(text) ? 'الآن' : /شهر/.test(text) ? 'خلال شهر' : 'عم استكشف';
      lead.step = 'phone';
      replies.push('تمام. شو رقم واتسابك حتى نأكد الموعد ونبعتلك العرض؟');
      break;
    case 'phone': {
      const digits = text.replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 9) { replies.push('الرقم ما وصلني صح، اكتبه بأرقام كاملة مع رمز البلد إن أمكن.'); break; }
      lead.phone = digits; lead.consent = true; lead.step = 'slot'; if (!lead.stage) lead.stage = 'qualified';
      replies.push('اختر موعد الاستشارة التعريفية المجانية (30 دقيقة):');
      break;
    }
    case 'slot': {
      const slots = upcomingSlots();
      const n = parseInt(text, 10);
      const chosen = slots.find(s => s.slot === text.trim()) || (n >= 1 && n <= slots.length ? slots[n - 1] : null);
      if (!chosen) { replies.push('اختر رقم موعد من القائمة المعروضة.'); break; }
      if (db.bookings.some(b => b.slot === chosen.slot && b.status === 'confirmed')) {
        replies.push('هاد الموعد انحجز قبل لحظة، اختر غيره من القائمة المحدثة.'); break;
      }
      const booking = { id: id('bk'), leadId: lead.id, slot: chosen.slot, label: chosen.label, status: 'confirmed', createdAt: now() };
      db.bookings.push(booking);
      lead.step = 'done'; lead.status = 'booked'; lead.stage = 'booked'; lead.bookingId = booking.id;
      scheduleFollowups(lead);
      replies.push(`تم الحجز: ${chosen.label}.`, `الباقة المقترحة لحالتك: ${packageFor(a)}. السعر يتحدد بعد مراجعة الطلب بالاستشارة، بلا رقم مخترع.`, 'رح توصلك متابعات تأكيد قبل الموعد، وعرضك الجاهز صار بالرابط المرافق.');
      break;
    }
    default: {
      const ai = await aiReply(lead, text);
      replies.push(ai || answer || 'وصلتني رسالتك وسجلتها بملفك. إذا بدك تعديل موعد أو سؤال محدد اكتبه وبرد عليك، وفريق Manasa Digital بيتابع معك على واتساب.');
    }
  }
  for (const r of replies) logMsg(lead.id, 'out', r, channel);
  lead.updatedAt = now();
  save();
  return replies;
}
function getOrCreateLead(leadId, channel, phone) {
  let lead = leadId ? db.leads.find(l => l.id === leadId) : null;
  if (!lead && phone) lead = db.leads.find(l => l.phone === phone);
  if (!lead) {
    lead = { id: id('lead'), channel, phone: phone || '', consent: channel === 'whatsapp', status: 'new', step: 'name', stage: 'new', answers: {}, createdAt: now(), updatedAt: now() };
    db.leads.push(lead); save();
  }
  return lead;
}

/* ---------- واتساب الرسمي ---------- */
async function waSend(to, payload) {
  if (!WA.token || !WA.phoneId) return { ok: false, reason: 'not_configured' };
  const r = await fetch(`${WA.graphBase}/${WA.phoneId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + WA.token },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, ...payload })
  });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, body };
}
const waText = (to, text) => waSend(to, { type: 'text', text: { body: text } });
const waTemplate = (to, name) => waSend(to, { type: 'template', template: { name, language: { code: 'ar' } } });

async function runFollowups() {
  const due = db.followups.filter(f => f.status === 'scheduled' && f.dueAt <= now());
  for (const f of due) {
    const lead = db.leads.find(l => l.id === f.leadId);
    if (!lead || !lead.phone || !lead.consent) { f.status = 'blocked_no_consent'; continue; }
    if (WA.token && WA.phoneId && WA.template) {
      const res = await waTemplate(lead.phone.replace(/\D/g, ''), WA.template);
      f.status = res.ok ? 'sent' : 'failed';
      f.result = res.status || res.reason;
    } else {
      // تمر المتابعة عبر واجهة قناة الرسائل؛ الافتراضي يضعها بالانتظار اليدوي فقط.
      try {
        const queued = await channels.getChannel().send(lead.phone, f.text, {
          followupId: f.id, leadId: lead.id, days: f.days
        });
        f.channel = queued.channel || channels.getChannel().name || 'manual';
        f.status = 'ready_manual'; // جاهزة للإرسال اليدوي، لا ادعاء إرسال
      } catch (e) {
        f.channel = channels.getChannel().name || 'manual';
        f.status = 'failed';
        f.result = String(e.message || e);
      }
    }
    f.processedAt = now();
  }
  if (due.length) save();
  return due.length;
}
setInterval(() => runFollowups().catch(() => {}), 60_000).unref?.();

/* ---------- تقرير صباحي من البيانات الفعلية ---------- */
function morningReport() {
  const today = new Date().toDateString();
  const isToday = iso => new Date(iso).toDateString() === today;
  const yesterday = new Date(Date.now() - 864e5).toDateString();
  return {
    generatedAt: now(),
    newLeadsYesterday: db.leads.filter(l => new Date(l.createdAt).toDateString() === yesterday).length,
    totalLeads: db.leads.length,
    booked: db.leads.filter(l => l.status === 'booked').length,
    bookingsToday: db.bookings.filter(b => b.status === 'confirmed' && isToday(b.slot)).map(b => b.label),
    followupsDue: db.followups.filter(f => ['scheduled', 'ready_manual'].includes(f.status) && f.dueAt <= now()).length,
    unanswered: db.leads.filter(l => l.step !== 'done' && l.status !== 'booked').length,
    topTasks: [
      db.followups.some(f => f.status === 'ready_manual') ? 'أرسل المتابعات الجاهزة يدوياً من اللوحة' : 'لا متابعات يدوية معلقة',
      db.leads.some(l => l.status === 'booked') ? 'راجع حجوزات اليوم وحضّر العروض' : 'لا حجوزات مؤكدة بعد',
      db.leads.some(l => l.step !== 'done') ? 'تابع العملاء الذين لم يكملوا التأهيل' : 'كل العملاء أكملوا التأهيل'
    ]
  };
}

/* ---------- HTTP ---------- */
const hits = new Map();
function rateLimited(ip) {
  const t = Date.now(); const arr = (hits.get(ip) || []).filter(x => t - x < 60_000);
  arr.push(t); hits.set(ip, arr);
  return arr.length > 60;
}
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 1_000_000) reject(new Error('too large')); chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const adminOk = req => ADMIN_PASSWORD && (req.headers['x-admin-password'] === ADMIN_PASSWORD ||
  (req.headers.cookie || '').includes('admin=' + crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex')));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (rateLimited(req.socket.remoteAddress || '?')) return send(res, 429, { error: 'طلبات كثيرة، انتظر دقيقة' });

    if (url.pathname === '/' || url.pathname === '/index.html')
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html; charset=utf-8');
    if (url.pathname === '/nawaf.jpg')
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'nawaf.jpg')), 'image/jpeg');
    if (url.pathname === '/api/health')
      return send(res, 200, { ok: true, whatsappConfigured: !!(WA.token && WA.phoneId), aiConfigured: !!(AI_KEY && AI_PROVIDER), engine: AI_KEY ? 'rules+ai-optional' : 'rules', channel: channels.getChannel().health() });
    if (url.pathname === '/api/slots') return send(res, 200, { slots: upcomingSlots() });

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      const { leadId, text } = JSON.parse((await readBody(req)).toString() || '{}');
      if (!text || String(text).length > 2000) return send(res, 400, { error: 'نص غير صالح' });
      const lead = getOrCreateLead(leadId, 'web');
      const replies = await processMessage(lead, String(text), 'web');
      return send(res, 200, {
        leadId: lead.id, replies, step: lead.step,
        progress: { index: Math.max(0, STEP_ORDER.indexOf(lead.step)), total: STEP_ORDER.length - 1 },
        slots: lead.step === 'slot' ? upcomingSlots() : undefined,
        offerUrl: lead.bookingId ? '/offer/' + lead.bookingId : undefined
      });
    }

    if (url.pathname.startsWith('/offer/')) {
      const bk = db.bookings.find(b => b.id === url.pathname.split('/')[2]);
      if (!bk) return send(res, 404, 'غير موجود', 'text/plain; charset=utf-8');
      const lead = db.leads.find(l => l.id === bk.leadId);
      return send(res, 200, `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>عرض Manasa Digital</title>
<style>body{font-family:Almarai,Tahoma,sans-serif;margin:40px;color:#141414}h1{color:#E31E24}.box{border:2px solid #E31E24;border-radius:16px;padding:24px}@media print{button{display:none}}</style></head>
<body><h1>Manasa Digital — نواف البوسطة</h1><div class="box">
<p><b>العميل:</b> ${esc(lead.answers.name)} — ${esc(lead.answers.sector)}</p>
<p><b>الهدف:</b> ${esc(lead.answers.goal)} | <b>حجم الفريق:</b> ${esc(lead.answers.size)} | <b>التوقيت:</b> ${esc(lead.answers.timing)}</p>
<p><b>الباقة المقترحة:</b> ${esc(packageFor(lead.answers))}</p>
<p><b>موعد الاستشارة التعريفية المجانية:</b> ${esc(bk.label)}</p>
<p><b>السعر:</b> يُحدد بعد مراجعة الطلب في الاستشارة، حسب حجم العمل الفعلي. لا رقم جاهز هنا حتى لا يكون مخترعاً.</p>
<p>الخطوة التالية: تأكيد الموعد على واتساب، ثم خطة تنفيذ بأول أتمتة واحدة قابلة للقياس.</p>
<button onclick="print()">اطبع / احفظ PDF</button></div></body></html>`, 'text/html; charset=utf-8');
    }

    /* webhook واتساب الرسمي */
    if (url.pathname === '/webhook/whatsapp' && req.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');
      if (mode === 'subscribe' && WA.verifyToken && token === WA.verifyToken)
        return send(res, 200, challenge || '', 'text/plain');
      return send(res, 403, { error: 'verify failed' });
    }
    if (url.pathname === '/webhook/whatsapp' && req.method === 'POST') {
      const raw = await readBody(req);
      if (WA.appSecret) {
        const sig = req.headers['x-hub-signature-256'] || '';
        const expected = 'sha256=' + crypto.createHmac('sha256', WA.appSecret).update(raw).digest('hex');
        if (!crypto.timingSafeEqual(Buffer.from(sig.padEnd(expected.length)), Buffer.from(expected)))
          return send(res, 403, { error: 'bad signature' });
      }
      const payload = JSON.parse(raw.toString() || '{}');
      const msgs = payload.entry?.flatMap(e => e.changes || []).flatMap(c => c.value?.messages || []) || [];
      for (const m of msgs) {
        if (m.type !== 'text') continue;
        const lead = getOrCreateLead(null, 'whatsapp', m.from);
        const replies = await processMessage(lead, m.text.body, 'whatsapp');
        for (const r of replies) await waText(m.from, r);
        if (lead.step === 'slot') await waText(m.from, upcomingSlots().map((s, i) => `${i + 1}. ${s.label}`).join('\n'));
      }
      return send(res, 200, { ok: true });
    }

    /* لوحة نواف */
    if (url.pathname === '/api/admin/login' && req.method === 'POST') {
      const { password } = JSON.parse((await readBody(req)).toString() || '{}');
      if (!ADMIN_PASSWORD || password !== ADMIN_PASSWORD) return send(res, 401, { error: 'كلمة مرور غير صحيحة أو غير مضبوطة بالبيئة' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'admin=' + crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex') + '; HttpOnly; Path=/; SameSite=Lax' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (url.pathname.startsWith('/api/admin/')) {
      if (!adminOk(req)) return send(res, 401, { error: 'غير مصرح' });
      if (url.pathname === '/api/admin/state')
        return send(res, 200, { leads: db.leads.map(l => ({ ...l, stage: stageOf(l) })), messages: db.messages.slice(-200), bookings: db.bookings, followups: db.followups, report: morningReport(), whatsappConfigured: !!(WA.token && WA.phoneId) });
      if (url.pathname === '/api/admin/lead/stage' && req.method === 'POST') {
        const { id: leadId, stage } = JSON.parse((await readBody(req)).toString() || '{}');
        if (!STAGES.includes(stage)) return send(res, 400, { error: 'مرحلة غير صالحة' });
        const lead = db.leads.find(x => x.id === leadId);
        if (!lead) return send(res, 404, { error: 'عميل غير موجود' });
        lead.stage = stage; lead.updatedAt = now(); save();
        return send(res, 200, { ok: true, id: lead.id, stage: lead.stage });
      }
      if (url.pathname === '/api/admin/followups/run' && req.method === 'POST')
        return send(res, 200, { processed: await runFollowups() });
      if (url.pathname === '/api/admin/followup/sent' && req.method === 'POST') {
        const { id: fid } = JSON.parse((await readBody(req)).toString() || '{}');
        const f = db.followups.find(x => x.id === fid);
        if (!f) return send(res, 404, { error: 'غير موجودة' });
        f.status = 'sent_manual'; f.processedAt = now(); save();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/admin/import' && req.method === 'POST') {
        const { csv } = JSON.parse((await readBody(req)).toString() || '{}');
        const lines = String(csv || '').trim().split(/\r?\n/).filter(Boolean);
        let added = 0, rejected = 0;
        for (const line of lines.slice(1)) { // name,phone,interest,consent
          const [name, phone, interest, consent] = line.split(',').map(s => (s || '').trim());
          const okConsent = /^(yes|true|1|نعم)$/i.test(consent || '');
          if (!phone || !okConsent) { rejected++; continue; }
          if (db.leads.some(l => l.phone === phone)) { rejected++; continue; }
          db.leads.push({ id: id('lead'), channel: 'import', phone, consent: true, status: 'old', step: 'name', stage: 'new', answers: { name, interest }, createdAt: now(), updatedAt: now() });
          added++;
        }
        save();
        return send(res, 200, { added, rejected, note: 'لا يُرسل لأي واحد بلا موافقة مسجلة' });
      }
    }
    return send(res, 404, { error: 'غير موجود' });
  } catch (e) {
    return send(res, 500, { error: 'خطأ خادم', detail: String(e.message || e) });
  }
});
if (require.main === module) server.listen(PORT, () => console.log('Manasa sales agent on http://localhost:' + PORT));
module.exports = { server, _db: () => db, runFollowups, morningReport, channels, STAGES, stageOf };
