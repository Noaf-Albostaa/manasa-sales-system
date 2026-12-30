'use strict';
/* واجهة قناة الرسائل.
   أي تنفيذ يُركَّب لاحقاً لازم يقدّم دالتين:
   - send(to, text, meta): يستلم المستقبِل والنص وبيانات إضافية اختيارية،
     ويرجع نتيجة توضح ما حدث فعلاً.
   - health(): يرجع حالة القناة الحالية بلا آثار جانبية. */

function assertAdapter(adapter) {
  if (!adapter || typeof adapter.send !== 'function' || typeof adapter.health !== 'function') {
    throw new TypeError('channel adapter must provide send(to, text, meta) and health()');
  }
  return adapter;
}

module.exports = { assertAdapter };
