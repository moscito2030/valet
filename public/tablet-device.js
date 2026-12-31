/* Used as a plain ES5 script on Silk and bundled into the modern scorecard. */
function tabletDevice() {
  'use strict';
  try {
    var key = 'valet:tablet-id';
    var value = window.localStorage.getItem(key);
    if (value && /^[a-f0-9]{64}$/.test(value)) return value;
    var bytes = window.crypto.getRandomValues(new Uint8Array(32));
    value = '';
    for (var i = 0; i < bytes.length; i++) value += ('0' + bytes[i].toString(16)).slice(-2);
    window.localStorage.setItem(key, value);
    return window.localStorage.getItem(key) || '';
  } catch (e) {
    return '';
  }
}

// Preserve a link's original assignment on reload. A newly opened link gets
// its own history entry, so it can claim a table after the director releases it.
tabletDevice.remember = function (lease) {
  try {
    var state = window.history.state || {};
    if (!lease) return state.valetTabletLease;
    state.valetTabletLease = lease;
    window.history.replaceState(state, '');
  } catch (e) { /* The open card still keeps the lease in memory. */ }
};

if (typeof module !== 'undefined') module.exports = tabletDevice;
