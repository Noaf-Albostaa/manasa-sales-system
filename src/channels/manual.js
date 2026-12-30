'use strict';
/* التنفيذ الافتراضي: يضع الرسالة في قائمة الانتظار اليدوية فقط.
   لا يرسل شيئاً لأي جهة، والنتيجة تقول ذلك صراحة. */

const manualChannel = {
  name: 'manual',

  async send(to, text, meta = {}) {
    return { queued: true, channel: 'manual', to, text, meta };
  },

  health() {
    return { ok: true, channel: 'manual', configured: true, sends: false };
  }
};

module.exports = { manualChannel };
