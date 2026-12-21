'use strict';

(function () {
  const SEEN_KEY = 'hxs_safety_seen_v1';
  const FIRST_MS = 10000;
  const GAME_MS = 3000;
  const gate = document.getElementById('hxsSafetyGate');
  if (!gate) return;

  const dialog = gate.querySelector('.hxs-gate-dialog');
  const badge = document.getElementById('hxsGateBadge');
  const title = document.getElementById('hxsGateTitle');
  const lead = document.getElementById('hxsGateLead');
  const timer = document.getElementById('hxsGateTimer');
  const progress = gate.querySelector('.hxs-gate-progress');
  const progressFill = document.getElementById('hxsGateProgress');
  const cancel = document.getElementById('hxsGateCancel');
  const accept = document.getElementById('hxsGateAccept');
  const inertTargets = ['app', 'chat']
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  const state = {
    mode: null,
    totalMs: 0,
    elapsedMs: 0,
    lastTs: 0,
    rafId: 0,
    callback: null,
    previousFocus: null,
    completed: false
  };

  function hasSeen() {
    try {
      return window.localStorage.getItem(SEEN_KEY) === '1';
    } catch (error) {
      return false;
    }
  }

  function markSeen() {
    try {
      window.localStorage.setItem(SEEN_KEY, '1');
    } catch (error) {
      // If storage is unavailable, the first-visit notice will be shown again.
    }
  }

  function setPageInert(inert) {
    inertTargets.forEach((element) => {
      if (inert) element.setAttribute('inert', '');
      else element.removeAttribute('inert');
    });
  }

  function update() {
    const remaining = Math.max(0, state.totalMs - state.elapsedMs);
    const seconds = Math.ceil(remaining / 1000);
    const percent = Math.floor(Math.min(1, state.elapsedMs / state.totalMs) * 100);
    timer.textContent = state.completed
      ? '阅读完成，可以继续'
      : (document.hidden ? '计时已暂停，请返回此页面' : '还需阅读 ' + seconds + ' 秒');
    accept.textContent = state.mode === 'first'
      ? '阅读完成，继续'
      : '阅读完成，开始对局';
    accept.disabled = !state.completed;
    progress.setAttribute('aria-valuenow', String(percent));
    progressFill.style.transform = 'scaleX(' + (percent / 100) + ')';
  }

  function close(accepted) {
    if (!state.mode) return;

    const mode = state.mode;
    const callback = state.callback;
    const previousFocus = state.previousFocus;
    window.cancelAnimationFrame(state.rafId);
    state.mode = null;
    state.callback = null;
    state.completed = false;
    state.elapsedMs = 0;
    state.totalMs = 0;
    state.previousFocus = null;
    gate.hidden = true;
    setPageInert(false);

    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus({ preventScroll: true });
    }

    if (!accepted) return;
    if (mode === 'first') {
      markSeen();
      if (callback) open('game', callback);
      return;
    }
    if (mode === 'game' && callback) callback();
  }

  function tick(now) {
    if (!state.mode) return;
    if (!document.hidden) {
      state.elapsedMs = Math.min(state.totalMs, state.elapsedMs + Math.max(0, now - state.lastTs));
      if (state.elapsedMs >= state.totalMs) {
        state.completed = true;
      }
    }
    state.lastTs = now;
    update();
    if (state.completed) return;
    state.rafId = window.requestAnimationFrame(tick);
  }

  function open(mode, callback) {
    if (state.mode) return false;
    state.mode = mode;
    state.totalMs = mode === 'first' ? FIRST_MS : GAME_MS;
    state.elapsedMs = 0;
    state.lastTs = performance.now();
    state.callback = callback || null;
    state.completed = false;
    state.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    badge.textContent = mode === 'first' ? '首次访问 · 10 秒安全提示' : '每局开始前 · 3 秒安全确认';
    title.textContent = mode === 'first' ? '先了解安全底线，再进入游戏。' : '开局前，再确认安全底线。';
    lead.textContent = mode === 'first'
      ? '请阅读要点。阅读完成后可继续；也可以暂不开始或离开页面。'
      : '每次开始或加入一局前都需要确认。阅读完成后才会发送开局请求。';
    gate.hidden = false;
    setPageInert(true);
    update();
    dialog.focus({ preventScroll: true });
    state.rafId = window.requestAnimationFrame(tick);
    return true;
  }

  function requireGame(callback) {
    if (typeof callback !== 'function') return false;
    if (state.mode) {
      if (state.mode === 'first' && !state.callback) {
        state.callback = callback;
        return true;
      }
      return false;
    }
    return open(hasSeen() ? 'game' : 'first', callback);
  }

  cancel.addEventListener('click', () => close(false));
  accept.addEventListener('click', () => {
    if (state.completed) close(true);
  });

  gate.addEventListener('click', (event) => {
    if (event.target === gate.querySelector('.hxs-gate-backdrop')) close(false);
  });

  document.addEventListener('keydown', (event) => {
    if (!state.mode) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(false);
      return;
    }
    if (event.key !== 'Tab') return;

    const focusables = Array.from(gate.querySelectorAll('a[href], button:not([disabled])'));
    if (!focusables.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (!state.mode) return;
    state.lastTs = performance.now();
    window.cancelAnimationFrame(state.rafId);
    if (!document.hidden && !state.completed) {
      state.rafId = window.requestAnimationFrame(tick);
    }
    update();
  });

  window.HuaxueshaSafety = Object.freeze({ requireGame });

  if (!hasSeen()) open('first');
})();
