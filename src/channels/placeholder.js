'use strict';
/* مكان فارغ لقناة تُركَّب لاحقاً.
   هذا الملف بلا تنفيذ إرسال، وأي استدعاء له يفشل بوضوح. */

const placeholderChannel = {
  name: 'placeholder',

  async send() {
    throw new Error('channel not configured');
  },

  health() {
    return { ok: false, channel: 'placeholder', configured: false, sends: false };
  }
};

module.exports = { placeholderChannel };
