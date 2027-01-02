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

// A manual return shows the current QR. Automatic retirement skips only the old lease.
tabletDevice.showCodeOnReturn = function (lease) {
  try { window.sessionStorage.setItem('valet:tablet-return', typeof lease === 'string' ? lease : '1'); } catch (e) {}
};

// The entry page and a card whose single-table link expired both need to
// follow the device, without reading scores or claiming a table.
tabletDevice.poll = function (id, onStatus, onError) {
  var delay = 5000;
  var code, timer, pending;
  function poll() {
    clearTimeout(timer);
    if (pending || document.hidden) return;
    var xhr = new XMLHttpRequest();
    pending = xhr;
    xhr.open('POST', '/api/tablet', true);
    xhr.timeout = 15000;
    xhr.setRequestHeader('X-Valet-Device', id);
    if (code) xhr.setRequestHeader('X-Valet-Code', code);
    xhr.onloadend = function () {
      pending = null;
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 200 && data && data.code) {
        code = data.code;
        delay = 5000;
        if (onStatus(data) === false) return stop();
      } else {
        delay = Math.min(delay * 2, 60000);
        if (onError) onError((data && data.error) || '連線中斷，正在重試…');
      }
      timer = setTimeout(poll, delay + Math.random() * 500);
    };
    xhr.send(null);
  }
  function stop() {
    document.removeEventListener('visibilitychange', poll);
    window.removeEventListener('online', poll);
    clearTimeout(timer);
    if (pending) {
      pending.onloadend = null;
      pending.abort();
    }
  }
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('online', poll);
  poll();
  return stop;
};

tabletDevice.watchRetirement = function (id, lease, onRetired) {
  return tabletDevice.poll(id, function (data) {
    if (data.assignment && data.assignment.lease === lease) return;
    onRetired();
    return false;
  });
};

// The standalone card has no outbox. Keep only the displayed score, never
// a request body that a later assignment could send.
var reviewPrefix = 'valet:tablet-review:';
tabletDevice.saveReview = function (lease, requestId, text) {
  try {
    window.localStorage.setItem(reviewPrefix + lease + ':' + requestId, text);
    return true;
  } catch (e) { return false; }
};

tabletDevice.reviews = function (activeLease) {
  var rows = [];
  try {
    var storage = window.localStorage;
    for (var i = 0; i < storage.length; i++) {
      var key = storage.key(i);
      if (!key || key.indexOf(reviewPrefix) !== 0) continue;
      if (activeLease && key.indexOf(reviewPrefix + activeLease + ':') === 0) continue;
      var text = storage.getItem(key);
      if (text) rows.push({ key: key, text: text });
    }
  } catch (e) { /* Keep inaccessible records for the next visit. */ }
  return rows;
};

if (typeof module !== 'undefined') module.exports = tabletDevice;
