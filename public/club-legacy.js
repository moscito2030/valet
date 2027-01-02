/* Standalone ES5 scorecard. Do not depend on the Next runtime or its polyfills. */
(function () {
  'use strict';

  var root = document.getElementById('card');
  var messages = document.getElementById('messages');
  var sides = ['ns', 'ew'];
  var places = { ns: ['N', 'S'], ew: ['E', 'W'] };
  var directions = { ns: '南北', ew: '東西' };
  var seats = { N: '北', E: '東', S: '南', W: '西' };
  var suits = { C: '♣\uFE0E', D: '♦\uFE0E', H: '♥\uFE0E', S: '♠\uFE0E', NT: 'NT' };
  var suitNames = { C: '梅花', D: '方塊', H: '紅心', S: '黑桃', NT: '無將' };
  var vulnerabilities = { None: '雙方無身價', NS: '南北有身價', EW: '東西有身價', All: '雙方有身價' };
  var eventId = readEvent();
  var link = location.hash.slice(1).split('.');
  var token = link[0];
  var lease = link[1] || tabletDevice.remember();
  var device = tabletDevice();
  var endpoint = '/api/club/' + encodeURIComponent(eventId);
  var registrationEndpoint = endpoint + '/registration';
  var timer, request, view, seating, editor, retry, savedResult;
  var registrationVersion = '';
  var stopped = false;
  var busy = false;
  var correcting = false;
  var notice = '';
  var readError = '';
  var writeError = '';

  function readEvent() {
    var match = /(?:^|[?&])event=([^&]*)/.exec(location.search);
    try {
      return match ? decodeURIComponent(match[1].replace(/\+/g, ' ')) : '';
    } catch (e) {
      return '';
    }
  }

  function uuid() {
    var bytes = new Uint8Array(16);
    var id = '';
    var i;
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    for (i = 0; i < 16; i++) {
      if (i === 4 || i === 6 || i === 8 || i === 10) id += '-';
      id += ('0' + bytes[i].toString(16)).slice(-2);
    }
    return id;
  }

  // All event data, including player names and server messages, is plain text.
  function add(parent, tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function button(parent, label, action, disabled, className) {
    var node = add(parent, 'button', className, label);
    node.type = 'button';
    node.disabled = busy || !!disabled;
    node.onclick = function () {
      if (!busy && !node.disabled && document.body.contains(node)) action();
    };
    return node;
  }

  function pressed(node, selected) {
    node.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }

  function needsRegistration() {
    return view && view.registration && !view.registration.names;
  }

  function showMessages() {
    messages.textContent = '';
    var confirmButton = document.getElementById('confirm');
    if (confirmButton) confirmButton.disabled = busy || !!readError || !!retry;
    if (registrationVersion) add(messages, 'div', 'notice', '請用手機掃碼報名，或請裁判代辦');
    if (needsRegistration()) add(messages, 'div', 'notice', '請用手機掃描位子卡登錄姓名，或請裁判代填');
    if (notice) add(messages, 'div', 'notice', notice);
    if (writeError) {
      var warning = add(messages, 'div', 'error', writeError);
      if (retry) button(warning, retry.settle ? '重試結算' : '重試', function () { post(retry.body); });
    }
    if (readError) {
      var error = add(messages, 'div', 'error', readError);
      if (!stopped) button(error, '重試', function () { read(true); });
      if (!view) {
        var entry = add(messages, 'a', 'tablet-return', '回到平板登錄頁');
        entry.href = '/t';
        entry.onclick = tabletDevice.showCodeOnReturn;
      }
    }
  }

  function clearWrite() {
    writeError = '';
    retry = null;
    notice = '';
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
  }

  function deny(message) {
    stop();
    registrationVersion = '';
    clearWrite();
    view = seating = editor = null;
    leaveWaiting();
    root.textContent = '';
    readError = message || '連結已失效或收分模式未開啟';
    showMessages();
  }

  function retireCard(body, invalidLink) {
    var pending = body && body.result ? body : retry && retry.body;
    var line;
    if (pending && pending.result) {
      var description = document.createElement('span');
      describeResult(description, pending.result);
      var points = description.querySelector('small');
      if (points) points.textContent = ' · ' + points.textContent;
      line = view.deviceLabel + ' · 第 ' + (view.roundLabel || pending.round) + ' 圈 · 牌 ' +
        displayedBoardNumber(pending.result.board) + ' · ' + description.textContent;
    }
    busy = false;
    deny(invalidLink || '已被裁判退掉');
    function back() {
      tabletDevice.showCodeOnReturn(lease);
      location.replace('/t-legacy.html#retired');
    }
    if (line && !tabletDevice.saveReview(lease, pending.requestId, line)) {
      // If storage stopped working, don't navigate away from the only copy.
      messages.querySelector('a').target = '_blank';
      var panel = add(root, 'section', 'panel');
      add(panel, 'strong', '', '以下成績未確認送達，已停止補送。請裁判核對並補登。');
      add(panel, 'p', '', line);
      button(panel, '已核對，返回登錄頁', back, false, 'full');
      return;
    }
    if (invalidLink) tabletDevice.watchRetirement(device, lease, back);
    else back();
  }

  function send(url, body, done) {
    var xhr = new XMLHttpRequest();
    request = xhr;
    function finish(status, data, error) {
      if (request !== xhr) return;
      request = null;
      if (lease && status === 403 && data.code === 'tablet-revoked') return retireCard(body);
      if (lease && data.code === 'club-link-invalid') return retireCard(body, data.error);
      if (data.code === 'table-occupied') {
        busy = false;
        deny(data.error);
        button(root, '重試', function () { location.reload(); }, false, 'primary full');
        return;
      }
      // An unpaired member or public QR is not a scorecard yet. Only probe
      // on the initial read, never on a revoked card or a failed submission.
      if (status === 403 && data.code === 'club-link-invalid' && !view && !lease && !body && url === endpoint) {
        readRegistration();
        return;
      }
      if (status === 401 || status === 403 || status === 404 ||
          data.code === 'club-link-invalid' || data.code === 'event-archived') {
        deny(data.error);
        return;
      }
      done(status, data, error);
    }
    xhr.onload = function () {
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
      var ok = xhr.status === 200 && data && typeof data === 'object';
      finish(xhr.status, data || {}, ok ? '' : (data && data.error) || '收分卡連線失敗，請重試');
    };
    xhr.onerror = function () { finish(0, {}, '連線中斷，請重試'); };
    xhr.ontimeout = function () { finish(0, {}, '連線逾時，請重試'); };
    try {
      xhr.open(body ? 'POST' : 'GET', url, true);
      xhr.timeout = 20000;
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      if (url.indexOf(registrationEndpoint) === 0) xhr.setRequestHeader('X-Valet-Club-Entry', 'legacy');
      if (device) xhr.setRequestHeader('X-Valet-Device', device);
      if (lease) xhr.setRequestHeader('X-Valet-Lease', lease);
      if (body) xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.send(body ? JSON.stringify(body) : null);
    } catch (e) {
      xhr.onerror();
    }
  }

  function readRegistration() {
    var query = registrationVersion ? '?v=' + encodeURIComponent(registrationVersion) : '';
    send(registrationEndpoint + query, null, function (status, data, error) {
      root.textContent = '';
      readError = error;
      if (!error && !data.unchanged) {
        registrationVersion = data.status === 'pair' ? '' : data.v;
        if (data.status === 'pair') read(true);
      }
      showMessages();
    });
  }

  function read(full) {
    if (stopped || request) return;
    if (registrationVersion) return readRegistration();
    // Another room's seating can change without incrementing this table's version.
    var version = !full && view && !(seating && view.kind === 'teams') && view.v;
    var url = endpoint + (version ? '?v=' + encodeURIComponent(version) : '');
    send(url, null, function (status, data, error) {
      var unchanged = data.unchanged && view;
      readError = error || (unchanged || Array.isArray(data.boards) ? '' : '無法更新收分卡，請重試');
      if (readError) {
        if (!view) root.textContent = '';
      } else if (!unchanged) {
        if (!lease && data.lease) tabletDevice.remember(data.lease);
        lease = data.lease || lease;
        applyView(data);
      }
      showMessages();
    });
  }

  function post(body) {
    if (busy || stopped || !view) return;
    // No pre-write poll may replace the result of the mandatory readback.
    if (request) request.abort();
    busy = true;
    clearWrite();
    readError = '';
    render();
    send(endpoint, body, function (status, data, error) {
      busy = false;
      if (!error && !data.ok) error = '未確認送達，請重試';
      if (!error || status === 409) {
        // Discard the stale version even if the next GET times out.
        view = seating = editor = null;
        correcting = false;
        if (error) notice = error + ' 請重新核對最新收分卡。';
        else savedResult = body.result;
        root.textContent = '正在讀取專屬收分卡…';
        showMessages();
        read(true);
      } else {
        writeError = error;
        if (!status || status >= 500 || status === 408 || status === 429 || status === 200) {
          // A lost response may hide a committed write. Retry only the identical request.
          retry = { body: body, settle: data.code === 'club-settle-failed' };
        }
        render();
      }
      window.scrollTo(0, 0);
    });
  }

  function locked() {
    return view.accepted || view.locked || view.finalized || (retry && retry.settle);
  }

  function active() {
    return view.status === 'live' && view.phase !== 'break' && view.round > 0 &&
      view.assignment && view.boards.length && !locked();
  }

  function canEnter(row) {
    var result = row.result;
    return active() && (view.role === 'shared' || view.role === 'input') &&
      (view.assignment.lockedBoards || []).indexOf(row.number) < 0 &&
      (!result || (!result.split && result.status !== 'adjusted' && result.status !== 'cancelled'));
  }

  function board(number) {
    for (var i = 0; i < view.boards.length; i++) {
      if (view.boards[i].number === number) return view.boards[i];
    }
  }

  function sameTable(previous, next) {
    var a = previous.assignment;
    var b = next.assignment;
    return a && b && previous.round === next.round && previous.role === next.role &&
      previous.gameMode === next.gameMode && a.id === b.id && a.room === b.room &&
      a.table === b.table && a.ns === b.ns && a.ew === b.ew;
  }

  function sameScore(expected, actual) {
    if (!actual || actual.split || actual.status === 'cancelled' || actual.status === 'adjusted') return false;
    var fields = ['assignmentId', 'board', 'level', 'strain', 'doubled', 'declarer', 'tricks', 'lead'];
    return fields.every(function (key) { return expected[key] === actual[key]; }) &&
      !!expected.miniBridge === !!actual.miniBridge && Object.keys(seats).every(function (seat) {
        return (expected.hcp || {})[seat] === (actual.hcp || {})[seat];
      });
  }

  function applyView(next) {
    var previous = view;
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
    view = next;
    if (view.status === 'finished' && !lease) stop();
    // A retry may acknowledge a previous write that the director has since changed.
    if (savedResult) {
      var saved = board(savedResult.board);
      notice = saved && sameScore(savedResult, saved.result) ? '成績已儲存。' :
        '送出後本副成績或桌次已變更，請核對最新收分卡。';
      savedResult = null;
    }
    var same = previous && sameTable(previous, view);
    if (previous && (!same || !active())) {
      if (!same || !retry || !retry.settle || view.finalized ||
          retry.body.reviewVersion !== view.reviewVersion) clearWrite();
      if (editor || seating) notice = '本桌安排或收分狀態已變更，請重新核對。';
      editor = seating = null;
      correcting = false;
    }
    if (editor) {
      var row = board(editor.row.number);
      if (!row || !canEnter(row) || row.scoreVersion !== editor.row.scoreVersion ||
          JSON.stringify(row.result) !== JSON.stringify(editor.row.result) ||
          row.vulnerability !== editor.row.vulnerability || row.displayNumber !== editor.row.displayNumber) {
        var delivered = retry && retry.body.result && row && sameScore(retry.body.result, row.result);
        clearWrite();
        editor = null;
        correcting = false;
        notice = delivered ? '成績已儲存。' : '本副成績或牌組已更新，已載入最新收分卡，請重新核對。';
      }
    }
    if (retry && retry.body.confirm && retry.body.reviewVersion !== view.reviewVersion) {
      clearWrite();
      notice = '成績剛有變動，請再核對一次後確認。';
    }
    if (seating && (!view.seating || previous.seating.revision !== view.seating.revision ||
        previous.seating.side !== view.seating.side || previous.seating.completed !== view.seating.completed ||
        (previous.seating.prompt && !view.seating.prompt))) {
      clearWrite();
      seating = null;
      notice = '本桌入座已變更，請重新核對。';
    }
    if (seating && retry && JSON.stringify(previous.seating) !== JSON.stringify(view.seating)) {
      clearWrite();
      notice = '名單已變更，請重新核對入座。';
    }
    if (active() && view.seating && view.seating.prompt && !seating) {
      editor = null;
      seating = initialSeats();
    }
    render();
    if (!same) window.scrollTo(0, 0);
  }

  // Seating uses three distinct payloads: a phone, a pairs tablet, or a team tablet.
  function axes() {
    return view.seating.side ? [view.seating.side] : sides;
  }

  function sideOf(seat) {
    return seat === 'E' || seat === 'W' ? 'ew' : 'ns';
  }

  function initialSeats() {
    var options = view.seating;
    var picks = {};
    var names = view.assignment.playerNames || {};
    var visible = axes();
    for (var i = 0; i < visible.length; i++) {
      var side = visible[i];
      for (var j = 0; j < 2; j++) {
        var seat = places[side][j];
        if (options.swapped) picks[seat] = options.swapped[side] ? 1 - j : j;
        else {
          for (var k = 0; k < options[side].length; k++) {
            if (names[seat] === options[side][k].name) picks[seat] = k;
          }
        }
      }
    }
    fillUnregistered(picks);
    var recorder = options.recorderSeat;
    return {
      picks: picks,
      recorder: recorder && picks[recorder] !== undefined ? { seat: recorder, index: picks[recorder] } : null
    };
  }

  function selectedRecorder() {
    if (!view.seating || !view.seating.completed) return;
    var recorder = initialSeats().recorder;
    if (!recorder) return;
    var names = view.seating[sideOf(recorder.seat)].map(function (p) { return p.name; });
    var name = names[recorder.index];
    return { seat: recorder.seat, sortedIndex: name ? names.sort().indexOf(name) : null };
  }

  // null means no player is available. undefined still requires a roster choice.
  function fillUnregistered(picks) {
    if (view.seating.swapped) return;
    for (var i = 0; i < sides.length; i++) {
      var side = sides[i];
      var roster = view.seating[side];
      var missing = 2 - roster.filter(function (player) { return !player.occupied; }).length;
      for (var j = 1; j >= 0; j--) {
        var seat = places[side][j];
        var player = roster[picks[seat]];
        if (!player || player.occupied) {
          picks[seat] = missing > 0 ? null : undefined;
          missing--;
        }
      }
    }
  }

  function recorderSeat() {
    var recorder = seating.recorder;
    if (!recorder) return;
    var pair = places[sideOf(recorder.seat)];
    if (recorder.index === null) {
      if (seating.picks[recorder.seat] === null) return recorder.seat;
    } else {
      for (var i = 0; i < 2; i++) {
        if (seating.picks[pair[i]] === recorder.index) return pair[i];
      }
    }
  }

  function changeSeats() {
    clearWrite();
    render();
  }

  function seatButton(parent, side, seat) {
    var index = seating.picks[seat];
    var player = view.seating[side][index];
    var name = index === undefined ? '未選' : (player && player.name) || '未登記';
    var selected = recorderSeat() === seat;
    var node;
    if (view.seating.side) node = add(parent, 'div', 'seat');
    else {
      node = button(parent, '', function () {
        seating.recorder = { seat: seat, index: index };
        changeSeats();
      }, index === undefined, 'seat');
      pressed(node, selected);
      node.setAttribute('aria-label', seats[seat] + '家 ' + name +
        (index === undefined ? '' : selected ? '，輸入者' : '，指定為輸入者'));
    }
    add(node, 'small', '', seats[seat] + (selected ? ' ✓ 輸入' : ''));
    add(node, 'strong', '', name);
  }

  function rosterButton(parent, side, player, index) {
    var pair = places[side];
    var picks = seating.picks;
    var selected = picks[pair[0]] === index ? pair[0] : picks[pair[1]] === index ? pair[1] : null;
    var node = button(parent, player.name, function () {
      var seat = selected || (picks[pair[0]] === undefined ? pair[0] : pair[1]);
      picks[seat] = selected ? undefined : index;
      changeSeats();
    }, player.occupied);
    if (player.occupied) add(node, 'small', '', player.occupied);
    pressed(node, !!selected);
  }

  function seatingSide(parent, side) {
    var roster = view.seating[side];
    var pair = places[side];
    var left = pair[0], right = pair[1];
    var picks = seating.picks;
    var choosing = picks[left] === undefined || picks[right] === undefined;
    var occupied = roster.length && roster.every(function (p) { return !!p.occupied; });
    var section = add(parent, 'section', 'lineup');
    var label = directions[side];
    var isTeam = view.kind === 'teams';
    var name = isTeam || !roster.some(function (p) { return p.name; }) ? view.names[side] : '';
    var heading = add(section, 'h2', isTeam ? 'seating-team-heading' : '');
    add(heading, 'span', '', label + '　' + view.assignment[side].toUpperCase());
    if (name) add(heading, 'span', isTeam ? 'seating-team-name' : '', ' ' + name);
    var row = add(section, 'div', 'row');
    seatButton(row, side, left);
    if (view.seating.swapped) {
      button(row, '對調', function () {
        var first = picks[left];
        picks[left] = picks[right];
        picks[right] = first;
        changeSeats();
      }, false, 'middle').setAttribute('aria-label', label + '對調');
    } else if (roster.length && !occupied && !choosing) {
      button(row, '重選', function () {
        picks[left] = picks[right] = undefined;
        changeSeats();
      }, false, 'middle').setAttribute('aria-label', label + '重選');
    } else if (choosing) {
      add(row, 'span', 'middle').setAttribute('aria-hidden', 'true');
    }
    seatButton(row, side, right);
    if (choosing || occupied) {
      var choices = add(section, 'div', roster.length > 4 ? 'roster three' : 'roster');
      for (var i = 0; i < roster.length; i++) rosterButton(choices, side, roster[i], i);
    }
    return choosing;
  }

  function finishSeats() {
    var options = view.seating;
    var picks = seating.picks;
    var body = {
      requestId: uuid(), round: view.round, assignmentId: view.assignment.id,
      revision: options.revision
    };
    if (options.side) {
      body.seating = { swap: picks[places[options.side][0]] === 1 };
    } else {
      body.recorderSeat = recorderSeat();
      body.seating = options.swapped ?
        { swapped: { ns: picks.N === 1, ew: picks.E === 1 } } : { players: picks };
    }
    post(body);
  }

  function renderSeats(panel) {
    var visible = axes();
    var missing = [];
    fillUnregistered(seating.picks);
    for (var i = 0; i < visible.length; i++) {
      if (seatingSide(panel, visible[i])) missing.push(visible[i]);
    }
    var ready = !missing.length && (view.seating.side || recorderSeat());
    var prompt = missing.length ? '請選' + (missing.length === 2 ? '兩隊' : directions[missing[0]]) + '上場的人' :
      ready ? '入座完成' : '請點選負責輸入的人';
    button(panel, busy ? '送出中…' : prompt, finishSeats, !ready || retry, 'primary full');
    if (!view.seating.prompt) button(panel, '取消更改', function () {
      seating = null;
      changeSeats();
    }, false, 'full');
  }

  function displayedBoardNumber(number) {
    var row = board(number);
    if (row && row.displayNumber != null) return row.displayNumber;
    var maximum = view.maxBoardNumber;
    if (maximum == null) maximum = view.kind === 'pairs' ? 0 : 32;
    return maximum ? (number - 1) % maximum + 1 : number;
  }

  function boardRange(numbers) {
    var sorted = numbers.map(displayedBoardNumber).sort(function (a, b) { return a - b; })
      .filter(function (n, i, list) { return !i || n !== list[i - 1]; });
    var parts = [];
    for (var i = 0; i < sorted.length; i++) {
      var start = i;
      while (sorted[i + 1] === sorted[i] + 1) i++;
      parts.push(i - start >= 2 ? sorted[start] + '-' + sorted[i] : sorted.slice(start, i + 1).join(', '));
    }
    return parts.join(', ');
  }

  function departureName(parent, prefix, name) {
    // Keep the first character with the opening quote, including surrogate pairs.
    var first = /^[\uD800-\uDBFF]/.test(name) ? 2 : 1;
    add(parent, 'span', 'departure-prefix', prefix + '「' + name.slice(0, first));
    parent.appendChild(document.createTextNode(name.slice(first) + '」'));
  }

  function moveText(move) {
    if (move.kind === 'pending') return '桌次待公布';
    if (move.kind === 'bye') return '輪空';
    return '第 ' + move.table + ' 桌';
  }

  function locationLabel(place) {
    return place.kind === 'table' ? '第 ' + place.table + ' 桌' : '中繼' + place.relay;
  }

  function renderDepartures() {
    var panel = add(root, 'section', 'panel club-departures');
    panel.setAttribute('aria-label', '離席指示');
    if (!view.departures) {
      add(panel, 'h2', '', '本賽段結束');
      return;
    }
    add(panel, 'h2', '', '下一圈 · 第 ' + view.nextRoundLabel + ' 圈');
    for (var i = 0; i < view.departures.length; i++) {
      var move = view.departures[i];
      var row = add(panel, 'p', 'seating-team-heading');
      add(row, 'span', '', directions[move.side] + ' ');
      var text = add(row, 'span', 'seating-team-name');
      departureName(text, view.assignment[move.side].toUpperCase(), move.name);
      text.appendChild(document.createTextNode(' '));
      add(text, 'strong', '', '→ ' + moveText(move));
      if (move.kind === 'move') {
        text.appendChild(document.createTextNode(' '));
        departureName(text, 'vs ' + move.opponentId.toUpperCase(), move.opponentName);
      }
    }
    var passing = view.boardPassing;
    if (passing) {
      panel = add(root, 'section', 'panel guide');
      add(panel, 'h2', '', '傳牌');
      add(panel, 'p', '', '本桌牌組送往 ' + locationLabel(passing.send.to) + ' · 牌號 ' + boardRange(passing.send.boards));
      add(panel, 'p', '', '下一圈牌組來自 ' + locationLabel(passing.receive.from) + ' · 牌號 ' + boardRange(passing.receive.boards));
    }
  }

  function renderGuide() {
    var guide = view.tableGuide || view.guide;
    var panel = add(root, 'section', 'panel guide');
    if (view.status === 'finished') {
      add(panel, 'h2', '', '賽事已結束');
      return;
    }
    if (view.status === 'review') add(panel, 'h2', '', '成績覆核中，如有疑義請向裁判提出更正。');
    if (guide && guide.kind === 'complete') {
      add(panel, 'h2', '', '沒有下一圈');
    } else if (guide && guide.kind === 'pending') {
      add(panel, 'h2', '', view.mode === 'table' ? '等待本桌下一圈安排' : '等待裁判公布下一圈安排');
    } else if (guide && guide.kind === 'bye') {
      add(panel, 'h2', '', '第 ' + guide.round + ' 圈輪空');
    } else if (view.status === 'live') {
      if (guide && guide.kind === 'table') {
        add(panel, 'h2', '', '下一圈 · 第 ' + (guide.roundLabel || guide.round) + ' 圈');
        add(panel, 'p', '', view.tableGuide ? guide.label + ' · 南北 ' + guide.ns + ' / 東西 ' + guide.ew :
          '第 ' + guide.table + ' 桌' + (guide.direction === 'NS' ? '南北' : '東西') + ' · 對手 ' + guide.opponentName);
        add(panel, 'p', '', '牌號 ' + boardRange(guide.boards));
      }
      add(panel, 'p', '', '等待裁判開放下一圈');
    }
  }

  function signed(value) {
    return value < 0 ? '−' + (-value) : value > 0 ? '+' + value : '0';
  }

  function deltaText(value) {
    return value === 0 ? '=' : signed(value);
  }

  function normalLead(value) {
    var symbols = { '♠': 'S', '♤': 'S', '♥': 'H', '♡': 'H', '♦': 'D', '♢': 'D', '♣': 'C', '♧': 'C' };
    var text = (value || '').trim().toUpperCase().replace(/[\uFE0E\uFE0F]/g, '')
      .replace(/[Ａ-Ｚ０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); })
      .replace(/[♠♤♥♡♦♢♣♧]/g, function (s) { return symbols[s]; });
    var card = text.replace('10', 'T').replace(/^(\S)\s+(\S)$/, '$1$2')
      .replace(/^([AKQJT2-9])([SHDC])$/, '$2$1');
    return text === '10' || /^[SHDC][AKQJT2-9]$/.test(card) ? card : text;
  }

  function suitClass(suit) {
    return suit === 'D' || suit === 'H' ? 'red' : 'black';
  }

  function contractText(r) {
    if (!r.level) return 'Pass';
    return r.level + suits[r.strain] + (r.doubled === 2 ? 'x' : r.doubled === 4 ? 'xx' : '') +
      ' ' + seats[r.declarer] + ' ' + deltaText(r.tricks - r.level - 6);
  }

  function addContract(parent, r) {
    add(parent, 'strong', r.level ? suitClass(r.strain) : '', contractText(r));
    var lead = normalLead(r.lead);
    if (r.level && lead) {
      add(parent, 'span', 'muted', ' / ');
      var value = /^[SHDC][AKQJT2-9]$/.test(lead) ? suits[lead[0]] + lead[1] : lead;
      add(parent, 'span', suitClass(lead[0]), value).setAttribute('aria-label', '首引 ' + value);
    }
  }

  function splitFork(parent) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '100%');
    svg.setAttribute('viewBox', '0 0 12 40');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M0 20H5 M12 10H8Q5 10 5 13V27Q5 30 8 30H12');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(path);
    parent.appendChild(svg);
  }

  function splitContract(parent, side, r) {
    var line = add(parent, 'span', 'split-contract');
    add(line, 'small', '', directions[side] + ' ');
    addContract(line, r);
  }

  function describeResult(parent, r) {
    if (!r) return;
    if (r.status === 'cancelled') add(parent, 'span', '', '取消');
    else if (r.status === 'adjusted') {
      add(parent, 'span', '', '調整分 南北 ' + r.adjusted.ns + ' / 東西 ' + r.adjusted.ew);
    } else if (r.split) {
      var contracts = add(parent, 'span', 'split-contracts');
      splitFork(contracts);
      splitContract(contracts, 'ns', r.split.ns);
      splitContract(contracts, 'ew', r.split.ew);
    } else addContract(parent, r);
    if (r.hcp) {
      var points = ['N', 'E', 'S', 'W'].map(function (s) {
        return seats[s] + ' ' + (r.hcp[s] == null ? '—' : r.hcp[s]);
      });
      add(parent, 'small', '', '大牌點 ' + points.join(' · '));
    }
  }

  function isTeamTablet() {
    return view.kind === 'teams' && !view.knockout && view.mode === 'table';
  }

  function recorderSide() {
    if (!isTeamTablet()) return;
    var recorder = view.seating && view.seating.recorderSeat;
    return recorder ? sideOf(recorder) : view.recorderSide;
  }

  function matchup(panel, entering) {
    var row = add(panel, 'div', 'row matchup');
    var assignment = view.assignment;
    var options = view.seating;
    for (var i = 0; i < sides.length; i++) {
      var side = sides[i];
      var group = add(row, 'div', 'team');
      var ours = entering && recorderSide() === side;
      var role = view.mode === 'pair' ? (side === 'ns' ? ' · 輸入' : ' · 確認') : '';
      var jackpot = view.jackpots && view.jackpots[assignment[side]];
      add(group, 'small', '', directions[side] + (ours ? ' · 我方' : role) +
        (jackpot ? ' · 彩金 +' + jackpot.toLocaleString('zh-TW') : ''));
      var names = [];
      for (var j = 0; j < 2; j++) {
        var seat = places[side][j];
        var player = assignment.playerNames && assignment.playerNames[seat];
        if (!player && options && options.swapped && options[side].length) {
          player = options[side][options.swapped[side] ? 1 - j : j].name;
        }
        names.push(player || '未登記');
      }
      var label = view.names[side] || '';
      var lineup = names.join(' / ');
      var showPlayers = view.kind === 'teams' || (names.some(function (name) { return name !== '未登記'; }) &&
        lineup.replace(/\s/g, '') !== label.replace(/\s/g, ''));
      if (showPlayers) add(group, 'strong', '', lineup);
      add(group, showPlayers ? 'small' : 'strong', '', assignment[side].toUpperCase() + ' ' + label);
    }
  }

  function boardRow(parent, row, entering, showEW) {
    var r = row.result;
    var number = displayedBoardNumber(row.number);
    var editable = entering && canEnter(row);
    var element = editable ? button(parent, '', function () {
      clearWrite();
      editor = openEditor(row);
      render();
      window.scrollTo(0, 0);
    }, false, 'board') : add(parent, 'div', 'board');
    if (row.corrected && !locked()) element.className += ' corrected';
    var line = add(element, 'span', 'row line');
    add(line, 'strong', 'number', '牌 ' + number);
    var description = add(line, 'span', 'description');
    if (!r && editable && isTeamTablet()) {
      description.appendChild(document.getElementById('score-pencil').content.cloneNode(true));
    } else describeResult(description, r);
    var protectedBoard = (view.assignment.lockedBoards || []).indexOf(row.number) >= 0;
    var status = locked() || protectedBoard ? '已鎖定' : r ? '已收分' : '未收分';
    add(line, 'span', 'status', status);
    var played = r && r.status !== 'cancelled' && r.status !== 'adjusted';
    var ns = played ? (r.split ? r.split.ns : r).nsScore : null;
    var ew = played ? -(r.split ? r.split.ew : r).nsScore : null;
    var mark = played && r.split ? '*' : '';
    add(line, 'strong', 'score', ns == null ? '—' : signed(ns) + mark);
    if (showEW) add(line, 'strong', 'score', ew == null ? '—' : signed(ew) + mark);
    if (editable) element.setAttribute('aria-label', (r ? '更正' : '輸入') + '牌 ' + number +
      (r ? '，' + description.textContent + '，南北 ' + signed(ns) + (showEW ? '，東西 ' + signed(ew) : '') : ''));
  }

  function renderMatchTotals(panel) {
    var summary = add(panel, 'div', 'team-match-summary');
    summary.setAttribute('aria-label', '本場比數，南北在左、東西在右');
    function row(label, scores) {
      var line = add(summary, 'div');
      add(line, 'span', '', label);
      add(line, 'span', '', scores[0]);
      add(line, 'span', '', scores[1]);
    }
    row('', [view.assignment.ns.toUpperCase(), view.assignment.ew.toUpperCase()]);
    for (var i = 0; i < view.matchTotals.length; i++) {
      row(view.matchTotals[i].label, view.matchTotals[i].scores);
    }
  }

  function confirmScores() {
    if (!window.confirm('鎖定後，只有裁判能修改本桌本圈成績。')) return;
    post({
      requestId: uuid(), round: view.round, confirm: true,
      reviewVersion: view.reviewVersion, localRevision: view.localRevision
    });
  }

  function renderCard(panel) {
    var count = view.boards.filter(function (row) { return !!row.result; }).length;
    var total = view.boards.length;
    var complete = count === total && total === view.assignment.boards.length;
    var reviewing = view.role === 'shared' && complete && !correcting;
    var entering = active() && !reviewing && view.role !== 'confirm';
    var showEW = recorderSide() === 'ew' || view.role === 'confirm';
    matchup(panel, entering);
    var meta = add(panel, 'div', 'row meta');
    add(meta, 'span', 'score', '南北原始分');
    if (showEW) add(meta, 'span', 'score', '東西原始分');
    for (var i = 0; i < total; i++) boardRow(panel, view.boards[i], entering, showEW);
    if (view.matchTotals) renderMatchTotals(panel);

    if (view.finalized) add(panel, 'p', 'hint', '本圈已結算');
    else if (locked()) add(panel, 'p', 'hint', '已鎖定，更正請找裁判');
    else if (view.phase === 'break') add(panel, 'p', 'hint', '圈間休息，暫停輸入與確認');
    else if (active()) {
      if (view.role === 'input') {
        add(panel, 'p', 'hint', complete ? '待對方確認' : '請由南北輸入全部成績，再由東西確認。');
      } else if (view.role === 'confirm' && !complete) {
        add(panel, 'p', 'hint', '尚缺 ' + (total - count) + ' 副成績，請先補齊。');
      } else if (complete && (view.role === 'confirm' || reviewing)) {
        if (reviewing) add(panel, 'p', 'hint', '請交給對方核對上方全部成績。');
        var actions = add(panel, 'div', 'row actions');
        button(actions, busy ? '送出中…' : '確認並鎖定', confirmScores, retry || readError, 'primary').id = 'confirm';
        if (reviewing) button(actions, '有誤，返回更正', function () {
          clearWrite();
          correcting = true;
          render();
        }, retry);
      } else if (complete && correcting) {
        button(panel, '返回核對', function () { correcting = false; render(); }, false, 'full');
      }
    }
  }

  // Match lib/scoring.ts for the save button. Persisted scores always come from GET.
  function contractScore(r, vulnerability) {
    if (!r.level) return 0;
    var ns = sideOf(r.declarer) === 'ns';
    var vul = !r.miniBridge && (vulnerability === 'All' || vulnerability === (ns ? 'NS' : 'EW'));
    var over = r.tricks - r.level - 6;
    var score;
    if (over < 0) {
      var down = -over;
      score = -down * (vul ? 100 : 50);
      if (r.doubled > 1) {
        score = -(vul ? 200 + (down - 1) * 300 :
          100 + Math.min(2, down - 1) * 200 + Math.max(0, down - 3) * 300) * r.doubled / 2;
      }
    } else {
      var price = r.strain === 'C' || r.strain === 'D' ? 20 : 30;
      var tricks = (r.level * price + (r.strain === 'NT' ? 10 : 0)) * r.doubled;
      score = tricks + (tricks >= 100 ? (vul ? 500 : 300) : 50);
      score += over * (r.doubled === 1 ? price : (vul ? 200 : 100) * r.doubled / 2);
      if (r.doubled > 1) score += 50 * r.doubled / 2;
      if (r.level === 6) score += vul ? 750 : 500;
      if (r.level === 7) score += vul ? 1500 : 1000;
    }
    return ns ? score : -score;
  }

  function openEditor(row) {
    var r = row.result;
    var played = r && r.level;
    var lead = played ? normalLead(r.lead) : '';
    var hcp = {};
    var keys = r && r.hcp ? Object.keys(r.hcp) : [];
    for (var i = 0; i < keys.length; i++) hcp[keys[i]] = r.hcp[keys[i]];
    return {
      row: row, level: r ? r.level : null,
      strain: played ? r.strain : null, declarer: played ? r.declarer : null,
      doubled: played ? r.doubled : 1, tricks: played ? r.tricks : null,
      page: played ? Math.floor((r.tricks - r.level - 6 + 2) / 5) : 0,
      leadSuit: lead.slice(0, 1), rank: lead.slice(1), hcp: hcp
    };
  }

  function resultInput() {
    var d = editor;
    if (d.level === null || (d.level && (!d.strain || !d.declarer || d.tricks === null))) return null;
    var oldPass = d.row.result && !d.row.result.level ? d.row.result : {};
    var result = {
      assignmentId: view.assignment.id, board: d.row.number, level: d.level,
      strain: d.strain || oldPass.strain || 'NT', doubled: d.level ? d.doubled : 1,
      declarer: d.declarer || oldPass.declarer || 'N', tricks: d.level ? d.tricks : 0,
      lead: d.level ? d.leadSuit + d.rank : '', miniBridge: view.gameMode === 'minibridge'
    };
    if (Object.keys(d.hcp).length) result.hcp = d.hcp;
    return result;
  }

  function choose(field, value) {
    clearWrite();
    if (field === 'level' && editor.level !== value) {
      if (value === 0) {
        editor.tricks = null;
        editor.leadSuit = editor.rank = '';
      }
      editor.page = editor.tricks === null ? 0 : Math.floor((editor.tricks - value - 6 + 2) / 5);
    }
    editor[field] = field === 'doubled' && editor.doubled === value ? 1 : value;
    render();
  }

  function resultDisabled() {
    return !editor.level || !editor.strain || !editor.declarer;
  }

  function chip(row, field, value, label, name, style) {
    var disabled = field !== 'level' && !editor.level;
    if (field === 'tricks' || field === 'leadSuit' || field === 'rank') disabled = resultDisabled();
    var node = button(row, label, function () { choose(field, value); }, disabled, style);
    pressed(node, !disabled && editor[field] === value);
    if (name) node.setAttribute('aria-label', name);
  }

  function group(parent, label, style) {
    var section = add(parent, 'div', 'field ' + (style || ''));
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', label);
    add(section, 'div', 'muted', label);
    return section;
  }

  function suitButtons(row, lead) {
    var options = lead ? ['S', 'H', 'D', 'C'] : ['C', 'D', 'H', 'S', 'NT'];
    for (var i = 0; i < options.length; i++) {
      var suit = options[i];
      chip(row, lead ? 'leadSuit' : 'strain', suit, suits[suit],
        (lead ? '首引' : '') + suitNames[suit], 'suit ' + suitClass(suit));
    }
  }

  function miniButton(row, level, strain) {
    var node = button(row, level + suits[strain], function () {
      editor.strain = strain;
      choose('level', level);
    }, false, suitClass(strain));
    pressed(node, editor.level === level && editor.strain === strain);
  }

  function contractFields(panel) {
    var mini = view.gameMode === 'minibridge';
    var i, row, section;
    if (mini) {
      section = group(panel, '迷你橋牌合約');
      row = add(section, 'div', 'row');
      var strains = ['C', 'D', 'H', 'S', 'NT'];
      for (i = 0; i < strains.length; i++) miniButton(row, 1, strains[i]);
      row = add(section, 'div', 'row');
      miniButton(row, 3, 'NT');
      miniButton(row, 4, 'H');
      miniButton(row, 4, 'S');
      miniButton(row, 5, 'C');
      miniButton(row, 5, 'D');
    } else {
      section = group(panel, '線位');
      chip(add(section, 'div', 'row'), 'level', 0, 'Pass');
      row = add(section, 'div', 'row');
      for (i = 1; i <= 7; i++) chip(row, 'level', i, i, i + ' 階');
      suitButtons(add(group(panel, '合約花色'), 'div', 'row'), false);
    }
    row = add(group(panel, '莊家'), 'div', 'row');
    var order = ['N', 'E', 'S', 'W'];
    for (i = 0; i < order.length; i++) chip(row, 'declarer', order[i], order[i], seats[order[i]]);
    if (!mini) {
      row = add(group(panel, '賭倍（選填）'), 'div', 'row doubles');
      chip(row, 'doubled', 2, '賭倍（DBL）');
      chip(row, 'doubled', 4, '再賭倍（RDBL）');
    }
  }

  function trickFields(panel) {
    var level = editor.level;
    var target = 6 + level;
    var start = editor.page * 5 - 2;
    var first = level ? Math.max(start, -target) : -2;
    var last = level ? Math.min(start + 4, 13 - target) : 2;
    var range = deltaText(first) + (first === last ? '' : '…' + deltaText(last));
    var held = editor.tricks === null ? null : editor.tricks - target;
    if (held !== null && (held < first || held > last)) range += ' · 已選 ' + deltaText(held);
    var section = group(panel, '實得墩數' + (level ? '　' + range : ''));
    var row = add(section, 'div', 'row tricks');
    var before = !level || first > -target;
    var after = !level || last < 13 - target;
    if (before) button(row, '‹', function () {
      editor.page--; render();
    }, resultDisabled()).setAttribute('aria-label', '更宕的結果');
    else row.className += ' end';
    for (var i = first; i <= last; i++) {
      chip(row, 'tricks', target + i, deltaText(i));
    }
    if (after) button(row, '›', function () {
      editor.page++; render();
    }, resultDisabled()).setAttribute('aria-label', '更超的結果');
  }

  function leadFields(panel) {
    var groupNode = group(panel, '首引（選填）');
    var row = add(groupNode, 'div', 'row');
    suitButtons(row, true);
    button(row, '清除', function () {
      editor.leadSuit = '';
      choose('rank', '');
    }, resultDisabled() || (!editor.leadSuit && !editor.rank)).setAttribute('aria-label', '清除首引');
    var ranks = 'AKQJT98765432';
    var rankRows = add(groupNode, 'div', 'ranks');
    for (var i = 0; i < ranks.length; i++) {
      if (i === 0 || i === 7) row = add(rankRows, 'div', 'row');
      chip(row, 'rank', ranks[i], ranks[i], '首引 ' + ranks[i]);
    }
  }

  function hcpProblem() {
    var required = view.gameMode === 'chicago';
    var hcp = editor.hcp;
    var expected = editor.row.hcp;
    var sum = 0;
    var entered = Object.keys(hcp);
    for (var i = 0; i < entered.length; i++) {
      var seat = entered[i];
      var n = hcp[seat];
      if (n % 1 !== 0 || n < 0 || n > (required ? 40 : 37)) return '請核對' + seats[seat] + '家大牌點';
      if (expected && expected[seat] != null && n !== expected[seat]) return seats[seat] + '家大牌點與本副牌型不符';
      sum += n;
    }
    if (sum > 40 || ((required || entered.length === 4) && (entered.length < 4 || sum !== 40))) {
      var gap = 40 - sum;
      return '請填齊四家大牌點，合計須為 40 點。目前 ' + sum + ' 點' +
        (gap > 0 ? '，還差 ' + gap + ' 點' : gap < 0 ? '，超出 ' + (-gap) + ' 點' : '');
    }
    return '';
  }

  function hcpInput(row, seat) {
    var label = add(row, 'label', '', seats[seat]);
    var input = add(label, 'input');
    input.type = 'number';
    input.min = '0';
    input.max = view.gameMode === 'chicago' ? '40' : '37';
    input.disabled = busy;
    input.setAttribute('aria-label', seats[seat] + '家大牌點');
    if (editor.hcp[seat] != null) input.value = editor.hcp[seat];
    input.oninput = function () {
      clearWrite();
      if (input.value || input.validity.badInput) editor.hcp[seat] = input.valueAsNumber;
      else delete editor.hcp[seat];
      showMessages();
      updateSave();
    };
  }

  function hcpFields(panel) {
    var section = group(panel, view.gameMode === 'chicago' ? '四家大牌點（必填）' : '四家大牌點（選填）', 'hcp');
    hcpInput(add(section, 'div', 'row'), 'N');
    var middle = add(section, 'div', 'row');
    hcpInput(middle, 'W');
    hcpInput(middle, 'E');
    hcpInput(add(section, 'div', 'row'), 'S');
    add(section, 'small').id = 'points';
  }

  function declarerHint(row) {
    var hcp = row.hcp;
    if (!hcp || !editor.declarer) return '';
    var ns = hcp.N + hcp.S;
    if (ns === 20) return '兩方各 20 點，依迷你橋牌規則應重新發牌。';
    var order = 'NESW';
    var dealer = order.indexOf(row.dealer);
    var expected;
    for (var i = 0; i < 4; i++) {
      var seat = order[(dealer + i) % 4];
      if ((sideOf(seat) === 'ns') === (ns > 20) &&
          (!expected || hcp[seat] > hcp[expected])) expected = seat;
    }
    return expected === editor.declarer ? '' : '依實際牌型大牌點，莊家應為' + seats[expected] + '家。請核對或交由裁判處理。';
  }

  function updateSave() {
    var result = resultInput();
    var save = document.getElementById('save');
    var points = document.getElementById('points');
    var problem = points ? hcpProblem() : '';
    if (points) points.textContent = problem;
    var completeLead = !result || !result.lead || /^[SHDC][AKQJT2-9]$/.test(result.lead);
    var label = '儲存這副成績';
    if (result) {
      label = '儲存 ' + contractText(result);
      if (result.level) {
        var score = contractScore(result, editor.row.vulnerability);
        label += ' · ' + signed(recorderSide() === 'ew' ? -score : score);
      }
    }
    save.textContent = busy ? '儲存中…' : label;
    save.disabled = busy || !!retry || !result || !completeLead || !!problem;
  }

  function renderEditor(panel) {
    var row = editor.row;
    var mini = view.gameMode === 'minibridge';
    var header = add(panel, 'div', 'row heading');
    add(header, 'h2', '', '牌 ' + displayedBoardNumber(row.number) + ' · ' +
      (mini ? '迷你橋牌 · 無身價' : seats[row.dealer] + '發牌 · ' + vulnerabilities[row.vulnerability]));
    button(header, row.result ? '取消更正' : '取消輸入', function () { editor = null; clearWrite(); render(); });
    if (mini || view.gameMode === 'chicago') hcpFields(panel);
    contractFields(panel);
    trickFields(panel);
    leadFields(panel);
    var hint = mini && declarerHint(row);
    if (hint) add(panel, 'p', 'hint', hint).setAttribute('role', 'alert');
    button(panel, '', function () {
      post({
        requestId: uuid(), round: view.round, confirm: false,
        baseVersion: row.scoreVersion, result: resultInput(),
        recorder: selectedRecorder()
      });
    }, true, 'primary full').id = 'save';
    updateSave();
  }

  function deviceQr(parent) {
    if (lease && !retry && !busy) {
      button(parent, '裝置 QR', function () { location.replace('/t-legacy.html#qr.' + lease); }, false, 'device-qr');
    }
  }

  function leaveWaiting() {
    if (!root.parentNode.classList.contains('club-waiting')) return;
    root.parentNode.classList.remove('club-waiting');
  }

  function renderWaiting(waiting) {
    root.parentNode.classList.add('club-waiting');
    var fonts = add(root, 'link');
    fonts.rel = 'stylesheet';
    fonts.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;600;700&family=DM+Sans:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap';
    var header = add(root, 'header', 'club-page-heading');
    add(header, 'h1', '', view.deviceLabel);
    add(header, 'p', 'club-event-name', [view.name, waiting.roundLabel, waiting.status].filter(Boolean).join(' · '));
    if (waiting.teams.length) {
      var card = add(root, 'section', 'panel seating-panel waiting-card');
      for (var i = 0; i < waiting.teams.length; i++) {
        var team = waiting.teams[i];
        var row = add(card, 'section', 'seating-row');
        row.setAttribute('aria-label', directions[team.side]);
        var title = add(row, 'h2', 'seating-team-heading');
        var prefix = add(title, 'span', '', directions[team.side] + ' ');
        add(prefix, 'b', '', team.number);
        if (team.name) {
          title.appendChild(document.createTextNode(' '));
          add(title, 'b', 'seating-team-name', team.name);
        }
        if (team.players) add(row, 'p', 'waiting-roster', team.players);
      }
    }
    deviceQr(add(root, 'div', 'club-footer-links'));
  }

  function render() {
    root.textContent = '';
    showMessages();
    if (view.waiting) return renderWaiting(view.waiting);
    leaveWaiting();
    if (needsRegistration()) return;
    var table = view.deviceLabel || (view.assignment ? '第 ' + view.assignment.table + ' 桌' : view.pairName);
    var round = view.segmentLabel || (view.round ? '第 ' + (view.roundLabel || view.round) + ' 圈' : '尚未開始');
    var stake = view.gameMode === 'chicago' && view.assignment
      ? ' · 底注 ' + view.assignment.base.toLocaleString('zh-TW') : '';
    var departures = view.departures || (view.tableGuide && view.tableGuide.kind === 'complete');
    var header, panel;
    if (seating) {
      header = add(root, 'header', 'seating-header');
      add(header, 'h1', '', table);
      add(header, 'p', 'muted', view.name + ' · ' + round + (stake || ' · 牌號 ' + boardRange(view.assignment.boards)));
      panel = add(root, 'section', 'seating');
      panel.setAttribute('aria-label', '入座');
    } else {
      add(root, 'h1', '', view.name);
      if (departures) renderDepartures();
      else if (view.tableGuide) renderGuide();
      panel = add(root, 'section', editor ? 'panel editor' : 'panel');
      header = add(panel, 'div', 'row heading');
      if (stake) stake += ' · 彩池 ' + view.pot.toLocaleString('zh-TW');
      add(header, 'h2', '', table + ' · ' + round + stake);
    }
    if (editor) {
      renderEditor(panel);
      return;
    }
    deviceQr(root);
    if (seating) {
      renderSeats(panel);
      return;
    }
    if (active() && view.seating) {
      button(header, '更改入座', function () {
        seating = initialSeats();
        changeSeats();
        if (view.kind === 'teams') read(true);
      }, retry);
    }
    if (view.assignment && view.boards.length) renderCard(panel);
    else if (view.round && !view.assignment && view.mode === 'pair') add(panel, 'p', '', '本圈輪空，無需輸入或確認。');
    if (!active() && !departures && !view.tableGuide) renderGuide();
  }

  if (!eventId || !token) deny('請使用裁判提供的專屬連結');
  else {
    timer = setInterval(function () { read(false); }, 10000);
    read(true);
  }
})();
