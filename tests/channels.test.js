'use strict';
/* اختبارات واجهة قناة الرسائل ومرور المتابعات المستحقة عبرها. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  let passed = 0;
  const ok = (name, cond) => { assert(cond, name); console.log('PASS', name); passed++; };

  const channels = require('../src/channels');

  const queued = await channels.manualChannel.send('+963900000000', 'نص تجريبي', { kind: 'test' });
  ok('التنفيذ الافتراضي يضع بالانتظار بلا إرسال',
    queued.queued === true && queued.channel === 'manual' && queued.meta.kind === 'test');
  ok('حالة التنفيذ الافتراضي تصرح أنه لا يرسل',
    channels.manualChannel.health().sends === false);

  let placeholderError = null;
  try { await channels.placeholderChannel.send('+963900000000', 'نص'); }
  catch (e) { placeholderError = e; }
  ok('المكان الفارغ يرمي خطأ واضحاً عند الاستدعاء',
    placeholderError && placeholderError.message === 'channel not configured');
  ok('حالة المكان الفارغ غير مضبوطة',
    channels.placeholderChannel.health().configured === false);

  assert.throws(() => channels.setChannel({ send: async () => ({}) }), TypeError);
  ok('تركيب تنفيذ ناقص مرفوض', true);
  channels.resetChannel();

  // متابعة مستحقة تمر عبر التنفيذ المركّب وتظهر جاهزة يدوياً.
  process.env.DATA_FILE = path.join(os.tmpdir(), 'manasa-channel-test-' + Date.now() + '.json');
  for (const key of Object.keys(process.env)) {
    if (key.endsWith('_FOLLOWUP_TEMPLATE')) delete process.env[key];
  }
  const app = require('../server');
  const db = app._db();
  db.leads.push({
    id: 'lead_channel', channel: 'web', phone: '+963900000001', consent: true,
    status: 'booked', step: 'done', answers: { name: 'عميل اختبار' },
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  db.followups.push({
    id: 'fu_channel', leadId: 'lead_channel', days: 1,
    dueAt: new Date(Date.now() - 1000).toISOString(),
    status: 'scheduled', text: 'نص المتابعة'
  });

  const calls = [];
  app.channels.setChannel({
    name: 'manual',
    async send(to, text, meta) {
      calls.push({ to, text, meta });
      return { queued: true, channel: 'manual' };
    },
    health() { return { ok: true, channel: 'manual', configured: true, sends: false }; }
  });
  const processed = await app.runFollowups();
  const followup = db.followups.find(f => f.id === 'fu_channel');
  ok('المتابعة المستحقة مرت عبر واجهة القناة',
    processed === 1 && calls.length === 1 && calls[0].to === '+963900000001' &&
    calls[0].text === 'نص المتابعة' && calls[0].meta.followupId === 'fu_channel');
  ok('المتابعة جاهزة يدوياً بلا ادعاء إرسال',
    followup.status === 'ready_manual' && followup.channel === 'manual');

  app.channels.resetChannel();
  fs.rmSync(process.env.DATA_FILE, { force: true });
  console.log(`\nCHANNEL TESTS PASSED (${passed})`);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
