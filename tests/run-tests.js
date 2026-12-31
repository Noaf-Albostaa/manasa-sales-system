'use strict';
/* اختبارات حقيقية: خادم فعلي + خادم Graph وهمي محلي يثبت شكل الطلب الرسمي */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const graphCalls = [];
const graph = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    graphCalls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ id: 'wamid.test' }] }));
  });
});

(async () => {
  await new Promise(r => graph.listen(0, r));
  process.env.DATA_FILE = path.join(os.tmpdir(), 'manasa-test-' + Date.now() + '.json');
  process.env.ADMIN_PASSWORD = 'test-pass';
  process.env.WHATSAPP_TOKEN = 'test-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '123456';
  process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me';
  process.env.WHATSAPP_APP_SECRET = 'app-secret';
  process.env.WHATSAPP_GRAPH_BASE = 'http://127.0.0.1:' + graph.address().port;
  const { server } = require('../server');
  await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (p, body, headers = {}) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  let passed = 0; const ok = (name, cond) => { assert(cond, name); console.log('PASS', name); passed++; };

  // محادثة كاملة حتى الحجز
  let r = await post('/api/chat', { text: 'سارة — عيادة النور' });
  const leadId = r.json.leadId; ok('بدء محادثة وإنشاء عميل', !!leadId);
  for (const t of ['عيادة', '2-5', 'الحجز والمواعيد', 'الآن', '+963900000001'])
    r = await post('/api/chat', { leadId, text: t });
  ok('تأهيل كامل وعرض مواعيد حقيقية', r.json.step === 'slot' && r.json.slots.length > 0);
  const slot = r.json.slots[0].slot;
  r = await post('/api/chat', { leadId, text: slot });
  ok('حجز مؤكد وعرض مولد', r.json.step === 'done' && !!r.json.offerUrl);
  const offer = await (await fetch(base + r.json.offerUrl)).text();
  ok('العرض بلا سعر مخترع', offer.includes('يُحدد بعد مراجعة الطلب') && offer.includes('سارة'));

  // منع تعارض الموعد
  let r2 = await post('/api/chat', { text: 'عميل ثانٍ' });
  for (const t of ['متجر', '1', 'الرد على الزبائن', 'خلال شهر', '+963900000002'])
    r2 = await post('/api/chat', { leadId: r2.json.leadId, text: t });
  ok('الموعد المحجوز اختفى من القائمة', !r2.json.slots.some(s => s.slot === slot));

  // لوحة + متابعات + تقرير
  const admin = { 'x-admin-password': 'test-pass' };
  let st = await (await fetch(base + '/api/admin/state', { headers: admin })).json();
  ok('CRM سجل العميل والحجز', st.leads.length >= 2 && st.bookings.length === 1);
  ok('جدولة متابعات 1/3/7', st.followups.length === 3 && st.followups.map(f => f.days).join() === '1,3,7');
  ok('تقرير صباحي من البيانات', st.report.booked === 1 && st.report.totalLeads >= 2);
  const unauth = await fetch(base + '/api/admin/state');
  ok('اللوحة محمية', unauth.status === 401);

  // مراحل CRM: نقل بطاقة وحفظ خادمي، ورفض مرحلة غير صالحة
  const bookedLead = st.leads.find(l => l.status === 'booked');
  ok('مرحلة العميل المحجوز مشتقة صح', bookedLead.stage === 'booked');
  const moved = await post('/api/admin/lead/stage', { id: bookedLead.id, stage: 'followup' }, admin);
  st = await (await fetch(base + '/api/admin/state', { headers: admin })).json();
  ok('نقل مرحلة CRM محفوظ خادمياً', moved.json.ok && st.leads.find(l => l.id === bookedLead.id).stage === 'followup');
  const badStage = await post('/api/admin/lead/stage', { id: bookedLead.id, stage: 'nope' }, admin);
  ok('مرحلة غير صالحة مرفوضة', badStage.status === 400);

  // استيراد CSV ورفض بلا موافقة
  const imp = await post('/api/admin/import', { csv: 'name,phone,interest,consent\nأحمد,+963900000003,حجز,yes\nبدون موافقة,+963900000004,حجز,no' }, admin);
  ok('استيراد بموافقة ورفض بلا موافقة', imp.json.added === 1 && imp.json.rejected === 1);

  // webhook: تحقق + توقيع + رد عبر Graph الرسمي (وهمي محلياً)
  const verify = await fetch(base + '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42');
  ok('webhook verify token', verify.status === 200 && (await verify.text()) === '42');
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '963900000009', type: 'text', text: { body: 'مرحباً، أنا خالد من شركة خدمات' } }] } }] }] });
  const sig = 'sha256=' + crypto.createHmac('sha256', 'app-secret').update(payload).digest('hex');
  const wh = await fetch(base + '/webhook/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body: payload });
  ok('webhook موقّع مقبول', wh.status === 200);
  ok('إرسال Graph API بالشكل الرسمي', graphCalls.length >= 1 &&
    graphCalls[0].url === '/123456/messages' &&
    graphCalls[0].auth === 'Bearer test-token' &&
    graphCalls[0].body.messaging_product === 'whatsapp' &&
    graphCalls[0].body.type === 'text');
  const bad = await fetch(base + '/webhook/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=bad' }, body: payload });
  ok('توقيع خاطئ مرفوض', bad.status === 403);

  console.log(`\nALL TESTS PASSED (${passed})`);
  server.close(); graph.close();
  fs.rmSync(process.env.DATA_FILE, { force: true });
})().catch(e => { console.error('FAIL', e); process.exit(1); });
