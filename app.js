/* AI 비서실 대시보드
 * - 세션 토큰은 sessionStorage에만 둔다(localStorage 사용 안 함).
 * - 401이면 조용히 로그아웃 화면으로 돌아간다.
 * - 비밀값 없음: 여기서 쓰는 건 공개 클라이언트 ID와 릴레이 주소뿐.
 */
(function () {
  'use strict';

  var CFG = window.AI_OFFICE_CONFIG || {};
  var API_BASE = String(CFG.RELAY_BASE_URL || '').replace(/\/+$/, '');
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '');

  var SESSION_KEY = 'aiOffice.session';
  var MODE_KEY = 'aiOffice.mode';
  var TURNS_KEY = 'aiOffice.turns';

  var OFFICE_POLL_MS = 25000; // 25초
  var ROOM_POLL_MS = 28000; // 28초

  var PEOPLE = {
    me: { label: '나', initial: '나' },
    pickle: { label: '피클AI', initial: '피' },
    muse: { label: '메타 뮤즈', initial: '뮤' }
  };

  var session = null;
  var state = { tab: 'office', target: 'pickle', mode: 'single', turns: 4 };
  var officeItems = new Map();
  var feedItems = [];
  var hiddenIds = new Set();
  var timers = { office: null, room: null };
  var inFlight = { office: false, room: false, booted: false };

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  var ui = {
    login: $('#login-screen'),
    app: $('#app'),
    gsi: $('#gsi-button'),
    loginError: $('#login-error'),
    meEmail: $('#me-email'),
    logout: $('#logout'),
    tabs: $$('.tab'),
    panels: { office: $('#tab-office'), room: $('#tab-room') },
    targetGroup: $('#target-group'),
    officeForm: $('#office-form'),
    officeMessage: $('#office-message'),
    officeSend: $('#office-send'),
    officeAnswers: $('#office-answers'),
    officeStatus: $('#office-status'),
    modeToggle: $('#mode-toggle'),
    pills: $('#turn-pills'),
    roomForm: $('#room-form'),
    roomMessage: $('#room-message'),
    roomSend: $('#room-send'),
    modeHint: $('#mode-hint'),
    feed: $('#chat-feed'),
    roomStatus: $('#room-status'),
    tidy: $('#tidy'),
    untidy: $('#untidy'),
    toast: $('#toast')
  };

  // ── 작은 도구들 ─────────────────────────────────────────
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function personFor(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function parseMeeting(item) {
    var match = String(item.message || '').match(/^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([\s\S]*)$/);
    if (!match) return null;
    return { index: Number(match[1]), max: Number(match[2]), rest: match[3] };
  }

  function topicOnly(item) {
    var parsed = parseMeeting(item);
    if (!parsed) return item.message || '';
    // 머리말을 떼고 주제 원문만 남긴다.
    return parsed.rest.split(/\n{2,}/)[0].trim();
  }

  function toast(message) {
    if (!ui.toast) return;
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(function () { ui.toast.hidden = true; }, 4000);
  }

  // ── 세션 ───────────────────────────────────────────────
  function readSession() {
    try {
      var raw = window.sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expires_at && parsed.expires_at * 1000 <= Date.now()) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function saveSession(next) {
    session = next;
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch (error) {
      /* 저장이 막혀도 이 탭에서는 계속 쓴다 */
    }
  }

  function clearSession() {
    session = null;
    try { window.sessionStorage.removeItem(SESSION_KEY); } catch (error) {}
  }

  function showLogin(message) {
    clearSession();
    officeItems.clear();
    feedItems = [];
    hiddenIds.clear();
    ui.app.hidden = true;
    ui.login.hidden = false;
    if (message) {
      ui.loginError.textContent = message;
      ui.loginError.hidden = false;
    }
  }

  function showApp() {
    ui.login.hidden = true;
    ui.app.hidden = false;
    ui.meEmail.textContent = session && session.email ? session.email : '';
    ui.loginError.hidden = true;
  }

  function expireSession() {
    window.clearInterval(timers.office);
    window.clearInterval(timers.room);
    showLogin('세션이 만료되었습니다. 다시 로그인해 주세요.');
  }

  // ── API ────────────────────────────────────────────────
  function api(path, options) {
    var opts = options || {};
    var method = opts.method || 'GET';
    var headers = {};
    if (opts.body !== undefined && opts.body !== null) headers['Content-Type'] = 'application/json';
    if (session && session.token) headers.Authorization = 'Bearer ' + session.token;

    return fetch(API_BASE + path, {
      method: method,
      headers: headers,
      body: opts.body === undefined || opts.body === null ? undefined : JSON.stringify(opts.body)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.status === 401) {
          if (!opts.keepSession) expireSession();
          throw new Error(data.detail || '로그인이 필요합니다.');
        }
        if (!response.ok) {
          var detail = data && data.detail;
          if (Array.isArray(detail)) detail = '입력값을 확인해 주세요.';
          throw new Error(detail || ('요청 실패 (' + response.status + ')'));
        }
        return data;
      });
    }, function () {
      throw new Error('서버에 연결하지 못했습니다. config.js의 RELAY_BASE_URL과 Render 상태를 확인해 주세요.');
    });
  }

  // ── 로그인 ─────────────────────────────────────────────
  function configProblem() {
    var problems = [];
    if (!CLIENT_ID || CLIENT_ID.indexOf('YOUR_') === 0) problems.push('GOOGLE_CLIENT_ID');
    if (!API_BASE || API_BASE.indexOf('https://YOUR-') === 0) problems.push('RELAY_BASE_URL');
    return problems;
  }

  function initLogin() {
    var problems = configProblem();
    if (problems.length) {
      ui.loginError.textContent = 'config.js에 ' + problems.join(', ') + ' 값을 넣어 주세요.';
      ui.loginError.hidden = false;
      return;
    }
    waitForGoogle(0);
  }

  function waitForGoogle(tries) {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        ux_mode: 'popup',
        cancel_on_tap_outside: true
      });
      ui.gsi.innerHTML = '';
      window.google.accounts.id.renderButton(ui.gsi, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        locale: 'ko',
        width: 260
      });
      return;
    }
    if (tries > 40) {
      ui.loginError.textContent = 'Google 로그인 스크립트를 불러오지 못했습니다. 네트워크를 확인해 주세요.';
      ui.loginError.hidden = false;
      return;
    }
    window.setTimeout(function () { waitForGoogle(tries + 1); }, 250);
  }

  function onGoogleCredential(credential) {
    if (!credential || !credential.credential) return;
    ui.loginError.hidden = true;
    api('/api/auth/google', { method: 'POST', body: { id_token: credential.credential }, keepSession: true })
      .then(function (data) {
        saveSession({
          token: data.session_token,
          email: data.email,
          name: data.name || data.email,
          expires_at: data.expires_at
        });
        showApp();
        boot();
      })
      .catch(function (error) {
        ui.loginError.textContent = error.message || '로그인에 실패했습니다.';
        ui.loginError.hidden = false;
      });
  }

  // ── 탭·모드 ────────────────────────────────────────────
  function setTab(tab) {
    state.tab = tab;
    ui.tabs.forEach(function (button) {
      var active = button.getAttribute('data-tab') === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Object.keys(ui.panels).forEach(function (key) {
      ui.panels[key].hidden = key !== tab;
    });
    if (tab === 'office') {
      loadOfficeHistory().then(pollOffice).catch(function () {});
    } else {
      syncRoom().catch(function () {});
    }
  }

  function setTarget(target) {
    state.target = target === 'muse' ? 'muse' : 'pickle';
    $$('#target-group .seg').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-target') === state.target);
    });
    ui.officeMessage.placeholder = state.target === 'pickle'
      ? '피클AI에게 한 번만 물어볼 질문. 예: 이번 주 일정 한눈에 정리해 줘.'
      : '메타 뮤즈에게 한 번만 물어볼 질문. 예: 이 문장 다듬어 줘.';
  }

  function readMode() {
    var mode = 'single';
    var turns = 4;
    try {
      mode = window.sessionStorage.getItem(MODE_KEY) === 'meeting' ? 'meeting' : 'single';
      var stored = Number(window.sessionStorage.getItem(TURNS_KEY));
      if (stored === 4 || stored === 6 || stored === 8) turns = stored;
    } catch (error) {}
    return { mode: mode, turns: turns };
  }

  function setMode(mode, turns) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    if (turns) state.turns = turns;
    try {
      window.sessionStorage.setItem(MODE_KEY, state.mode);
      window.sessionStorage.setItem(TURNS_KEY, String(state.turns));
    } catch (error) {}
    $$('#mode-toggle .mode').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-mode') === state.mode);
    });
    ui.pills.hidden = state.mode !== 'meeting';
    $$('#turn-pills .pill').forEach(function (button) {
      button.classList.toggle('active', Number(button.getAttribute('data-turns')) === state.turns);
    });
    if (state.mode === 'meeting') {
      ui.roomMessage.placeholder = '회의 주제를 적어 주세요. ' + state.turns + '턴이면 ' + state.turns + '번 주고받아요.';
      ui.modeHint.textContent = '회의는 서버가 턴 수를 세고, 마지막 턴 답변이 오면 끝납니다.';
    } else {
      ui.roomMessage.placeholder = '한 번만 물어볼 질문을 적어 주세요.';
      ui.modeHint.textContent = '1회 질문은 메타 뮤즈에게 바로 갑니다.';
    }
  }

  // ── 말풍선 ─────────────────────────────────────────────
  function avatar(who) {
    return el('div', 'avatar ' + who, PEOPLE[who].initial);
  }

  function bubbleRow(who, text, item, turnLabel) {
    var row = el('div', 'row ' + who);
    var wrap = el('div', 'bubble-wrap');
    var meta = el('div', 'meta');
    meta.appendChild(el('span', 'name', PEOPLE[who].label));
    if (turnLabel) meta.appendChild(el('span', 'turn-badge', '회의 ' + turnLabel));
    var when = timeLabel(item && item.created_at);
    if (when) meta.appendChild(el('span', 'time', when));
    wrap.appendChild(meta);
    wrap.appendChild(el('div', 'bubble', text));
    if (who === 'me') {
      row.appendChild(wrap);
      row.appendChild(avatar(who));
    } else {
      row.appendChild(avatar(who));
      row.appendChild(wrap);
    }
    return row;
  }

  function badgeRow(item) {
    var who = personFor(item.source);
    var label = '🤝 회의 ' + item.turn_index + '/' + item.max_turns + ' · ' + PEOPLE[who].label +
      (item.status === 'pending' ? '에게 전달 중' : ' 답변 도착');
    return el('div', 'meeting-badge', label);
  }

  function typingRow(who, item) {
    var row = el('div', 'row ' + who);
    var wrap = el('div', 'bubble-wrap');
    var meta = el('div', 'meta');
    meta.appendChild(el('span', 'name', PEOPLE[who].label));
    if (item && item.turn_index) meta.appendChild(el('span', 'turn-badge', '회의 ' + item.turn_index + '/' + item.max_turns));
    wrap.appendChild(meta);
    var bubble = el('div', 'bubble typing');
    bubble.appendChild(el('span', 'dot'));
    bubble.appendChild(el('span', 'dot'));
    bubble.appendChild(el('span', 'dot'));
    wrap.appendChild(bubble);
    wrap.appendChild(el('p', 'waiting', '다음 답변을 기다려요'));
    row.appendChild(avatar(who));
    row.appendChild(wrap);
    return row;
  }

  function renderFeed() {
    var items = feedItems.slice().sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    ui.feed.innerHTML = '';
    if (!items.length) {
      ui.feed.appendChild(el('p', 'empty', '아직 대화가 없습니다. 아래에서 첫 질문을 보내 보세요.'));
      return;
    }
    var fragment = document.createDocumentFragment();
    items.forEach(function (item) {
      if (hiddenIds.has(item.id)) return;
      var isMeeting = Boolean(item.meeting_id);
      var turnLabel = item.turn_index ? item.turn_index + '/' + item.max_turns : null;
      if (isMeeting && item.turn_index >= 2) {
        // 2턴 이후 중계문: 말풍선 대신 가운데 한 줄 배지로 접는다.
        fragment.appendChild(badgeRow(item));
      } else {
        var text = isMeeting && item.turn_index === 1 ? topicOnly(item) : (item.message || '');
        fragment.appendChild(bubbleRow('me', text, item, turnLabel));
      }
      if (item.reply) {
        fragment.appendChild(bubbleRow(personFor(item.source), item.reply, item, turnLabel));
      } else {
        fragment.appendChild(typingRow(personFor(item.source), item));
      }
    });
    ui.feed.appendChild(fragment);
    ui.feed.scrollTop = ui.feed.scrollHeight;
  }

  function renderOffice() {
    var items = Array.prototype.slice.call(officeItems.values())
      .filter(function (item) { return !item.meeting_id; })
      .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });

    ui.officeAnswers.innerHTML = '';
    if (!items.length) {
      ui.officeAnswers.appendChild(el('p', 'empty', '아직 보낸 지시가 없습니다.'));
    }
    var waiting = 0;
    items.forEach(function (item) {
      var card = el('article', 'answer-card');
      var head = el('header', 'card-head');
      var tag = el('span', 'tag ' + personFor(item.source), PEOPLE[personFor(item.source)].label + '에게');
      head.appendChild(tag);
      head.appendChild(el('span', 'time', timeLabel(item.created_at)));
      card.appendChild(head);
      card.appendChild(el('p', 'question', item.message || ''));
      if (item.reply) {
        card.appendChild(el('p', 'answer', item.reply));
      } else {
        waiting += 1;
        card.appendChild(el('p', 'answer waiting', '답변을 기다리는 중…'));
      }
      ui.officeAnswers.appendChild(card);
    });
    ui.officeStatus.textContent = waiting ? waiting + '건 대기' : '대기 없음';
    ui.officeStatus.classList.toggle('busy', waiting > 0);
  }

  // ── 동기화 ─────────────────────────────────────────────
  function loadOfficeHistory() {
    return api('/api/agent-chat/feed?limit=100').then(function (data) {
      (data.items || []).forEach(function (item) {
        if (item.meeting_id) return;
        if (!officeItems.has(item.id)) officeItems.set(item.id, item);
      });
      renderOffice();
    });
  }

  function pollOffice() {
    if (!session || inFlight.office) return Promise.resolve();
    inFlight.office = true;
    return api('/api/muse-chat/replies?acked=false&limit=50')
      .then(function (data) {
        var toAck = [];
        (data.items || []).forEach(function (item) {
          if (item.meeting_id) return; // 회의 답변은 채팅방 몫
          officeItems.set(item.id, item);
          if (!item.acked) toAck.push(item.id);
        });
        renderOffice();
        if (toAck.length) {
          return api('/api/muse-chat/ack', { method: 'POST', body: { ids: toAck } }).catch(function () {});
        }
        return null;
      })
      .catch(function (error) {
        if (session) toast(error.message);
      })
      .then(function () { inFlight.office = false; });
  }

  function syncRoom() {
    if (!session || inFlight.room) return Promise.resolve();
    inFlight.room = true;
    ui.roomStatus.textContent = '동기화 중…';
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        feedItems = data.items || [];
        renderFeed();
        // 화면에 띄운 회의 항목은 확인 처리한다(서버 보관 정리용).
        var toAck = feedItems.filter(function (item) {
          return item.status === 'done' && item.meeting_id && !item.acked;
        }).map(function (item) { return item.id; });
        if (toAck.length) {
          api('/api/muse-chat/ack', { method: 'POST', body: { ids: toAck } }).catch(function () {});
        }
        ui.roomStatus.textContent = '동기화 ' + timeLabel(new Date().toISOString());
      })
      .catch(function (error) {
        if (session) {
          ui.roomStatus.textContent = '동기화 실패';
          toast(error.message);
        }
      })
      .then(function () { inFlight.room = false; });
  }

  // ── 보내기 ─────────────────────────────────────────────
  function sendOffice(event) {
    event.preventDefault();
    var text = ui.officeMessage.value.trim();
    if (!text) return;
    ui.officeSend.disabled = true;
    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, target: state.target, meeting_turns: 1 }
    }).then(function (data) {
      officeItems.set(data.item.id, data.item);
      ui.officeMessage.value = '';
      renderOffice();
      window.setTimeout(function () { pollOffice(); }, 3000);
    }).catch(function (error) {
      toast(error.message);
    }).then(function () { ui.officeSend.disabled = false; });
  }

  function sendRoom(event) {
    event.preventDefault();
    var text = ui.roomMessage.value.trim();
    if (!text) return;
    var payload = { message: text };
    if (state.mode === 'meeting') {
      payload.meeting_turns = state.turns;
      payload.topic = text;
    } else {
      payload.target = 'muse';
      payload.meeting_turns = 1;
    }
    ui.roomSend.disabled = true;
    api('/api/muse-chat/send', { method: 'POST', body: payload })
      .then(function (data) {
        ui.roomMessage.value = '';
        if (data.item) {
          feedItems.push(data.item);
          renderFeed();
        }
        return syncRoom();
      })
      .catch(function (error) { toast(error.message); })
      .then(function () { ui.roomSend.disabled = false; });
  }

  // ── 화면 정리(서버는 그대로) ────────────────────────────
  function tidyFeed() {
    feedItems.forEach(function (item) { hiddenIds.add(item.id); });
    renderFeed();
  }

  function untidyFeed() {
    hiddenIds.clear();
    renderFeed();
  }

  // ── 시작 ───────────────────────────────────────────────
  function startTimers() {
    window.clearInterval(timers.office);
    window.clearInterval(timers.room);
    timers.office = window.setInterval(function () {
      if (state.tab === 'office' && document.visibilityState !== 'hidden') pollOffice();
    }, OFFICE_POLL_MS);
    timers.room = window.setInterval(function () {
      if (state.tab === 'room' && document.visibilityState !== 'hidden') syncRoom();
    }, ROOM_POLL_MS);
  }

  function boot() {
    var stored = readMode();
    setTarget(state.target);
    setMode(stored.mode, stored.turns);
    setTab('office');
    startTimers();
    inFlight.booted = true;
  }

  function wire() {
    ui.tabs.forEach(function (button) {
      button.addEventListener('click', function () {
        setTab(button.getAttribute('data-tab'));
      });
    });
    $$('#target-group .seg').forEach(function (button) {
      button.addEventListener('click', function () {
        setTarget(button.getAttribute('data-target'));
      });
    });
    $$('#mode-toggle .mode').forEach(function (button) {
      button.addEventListener('click', function () {
        setMode(button.getAttribute('data-mode'), state.turns);
      });
    });
    $$('#turn-pills .pill').forEach(function (button) {
      button.addEventListener('click', function () {
        setMode('meeting', Number(button.getAttribute('data-turns')));
      });
    });
    ui.officeForm.addEventListener('submit', sendOffice);
    ui.roomForm.addEventListener('submit', sendRoom);
    ui.tidy.addEventListener('click', tidyFeed);
    ui.untidy.addEventListener('click', untidyFeed);
    ui.logout.addEventListener('click', function () {
      try { window.google && window.google.accounts && window.google.accounts.id.disableAutoSelect(); } catch (error) {}
      window.clearInterval(timers.office);
      window.clearInterval(timers.room);
      showLogin('로그아웃했습니다.');
      initLogin();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !session) return;
      if (state.tab === 'office') loadOfficeHistory().then(pollOffice).catch(function () {});
      else syncRoom();
    });
  }

  wire();
  session = readSession();
  if (session) {
    showApp();
    boot();
  } else {
    showLogin('');
    initLogin();
  }
})();
