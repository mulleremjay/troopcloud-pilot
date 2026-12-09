/* TroopCloud fixes and speed-ups. Loaded after app.js and troopcloud-events.js.
   It overrides earlier functions by assigning to window.* (function declarations in a later
   script would be hoisted and could not call the originals). Merge these into app.js/events.js
   when those files are next refactored. */
(function () {
  'use strict';

  /* ---------- Safety: escape text from supervisor-only views ---------- */
  const escMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeStrings(value) {
    if (typeof value === 'string') return value.replace(/[&<>"']/g, c => escMap[c]);
    if (Array.isArray(value)) return value.map(escapeStrings);
    if (value && typeof value === 'object') {
      const out = {};
      for (const key of Object.keys(value)) out[key] = escapeStrings(value[key]);
      return out;
    }
    return value;
  }
  // These responses are only rendered by app.js screens that build HTML from raw strings.
  // (Event cards, chat and profile in troopcloud-events.js already escape for themselves.)
  const needsEscaping = path => path.startsWith('/api/supervisor/') || path === '/api/my-shifts' || /^\/api\/events\/\d+\/crew$/.test(path);
  const publicPaths = new Set(['/api/login', '/api/logout', '/api/me', '/api/setup', '/api/register', '/api/register/otp', '/api/password-reset/request', '/api/password-reset/confirm']);

  async function currentPushEndpoint() {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return '';
      const registration = await Promise.race([navigator.serviceWorker.getRegistration(), new Promise(resolve => setTimeout(() => resolve(null), 800))]);
      const subscription = registration && await registration.pushManager.getSubscription();
      return (subscription && subscription.endpoint) || '';
    } catch { return ''; }
  }

  /* ---------- api(): timeout, clear errors, session expiry, per-device sign-out ---------- */
  window.api = async function api(path, method = 'GET', body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      let payload = body;
      if (path === '/api/logout' || path === '/api/login') {
        const endpoint = await currentPushEndpoint();
        if (endpoint) payload = Object.assign({}, body || {}, { pushEndpoint: endpoint });
      }
      const response = await fetch(path, { method, headers: payload ? { 'Content-Type': 'application/json' } : {}, body: payload ? JSON.stringify(payload) : undefined, signal: controller.signal, credentials: 'same-origin' });
      let data = {};
      try { data = await response.json(); }
      catch { if (!response.ok) throw new Error(response.status >= 500 ? 'The server had a problem. Please try again in a moment.' : 'Request failed.'); }
      if (response.status === 401 && state.user && !publicPaths.has(path)) {
        state.user = null; clearOfflineShifts(); auth();
        throw new Error('Your session expired. Please sign in again.');
      }
      if (!response.ok) throw new Error(data.error || 'Request failed');
      return method === 'GET' && needsEscaping(path) ? escapeStrings(data) : data;
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('The request timed out. Check your connection and try again.');
      if (error instanceof TypeError) throw new Error('You appear to be offline. Please check your connection.');
      throw error;
    } finally { clearTimeout(timer); }
  };

  /* ---------- Faster start: load profile and events together ---------- */
  window.load = async function load() {
    const [profileData, eventData] = await Promise.all([api('/api/profile'), api('/api/events')]);
    saveOfflineShifts(profileData.shifts);
    if (!profileData.profile.profile_completed) { manageProfile(profileData.profile); return; }
    state.events = eventData.events;
    home();
  };

  /* ---------- Splash screen: kept, but shorter and never longer than needed ---------- */
  window.finishBoot = function finishBoot() {
    const splash = document.querySelector('#splash');
    if (!splash) return;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let recent = false;
    try {
      const last = Number(localStorage.getItem('tc-last-boot') || 0);
      recent = Date.now() - last < 12 * 3600 * 1000;
      localStorage.setItem('tc-last-boot', String(Date.now()));
    } catch { /* storage unavailable */ }
    const minimum = reduce ? 200 : recent ? 450 : 1000; // full brand moment once, quick on repeat opens
    const fade = reduce ? 0 : 360;
    const wait = Math.max(0, minimum - (performance.now() - splashStarted));
    setTimeout(() => {
      splash.classList.add('splash-out');
      setTimeout(() => { splash.remove(); resetScroll(); requestAnimationFrame(resetScroll); }, fade);
    }, wait);
  };

  /* ---------- Accessible dialogs instead of prompt() / confirm() ---------- */
  function dialog(options) {
    return new Promise(resolve => {
      const previous = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'tc-dialog-overlay';
      const box = document.createElement('div');
      box.className = 'tc-dialog';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', 'tcDialogTitle');
      const title = document.createElement('h2');
      title.id = 'tcDialogTitle';
      title.textContent = options.title;
      box.append(title);
      if (options.message) { const p = document.createElement('p'); p.textContent = options.message; box.append(p); }
      let control = null;
      if (options.field) {
        const label = document.createElement('label');
        label.textContent = options.field.label;
        control = document.createElement(options.field.type === 'select' ? 'select' : 'textarea');
        control.id = 'tcDialogField';
        label.htmlFor = control.id;
        if (options.field.type === 'select') {
          for (const [value, text] of options.field.options) { const option = document.createElement('option'); option.value = value; option.textContent = text; control.append(option); }
          if (options.field.value) control.value = options.field.value;
        } else {
          control.maxLength = options.field.maxLength || 500;
          control.placeholder = options.field.placeholder || '';
        }
        box.append(label, control);
      }
      const actions = document.createElement('div');
      actions.className = 'tc-dialog-actions';
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.textContent = options.cancelText || 'Cancel';
      const confirmButton = document.createElement('button');
      confirmButton.type = 'button';
      confirmButton.className = options.danger ? 'tc-danger' : 'tc-confirm';
      confirmButton.textContent = options.confirmText || 'Confirm';
      actions.append(cancelButton, confirmButton);
      box.append(actions);
      overlay.append(box);
      document.body.append(overlay);
      const close = value => { document.removeEventListener('keydown', onKey, true); overlay.remove(); if (previous && previous.focus) previous.focus(); resolve(value); };
      const onKey = event => {
        if (event.key === 'Escape') { event.preventDefault(); close(null); }
        if (event.key === 'Tab') {
          const focusable = [...box.querySelectorAll('button,select,textarea')];
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('click', event => { if (event.target === overlay) close(null); });
      cancelButton.onclick = () => close(null);
      confirmButton.onclick = () => close(control ? control.value : true);
      (control || confirmButton).focus();
    });
  }
  window.tcDialog = dialog;

  window.cancel = async function cancel(eventId) {
    const reason = await dialog({ title: 'Cancel this shift?', message: 'Your supervisor will be told. Please share why you can no longer work this shift.', confirmText: 'Cancel my shift', cancelText: 'Keep my shift', danger: true, field: { type: 'textarea', label: 'Reason', placeholder: 'For example: I am unwell', maxLength: 500 } });
    if (reason === null) return;
    try { await api('/api/events/' + eventId + '/cancel', 'POST', { reason }); notice('Shift cancelled. Your supervisor has been notified.'); myShifts(); }
    catch (x) { notice(x.message); }
  };
  window.changeTier = async function changeTier(id) {
    const tier = await dialog({ title: 'Set staff tier', message: 'The tier decides which roles this person can request.', confirmText: 'Save tier', field: { type: 'select', label: 'Tier', options: [['1', 'Tier 1'], ['2', 'Tier 2'], ['3', 'Tier 3']] } });
    if (tier === null) return;
    try { await api('/api/supervisor/users/' + id + '/tier', 'POST', { tier: Number(tier) }); notice('Staff tier updated.'); supervisor(); }
    catch (x) { notice(x.message); }
  };
  window.changeStatus = async function changeStatus(id, current) {
    const next = current === 'disabled' ? 'active' : 'disabled';
    const yes = await dialog({ title: next === 'disabled' ? 'Deactivate this account?' : 'Reactivate this account?', message: next === 'disabled' ? 'They will be signed out straight away and cannot sign in again until you reactivate them.' : 'They will be able to sign in and request shifts again.', confirmText: next === 'disabled' ? 'Deactivate' : 'Reactivate', danger: next === 'disabled' });
    if (!yes) return;
    try { await api('/api/supervisor/users/' + id + '/status', 'POST', { status: next }); notice('Staff account updated.'); supervisor(); }
    catch (x) { notice(x.message); }
  };
  window.completeEvent = async function completeEvent(id) {
    const yes = await dialog({ title: 'Mark event as completed?', message: 'This opens anonymous peer feedback for the crew. A completed event cannot be reopened.', confirmText: 'Complete event' });
    if (!yes) return;
    try { await api('/api/supervisor/events/' + id + '/complete', 'POST'); notice('Event completed. Peer feedback is now open for the crew.'); await load(); }
    catch (x) { notice(x.message); }
  };
  window.reviewRequest = async function reviewRequest(eventId, assignmentId, action) {
    if (action === 'decline') {
      const yes = await dialog({ title: 'Decline this request?', message: 'The staff member will be told they were not selected.', confirmText: 'Decline', danger: true });
      if (!yes) return;
    }
    try { await api('/api/supervisor/assignments/' + assignmentId + '/' + action, 'POST', {}); notice(action === 'approve' ? 'Staff member confirmed.' : 'Shift request declined.'); showRoster(eventId); }
    catch (x) { notice(x.message); }
  };

  /* ---------- Chat: no polling while the live connection is healthy, auto-reconnect, live reactions ---------- */
  window.bindChatReactionSocket = function () { /* replaced by the transport below (the old version threw on every render) */ };
  let chatSession = 0;
  const baseEventChat = window.eventChat;
  window.eventChat = window.group = async function eventChat(eventId) {
    const session = ++chatSession;
    await baseEventChat(eventId);
    if (session !== chatSession || !document.querySelector('#chatFeed')) return;
    startChatTransport(eventId, session);
  };
  function startChatTransport(eventId, session) {
    try { clearInterval(chatPoll); } catch { /* not started */ }
    let retries = 0, reactionTimer = 0;
    const inChat = () => session === chatSession && document.querySelector('#chatFeed') && String(window.__chatEventId) === String(eventId);
    const setStatus = text => { const el = document.querySelector('#chatStatus'); if (el) el.textContent = text; };
    const messagesPath = '/api/events/' + eventId + '/messages';
    const catchUp = async () => {
      try {
        const latest = await api(messagesPath);
        latest.messages.forEach(addChatMessage);
        window.__chatPresence = latest.presence || [];
        renderCrewPresence(window.__chatPresence);
        latest.messages.forEach(m => updateChatReactions(m.id, m.reactions));
      } catch { /* try again on the next tick */ }
    };
    const refreshReactions = async () => {
      try { const latest = await api(messagesPath); latest.messages.forEach(m => updateChatReactions(m.id, m.reactions)); } catch { /* ignore */ }
    };
    const handle = event => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'message') addChatMessage(payload.message);
        else if (payload.type === 'presence') {
          const all = window.__chatPresence || [], index = all.findIndex(p => Number(p.user_id) === Number(payload.presence.user_id));
          if (index >= 0) all[index] = payload.presence; else all.push(payload.presence);
          window.__chatPresence = all; renderCrewPresence(all);
        } else if (payload.type === 'reaction') {
          // The broadcast carries the reactor's own "mine" flags, so refetch to get this viewer's view.
          clearTimeout(reactionTimer); reactionTimer = setTimeout(refreshReactions, 350);
        }
      } catch { /* ignore malformed frames */ }
    };
    const schedule = () => setTimeout(connect, Math.min(15000, 1000 * Math.pow(2, Math.min(retries++, 4))));
    const bind = socket => {
      activeChatSocket = socket;
      socket.onopen = () => { retries = 0; setStatus('Live crew chat'); catchUp(); };
      socket.onmessage = handle;
      socket.onclose = () => { if (!inChat()) return; setStatus('Reconnecting…'); schedule(); };
      socket.onerror = () => { try { socket.close(); } catch { /* already closed */ } };
      if (socket.readyState === 1) { retries = 0; setStatus('Live crew chat'); }
    };
    function connect() {
      if (!inChat()) return;
      let socket;
      try { socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/api/events/' + eventId + '/chat/live'); }
      catch { schedule(); return; }
      bind(socket);
    }
    if (activeChatSocket && activeChatSocket.readyState <= 1) bind(activeChatSocket); else connect();
    chatPoll = setInterval(() => {
      if (!inChat()) {
        clearInterval(chatPoll);
        const socket = activeChatSocket;
        if (socket && socket.readyState < 2) { socket.onclose = null; try { socket.close(); } catch { /* ignore */ } }
        return;
      }
      if (document.hidden) return;
      if (activeChatSocket && activeChatSocket.readyState === 1) return; // live connection is healthy
      catchUp();
    }, 5000);
  }

  /* ---------- Small usability and accessibility improvements ---------- */
  const appRoot = document.querySelector('#app');
  if (appRoot) appRoot.removeAttribute('aria-live'); // re-announcing every screen change was noisy for screen readers
  let enhanceQueued = false;
  function enhanceInputs() {
    enhanceQueued = false;
    document.querySelectorAll('#loginForm input[name="email"],#resetRequest input[name="email"]').forEach(el => { el.autocomplete = 'username'; el.inputMode = 'email'; });
    document.querySelectorAll('#loginForm input[name="password"]').forEach(el => { el.autocomplete = 'current-password'; });
    document.querySelectorAll('#registerForm input[name="password"],#resetConfirm input[name="password"],#setupForm input[name="password"]').forEach(el => { el.autocomplete = 'new-password'; });
    document.querySelectorAll('#registerForm input[name="email"],#setupForm input[name="email"]').forEach(el => { el.autocomplete = 'email'; el.inputMode = 'email'; });
    document.querySelectorAll('input[name="mobile"],input[name="emergencyPhone"]').forEach(el => { el.inputMode = 'tel'; });
    document.querySelectorAll('#registerForm input[name="name"],#setupForm input[name="name"]').forEach(el => { el.autocomplete = 'given-name'; });
    document.querySelectorAll('#registerForm input[name="surname"],#setupForm input[name="surname"]').forEach(el => { el.autocomplete = 'family-name'; });
  }
  if (appRoot) new MutationObserver(() => { if (!enhanceQueued) { enhanceQueued = true; requestAnimationFrame(enhanceInputs); } }).observe(appRoot, { childList: true, subtree: true });
  enhanceInputs();
})();
