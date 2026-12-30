'use strict';
/* نقطة تركيب قناة الرسائل.
   الافتراضي هو التنفيذ اليدوي، ويمكن استبداله بتنفيذ آخر لاحقاً
   عبر setChannel من دون تغيير بقية النظام. */
const { assertAdapter } = require('./adapter');
const { manualChannel } = require('./manual');
const { placeholderChannel } = require('./placeholder');

let activeChannel = manualChannel;

function getChannel() {
  return activeChannel;
}

function setChannel(adapter) {
  activeChannel = assertAdapter(adapter);
  return activeChannel;
}

function resetChannel() {
  activeChannel = manualChannel;
  return activeChannel;
}

module.exports = {
  assertAdapter,
  manualChannel,
  placeholderChannel,
  getChannel,
  setChannel,
  resetChannel
};
