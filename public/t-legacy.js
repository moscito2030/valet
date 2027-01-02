/* Shared by the Next and standalone ES5 entry pages. */
function startTabletEntry(device, onReady) {
  'use strict';
  var id = device();
  var legacy = location.pathname === '/t-legacy.html';
  var qr = document.getElementById('tablet-qr');
  var code = document.getElementById('tablet-code');
  var error = document.getElementById('tablet-error');
  var showing = location.hash.indexOf('#qr.') === 0 ? location.hash.slice(4) : '';
  var retired;
  var back = document.getElementById('tablet-back');
  if (location.hash === '#retired') {
    document.getElementById('tablet-notice').textContent = '已被裁判退掉';
  }
  if (!id) {
    error.textContent = '請允許本機儲存並重新開啟登錄頁。';
    return;
  }
  return device.poll(id, function (data) {
    error.textContent = '';
    // Stay on the QR for the current assignment only. A new lease still opens its card.
    try {
      var returning = window.sessionStorage.getItem('valet:tablet-return');
      if (returning) {
        window.sessionStorage.removeItem('valet:tablet-return');
        if (returning === '1') showing = data.assignment && data.assignment.lease;
        else retired = returning;
      }
    } catch (e) {}
    if (data.assignment && data.assignment.lease === retired) data.assignment = null;
    if (data.assignment) {
      var card = (legacy ? '/club-legacy.html' : '/club') +
        '?event=' + encodeURIComponent(data.assignment.id) + '#tablet.' + data.assignment.lease;
      if (showing !== data.assignment.lease) {
        location.replace(card);
        return false;
      }
      back.hidden = false;
      back.onclick = function () { location.replace(card); };
    } else if (showing) {
      back.hidden = true;
      document.getElementById('tablet-notice').textContent = '已被裁判退掉';
    }
    if (data.qr) {
      qr.src = data.qr;
      qr.hidden = false;
      code.textContent = data.code;
    }
    onReady(data.assignment && data.assignment.lease);
  }, function (message) { error.textContent = message; });
}

function legacyReviews(lease) {
  var button = document.getElementById('tablet-review');
  var dialog = document.getElementById('tablet-review-dialog');
  var rows = tabletDevice.reviews(lease);
  button.hidden = !rows.length;
  button.onclick = function () {
    var list = document.getElementById('review-list');
    list.textContent = '';
    for (var i = 0; i < rows.length; i++) {
      var li = document.createElement('li');
      li.textContent = rows[i].text;
      list.appendChild(li);
    }
    dialog.onclose = function () { list.textContent = ''; };
    document.getElementById('review-close').onclick = function () { dialog.close(); };
    document.getElementById('review-clear').onclick = function () {
      try {
        for (var i = 0; i < rows.length; i++) window.localStorage.removeItem(rows[i].key);
      } catch (e) { /* Unremoved scores stay available for review. */ }
      dialog.close();
      legacyReviews(lease);
    };
    dialog.showModal();
  };
}

if (typeof module !== 'undefined') module.exports = startTabletEntry;
else startTabletEntry(tabletDevice, legacyReviews);
