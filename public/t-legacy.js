/* Both entry pages use this ES5 poller. Only the assigned device receives a lease. */
function startTabletEntry(id, reviewPending) {
  'use strict';
  var legacy = location.pathname === '/t-legacy.html';
  var qr = document.getElementById('tablet-qr');
  var code = document.getElementById('tablet-code');
  var error = document.getElementById('tablet-error');
  var showing = location.hash.indexOf('#qr.') === 0 ? location.hash.slice(4) : '';
  var back = document.getElementById('tablet-back');
  var delay = 5000;
  var timer, pending;
  if (location.hash === '#retired') {
    document.getElementById('tablet-notice').textContent = '已被裁判退掉';
  }
  if (!id) {
    error.textContent = '請允許本機儲存並重新開啟登錄頁。';
    return;
  }
  function poll() {
    clearTimeout(timer);
    if (pending || document.hidden) return;
    var xhr = new XMLHttpRequest();
    pending = xhr;
    xhr.open('POST', '/api/tablet', true);
    xhr.timeout = 15000;
    xhr.setRequestHeader('X-Valet-Device', id);
    if (code.textContent) xhr.setRequestHeader('X-Valet-Code', code.textContent);
    xhr.onloadend = function () {
      pending = null;
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 200 && data && data.code) {
        error.textContent = '';
        delay = 5000;
        if (data.assignment) {
          var card = (legacy ? '/club-legacy.html' : '/club') +
            '?event=' + encodeURIComponent(data.assignment.id) + '#tablet.' + data.assignment.lease;
          if (showing !== data.assignment.lease) {
            location.replace(card);
            return;
          }
          back.hidden = false;
          back.onclick = function () { location.replace(card); };
        } else if (reviewPending && reviewPending()) {
          return;
        } else if (showing) {
          back.hidden = true;
          document.getElementById('tablet-notice').textContent = '已被裁判退掉';
        }
        if (data.qr) {
          qr.src = data.qr;
          qr.hidden = false;
          code.textContent = data.code;
        }
      } else {
        delay = Math.min(delay * 2, 60000);
        error.textContent = (data && data.error) || '連線中斷，正在重試…';
      }
      timer = setTimeout(poll, delay + Math.random() * 500);
    };
    xhr.send(null);
  }
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('online', poll);
  poll();
  return function () {
    document.removeEventListener('visibilitychange', poll);
    window.removeEventListener('online', poll);
    clearTimeout(timer);
    if (pending) {
      pending.onloadend = null;
      pending.abort();
    }
  };
}

if (typeof module !== 'undefined') module.exports = startTabletEntry;
else startTabletEntry(tabletDevice());
