/* 用户端单页应用 */
(function () {
  'use strict';
  const HOUR = 3600000;
  const LANGS = ['es', 'pt', 'ru', 'en'];
  const S = {
    token: lsGet('token'),
    config: null,
    me: null, meAt: 0,          // meAt: 拿到 me 时的 performance.now()
    invites: null, withdrawals: null,
    authMode: 'login',
  };
  const $app = document.getElementById('app');

  function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function lsSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }

  // ---------------- 多语言 ----------------
  function lang() {
    const l = lsGet('lang') || (S.me && S.me.user.lang) || (S.config && S.config.default_lang) || 'es';
    return LANGS.includes(l) ? l : 'es';
  }
  function t(k, p) {
    const d = I18N[lang()] || I18N.es;
    let s = d[k] != null ? d[k] : (I18N.en[k] != null ? I18N.en[k] : k);
    if (p) for (const [a, b] of Object.entries(p)) s = s.split('{' + a + '}').join(b);
    return s;
  }
  function errText(e) {
    const code = (e && e.code) || 'NETWORK';
    const k = 'e_' + code;
    const d = I18N[lang()];
    return d[k] || I18N.en[k] ? t(k, e.params || {}) : t('e_SERVER_ERROR');
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 2) => Number(n || 0).toFixed(d);
  const fdate = (ms) => { const d = new Date(ms); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

  // ---------------- 接口 ----------------
  async function api(path, body, method) {
    let res;
    try {
      res = await fetch(path, {
        method: method || (body ? 'POST' : 'GET'),
        headers: Object.assign({ 'Content-Type': 'application/json' }, S.token ? { Authorization: 'Bearer ' + S.token } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw { code: 'NETWORK' }; }
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const err = { code: data.error || 'SERVER_ERROR', params: data.params };
      if (res.status === 401 || err.code === 'BANNED') {
        setToken(null);
        if (err.code === 'BANNED') toast(t('e_BANNED'));
        go('#/login');
      }
      throw err;
    }
    return data;
  }
  function setToken(tk) { S.token = tk; lsSet('token', tk); if (!tk) { S.me = null; S.invites = null; S.withdrawals = null; } }
  async function loadMe() { const m = await api('/api/me'); setMe(m); return m; }
  function setMe(m) { S.me = m; S.meAt = performance.now(); }

  // ---------------- 小组件 ----------------
  let toastTimer;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }
  const $sheet = document.getElementById('sheet');
  function openSheet(html, bind, center) {
    $sheet.innerHTML = '<div class="sheet-in">' + html + '</div>';
    $sheet.classList.toggle('center', !!center);
    $sheet.classList.remove('hidden');
    if (bind) bind($sheet);
  }
  function closeSheet() { $sheet.classList.add('hidden'); $sheet.classList.remove('center'); $sheet.innerHTML = ''; }
  // 登录/注册后的公告弹窗（标题/内容后台可编辑，点“邀请好友”跳到邀请页）
  const V_SVG = '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"><path d="M16.5 13.5 L32 52 L47.5 13.5 L40.5 13.5 L32 36.5 L23.5 13.5 Z"/></svg>';
  function showPopup() {
    const p = S.config.popup;
    openSheet(`<div class="popup">
      <div class="popup-logo">${V_SVG}</div>
      ${p.title ? `<h3 class="popup-title">${esc(p.title)}</h3>` : ''}
      ${p.content ? `<div class="popup-body">${esc(p.content)}</div>` : ''}
      <button class="btn" id="popupInvite">${t('invite')}</button>
      <button class="popup-skip" id="popupSkip">${t('later')}</button></div>`, (el) => {
      el.querySelector('#popupInvite').onclick = () => { closeSheet(); go('#/invite'); };
      el.querySelector('#popupSkip').onclick = closeSheet;
    }, true);
  }
  // 网页版点“开始”时提示下载 APP
  function showDownloadPrompt() {
    const url = S.config.apk_url;
    const canDl = !!url && !IS_IOS;
    openSheet(`<div class="popup">
      <div class="popup-logo">${V_SVG}</div>
      <h3 class="popup-title">${t('need_app_title')}</h3>
      <div class="popup-body">${IS_IOS ? t('ios_only') : t('need_app_desc')}</div>
      ${canDl ? `<button class="btn" id="dlBtn">${t('download_app')}</button>` : ''}
      <button class="popup-skip" id="popupSkip">${t('later')}</button></div>`, (el) => {
      const dl = el.querySelector('#dlBtn');
      if (dl) dl.onclick = () => {
        const a = document.createElement('a');
        a.href = url; a.download = (S.config.site_name || 'app') + '.apk';
        document.body.appendChild(a); a.click(); a.remove();
      };
      el.querySelector('#popupSkip').onclick = closeSheet;
    }, true);
  }
  $sheet.addEventListener('click', (e) => { if (e.target === $sheet) closeSheet(); });
  function confirmBox(msg) {
    return new Promise((resolve) => {
      openSheet(`<div class="sheet-msg">${esc(msg)}</div><div class="sheet-btns"><button data-v="0">${t('cancel')}</button><button class="primary" data-v="1">${t('ok')}</button></div>`, (el) => {
        el.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => { closeSheet(); resolve(b.dataset.v === '1'); });
      });
    });
  }
  function langSheet() {
    openSheet(`<div class="sheet-title">${t('language')}</div>` + LANGS.map((l) =>
      `<button data-l="${l}" class="${l === lang() ? 'on' : ''}"><span>${I18N[l]._name}</span><span>${l === lang() ? '✓' : ''}</span></button>`).join(''), (el) => {
      el.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => {
        lsSet('lang', b.dataset.l);
        document.documentElement.lang = b.dataset.l;
        if (S.token) api('/api/lang', { lang: b.dataset.l }).catch(() => {});
        closeSheet(); render();
      });
    });
  }
  async function copyText(text) {
    let ok = false;
    try { if (window.AndroidBridge && AndroidBridge.copy) { AndroidBridge.copy(text); ok = true; } } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(text); ok = true; } catch {} }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-100px;opacity:0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      try { ok = document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    toast(ok ? t('copied') + ': ' + text : text);
  }

  // 在安卓 APP 里打开时不显示“下载 APP”；苹果手机不能安装 APK，也不显示
  const IN_APP = /AIComputeApp/i.test(navigator.userAgent) || !!window.AndroidBridge;
  const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const showDownload = () => !!(S.config && S.config.apk_url) && !IN_APP && !IS_IOS;
  const downloadCard = () => showDownload() ? `<a class="dl-card" href="${esc(S.config.apk_url)}" download="${esc(S.config.site_name)}.apk">
      <span class="dl-ic"><img src="/icon.svg" alt=""></span><span class="dl-tx"><b>${esc(S.config.site_name)}</b><span>${t('download_app')}</span></span><span class="dl-go">${ICON.down}</span></a>` : '';

  const ICON = {
    android: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.6 9.48l1.84-3.18a.38.38 0 0 0-.66-.38l-1.86 3.22A11.5 11.5 0 0 0 12 8.08c-1.77 0-3.43.39-4.92 1.06L5.22 5.92a.38.38 0 0 0-.66.38L6.4 9.48A10.8 10.8 0 0 0 1 18h22a10.8 10.8 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/></svg>',
    gift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="8" width="18" height="13" rx="1"/><path d="M3 12h18M12 8v13M12 8S10 3 7.5 4 8 8 12 8zm0 0s2-5 4.5-4S16 8 12 8z"/></svg>',
    id: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M6 16c.6-1.5 1.7-2 3-2s2.4.5 3 2M14 10h4M14 14h3"/></svg>',
    cash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/></svg>',
    out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5" stroke-linecap="round"/></svg>',
  };

  function topbar(title, back) {
    return `<div class="topbar">${back ? `<button class="back" data-go="${back}">‹</button>` : ''}
      <div class="title">${esc(title)}</div>
      <button class="lang-btn" id="langBtn">${ICON.globe}<span>${lang().toUpperCase()}</span></button></div>`;
  }
  function tabbar(cur) {
    return `<nav class="tabbar"><button data-go="#/home" class="${cur === 'home' ? 'on' : ''}">${ICON.home}<span>${t('nav_home')}</span></button>
      <button data-go="#/me" class="${cur === 'me' ? 'on' : ''}">${ICON.user}<span>${t('nav_me')}</span></button></nav>`;
  }
  function bindCommon() {
    const lb = document.getElementById('langBtn');
    if (lb) lb.onclick = langSheet;
    $app.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go));
  }

  // ---------------- 路由 ----------------
  function go(h) { if (location.hash === h) render(); else location.hash = h; }
  window.addEventListener('hashchange', render);

  async function render() {
    document.documentElement.lang = lang();
    if (S.config) document.title = S.config.site_name;
    const r = (location.hash || '').replace(/^#\//, '') || 'home';
    if (!S.token) { if (r !== 'login' && r !== 'register') return go('#/login'); S.authMode = r; return renderAuth(); }
    if (r === 'login' || r === 'register') return go('#/home');
    if (!S.me) { $app.innerHTML = '<div class="center-load"><div class="spinner"></div></div>'; try { await loadMe(); } catch (e) {
      if (!S.token) return;
      $app.innerHTML = `<div class="center-load"><div style="text-align:center"><div class="muted">${errText(e)}</div><button class="btn" style="width:160px" id="retry">↻</button></div></div>`;
      document.getElementById('retry').onclick = render; return; } }
    const pages = { home: renderHome, me: renderMe, invite: renderInvite, kyc: renderKyc, withdraw: renderWithdraw, about: renderAbout };
    (pages[r] || renderHome)();
    bindCommon();
    // 登录/注册进入后弹一次公告（每次打开 App 只弹一次）
    if (S.config && S.config.popup && S.config.popup.enabled && !S.popupShown) { S.popupShown = true; showPopup(); }
  }

  // ---------------- 登录 / 注册 ----------------
  function renderAuth() {
    const reg = S.authMode === 'register';
    const preCode = new URLSearchParams(location.search).get('code') || lsGet('ref') || '';
    $app.innerHTML = topbar('') + `<div class="page sub">
      <div class="auth-head"><img class="logo" src="/icon.svg" alt=""><h1>${esc(S.config.site_name)}</h1></div>
      <form class="card form" id="authForm" autocomplete="on">
        <label>${t('username')}</label><input class="input" name="username" autocomplete="username" maxlength="20" required>
        ${reg ? `<div class="hint">${t('username_hint')}</div>` : ''}
        <label>${t('password')}</label><input class="input" name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" maxlength="32" required>
        ${reg ? `<div class="hint">${t('password_hint')}</div>
        <label>${t('confirm_password')}</label><input class="input" name="password2" type="password" autocomplete="new-password" maxlength="32" required>
        <label>${t('invite_code_opt')}</label><input class="input" name="invite_code" maxlength="12" value="${esc(preCode)}" style="text-transform:uppercase">` : ''}
        <button class="btn" type="submit">${reg ? t('register') : t('login')}</button>
        <a class="link" href="${reg ? '#/login' : '#/register'}">${reg ? t('have_account') : t('no_account')}</a>
      </form>${downloadCard()}</div>`;
    bindCommon();
    const f = document.getElementById('authForm');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(f));
      if (reg && fd.password !== fd.password2) return toast(t('e_PASSWORD_MISMATCH'));
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const body = { username: fd.username.trim(), password: fd.password };
        if (reg) { body.invite_code = (fd.invite_code || '').trim(); if (lsGet('lang')) body.lang = lsGet('lang'); }
        const r = await api(reg ? '/api/register' : '/api/login', body);
        setToken(r.token);
        if (reg) lsSet('ref', null);
        go('#/home');
      } catch (err) { toast(errText(err)); btn.disabled = false; }
    };
  }

  // ---------------- 首页 ----------------
  function liveState() {
    const m = S.me;
    const now = m.server_now + (performance.now() - S.meAt);
    let bal = m.balance;
    let active = m.mining.active;
    if (active) {
      const until = m.mining.end == null ? now : Math.min(now, m.mining.end);
      bal += Math.max(0, until - m.server_now) / HOUR * m.rate;
      if (m.mining.end != null && now >= m.mining.end) active = false;
    }
    return { now, bal, active, left: m.mining.end != null ? Math.max(0, m.mining.end - now) : null };
  }
  function hms(ms) { const s = Math.floor(ms / 1000); const p = (x) => String(x).padStart(2, '0'); return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; }

  function renderHome() {
    const m = S.me;
    $app.innerHTML = topbar(S.config.site_name) + `<div class="page">
      <div class="core">
        <div class="ring" id="ring"><div class="ring-in">
          <div class="lbl">${t('balance')}</div>
          <div class="val" id="bal">0.0000</div>
          <div class="rate">+${m.rate} ${t('per_hour')}</div>
        </div></div>
        <button class="start-btn" id="startBtn"></button>
        <div class="state-tip" id="tip"></div>
      </div>
      <div class="stats">
        <div class="stat"><b>1</b><span>${t('base_rate')}</span></div>
        <div class="stat"><b>+${Math.min(m.invites, m.max_invites)}</b><span>${t('invite_bonus')}</span></div>
        <div class="stat"><b>${m.invites}/${m.max_invites}</b><span>${t('friends')}</span></div>
      </div>
      <p class="muted" style="text-align:center;margin-top:18px">${t('keeps_running')}</p>
    </div>` + tabbar('home');
    document.getElementById('startBtn').onclick = async (e) => {
      // 开启“必须用 APP”且当前是网页：弹出下载提示，不运行算力
      if (S.config.require_app && !IN_APP) return showDownloadPrompt();
      e.currentTarget.disabled = true;
      try { setMe(await api('/api/mining/start', {})); } catch (err) { toast(errText(err)); try { await loadMe(); } catch {} }
      tickHome();
    };
    tickHome();
  }
  let ended = false;
  function tickHome() {
    const bal = document.getElementById('bal');
    if (!bal || !S.me) return;
    const st = liveState();
    bal.textContent = fmt(st.bal, 4);
    document.getElementById('ring').classList.toggle('on', st.active);
    const btn = document.getElementById('startBtn');
    btn.disabled = st.active;
    btn.textContent = st.active ? t('running') : t('start');
    const tip = document.getElementById('tip');
    if (st.active) tip.textContent = st.left == null ? t('running_forever') : `${t('time_left')} ${hms(st.left)}`;
    else tip.textContent = S.me.mining.start ? t('session_ended') : t('tap_start');
    // 本轮刚结束时，从服务器同步一次
    if (S.me.mining.active && !st.active && !ended) { ended = true; loadMe().then(() => { ended = false; tickHome(); }).catch(() => { ended = false; }); }
  }
  setInterval(tickHome, 1000);
  // 定时与回到前台时与服务器同步
  setInterval(() => { if (S.token && S.me && !document.hidden) loadMe().then(() => refreshLight()).catch(() => {}); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.token && S.me) loadMe().then(() => refreshLight()).catch(() => {}); });
  function refreshLight() { const r = (location.hash || '').replace(/^#\//, '') || 'home'; if (r === 'home') render(); else tickHome(); }

  // ---------------- 我的 ----------------
  function kycBadge(st) { return `<span class="badge ${st === 'none' ? '' : st}">${t('kyc_' + st)}</span>`; }
  function renderMe() {
    const m = S.me;
    const tg = S.config.telegram;
    $app.innerHTML = topbar(t('nav_me')) + `<div class="page">
      <div class="card">
        <div class="profile"><div class="avatar">${V_SVG}</div>
          <div style="flex:1"><div style="font-weight:600;font-size:17px">${esc(m.user.username)}</div><div class="muted">ID ${esc(m.user.display_id || m.user.id)}</div></div></div>
        <div class="row" style="margin-top:16px"><div><div class="muted">${t('hourly_rate')}</div><div class="big-rate">${m.rate} <span style="font-size:14px">${t('per_hour')}</span></div></div>
          <div style="text-align:right"><div class="muted">${t('balance')}</div><div style="font-size:18px;font-weight:600" id="meBal">${fmt(liveState().bal, 2)}</div></div></div>
      </div>
      <div class="card"><div class="muted" style="margin-bottom:8px">${t('my_invite_code')}</div>
        <div class="code-box"><span class="code">${esc(m.user.invite_code)}</span><button class="btn-sm" id="copyCode">${t('copy')}</button></div></div>
      <div class="menu">
        <button data-go="#/invite">${ICON.gift}<span class="lb">${t('invite')}</span><span class="rt">${m.invites}/${m.max_invites}</span><span class="arr">›</span></button>
        <button data-go="#/kyc">${ICON.id}<span class="lb">${t('kyc')}</span>${kycBadge(m.kyc.status)}<span class="arr">›</span></button>
        <button data-go="#/withdraw">${ICON.cash}<span class="lb">${t('withdraw')}</span><span class="arr">›</span></button>
        ${S.config.about && S.config.about.content.trim() ? `<button data-go="#/about">${ICON.info}<span class="lb">${t('about')}</span><span class="arr">›</span></button>` : ''}
        <button id="supportBtn">${ICON.chat}<span class="lb">${t('support')}</span><span class="rt">${tg ? 'Telegram' : t('support_none')}</span><span class="arr">›</span></button>
        <button id="langBtn2">${ICON.globe}<span class="lb">${t('language')}</span><span class="rt">${I18N[lang()]._name}</span><span class="arr">›</span></button>
      </div>
      ${downloadCard()}
      <div class="menu"><button id="logoutBtn" style="color:var(--danger)">${ICON.out}<span class="lb">${t('logout')}</span></button></div>
    </div>` + tabbar('me');
    document.getElementById('copyCode').onclick = () => copyText(m.user.invite_code);
    document.getElementById('langBtn2').onclick = langSheet;
    document.getElementById('supportBtn').onclick = () => { if (!S.config.telegram) return toast(t('support_none')); openExternal(S.config.telegram); };
    document.getElementById('logoutBtn').onclick = async () => {
      if (!(await confirmBox(t('confirm_logout')))) return;
      try { await api('/api/logout', {}); } catch {}
      setToken(null); go('#/login');
    };
  }

  // ---------------- 关于 / 公司背书与项目说明 ----------------
  function renderAbout() {
    const a = (S.config && S.config.about) || { title: '', content: '' };
    $app.innerHTML = topbar(a.title || t('about'), '#/me') + `<div class="page sub">
      <div class="card">
        <div class="about-logo"><img src="/icon.svg" alt=""><span>${esc(S.config.site_name)}</span></div>
        ${a.title ? `<h3 style="text-align:center;margin:4px 0 14px">${esc(a.title)}</h3>` : ''}
        <div class="about-body">${esc(a.content)}</div>
      </div></div>`;
    bindCommon();
  }
  function openExternal(url) {
    try { if (window.AndroidBridge && AndroidBridge.openExternal) { AndroidBridge.openExternal(url); return; } } catch {}
    const w = window.open(url, '_blank', 'noopener');
    if (!w) location.href = url;
  }

  // ---------------- 邀请 ----------------
  async function renderInvite() {
    const m = S.me;
    const pct = Math.min(100, (m.invites / m.max_invites) * 100);
    $app.innerHTML = topbar(t('invite'), '#/me') + `<div class="page sub">
      <div class="card"><div class="muted" style="margin-bottom:8px">${t('my_invite_code')}</div>
        <div class="code-box"><span class="code">${esc(m.user.invite_code)}</span><button class="btn-sm" id="copyCode">${t('copy')}</button></div>
        <p class="muted" style="margin:12px 0 0">${t('invite_desc', { max: m.max_invites })}</p>
        <div class="row" style="margin-top:12px"><span>${t('friends')}</span><b>${m.invites}/${m.max_invites}</b></div>
        <div class="progress"><i style="width:${pct}%"></i></div></div>
      <div class="card"><h3>${t('invite_list')}</h3><div id="invList"><div class="empty">${t('loading')}</div></div></div></div>`;
    bindCommon();
    document.getElementById('copyCode').onclick = () => copyText(m.user.invite_code);
    try {
      const list = await api('/api/invites');
      const el = document.getElementById('invList'); if (!el) return;
      el.innerHTML = list.length ? list.map((x) => `<div class="list-item"><span>${esc(x.username)} ${x.active ? '' : `<span class="badge rejected">${t('inactive')}</span>`}</span><span class="muted">${fdate(x.created_at)}</span></div>`).join('')
        : `<div class="empty">${t('none')}</div>`;
    } catch (e) { toast(errText(e)); }
  }

  // ---------------- 证件认证 ----------------
  const kycImgs = { front: null, back: null };
  function renderKyc() {
    const k = S.me.kyc;
    let body;
    if (k.status === 'approved') body = `<div class="alert ok">${t('kyc_ok')}</div><div class="muted">${t('real_name')}: ${esc(k.name)}</div>`;
    else if (k.status === 'pending') body = `<div class="alert warn">${t('kyc_wait')}</div>`;
    else {
      body = `${k.status === 'rejected' ? `<div class="alert err">${t('kyc_rejected')}${k.note ? ' · ' + t('reject_reason') + ': ' + esc(k.note) : ''}</div>` : ''}
        <p class="muted" style="margin-top:0">${t('kyc_desc')}</p>
        <form class="form" id="kycForm">
          <label>${t('real_name')}</label><input class="input" name="real_name" maxlength="80" required>
          <label>${t('id_number')}</label><input class="input" name="id_number" maxlength="40" required>
          <div class="uploads" style="margin-top:14px">
            ${['front', 'back'].map((s) => `<div class="upload" id="up_${s}">${kycImgs[s] ? `<img src="${kycImgs[s]}">` : ''}<span>${t('pick_image')}</span><div class="cap">${t('id_' + s)}</div><input type="file" accept="image/*" data-side="${s}"></div>`).join('')}
          </div>
          <button class="btn" type="submit">${t('submit')}</button>
        </form>`;
    }
    $app.innerHTML = topbar(t('kyc'), '#/me') + `<div class="page sub"><div class="card"><div class="row" style="margin-bottom:12px"><h3 style="margin:0">${t('kyc')}</h3>${kycBadge(k.status)}</div>${body}</div></div>`;
    const f = document.getElementById('kycForm');
    if (!f) return;
    f.querySelectorAll('input[type=file]').forEach((inp) => inp.onchange = async () => {
      const file = inp.files && inp.files[0]; if (!file) return;
      try {
        kycImgs[inp.dataset.side] = await compressImage(file);
        const box = document.getElementById('up_' + inp.dataset.side);
        let img = box.querySelector('img'); if (!img) { img = document.createElement('img'); box.prepend(img); }
        img.src = kycImgs[inp.dataset.side];
      } catch { toast(t('e_IMAGE_INVALID')); }
      inp.value = '';
    });
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!kycImgs.front || !kycImgs.back) return toast(t('e_IMAGE_MISSING'));
      const fd = Object.fromEntries(new FormData(f));
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        setMe(await api('/api/kyc', { real_name: fd.real_name.trim(), id_number: fd.id_number.trim(), front: kycImgs.front, back: kycImgs.back }));
        kycImgs.front = kycImgs.back = null;
        toast(t('kyc_submitted')); render();
      } catch (err) { toast(errText(err)); btn.disabled = false; }
    };
  }
  // 压缩到最长边 1600px 的 JPEG，减小上传体积
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 1600; let w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) { URL.revokeObjectURL(url); return reject(new Error('bad')); }
        const sc = Math.min(1, max / Math.max(w, h)); w = Math.round(w * sc); h = Math.round(h * sc);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        let q = 0.85, out = c.toDataURL('image/jpeg', q);
        while (out.length > 4.5 * 1024 * 1024 * 1.37 && q > 0.4) { q -= 0.15; out = c.toDataURL('image/jpeg', q); }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad')); };
      img.src = url;
    });
  }

  // ---------------- 提现 ----------------
  function money(v, c) { return `${c.symbol}${fmt(v)} ${c.code}`; }
  async function renderWithdraw(fresh) {
    // 每次进入提现页都读取最新的货币比例（后台修改后立即生效）
    if (!fresh) { try { S.config = await api('/api/config'); } catch {} return renderWithdraw(true); }
    const m = S.me; const w = m.withdraw; const cfg = S.config;
    const curs = cfg.currencies || [];
    let cur = curs.find((c) => String(c.id) === lsGet('cur')) || curs[0];
    if (!cur) cur = { id: 0, code: '', symbol: '', rate: 0 };
    const st = liveState();
    const avail = Math.floor(st.bal * 100) / 100;
    const maxNow = Math.max(0, Math.floor(Math.min(avail, w.cap == null ? Infinity : w.cap) * 100) / 100);
    const seq = w.seq;
    const ruleCls = (i) => {
      if (w.unlimited) return i === 5 ? 'cur' : 'done';
      if (i === 5) return '';
      if (i < Math.min(seq, 4)) return 'done';
      return i === Math.min(seq, 4) ? 'cur' : '';
    };
    const rules = [1, 2, 3, 4, 5].map((i) => `<li class="${ruleCls(i)}"><span class="dot">${ruleCls(i) === 'done' ? '✓' : i}</span><span>${t('rule' + i)}</span></li>`).join('');

    let state = '';
    let canForm = false;
    if (m.kyc.status !== 'approved') state = `<div class="alert warn">${t('need_kyc')}</div><button class="btn" data-go="#/kyc">${t('go_verify')}</button>`;
    else if (w.pending) state = `<div class="alert warn">${t('has_pending')}</div>`;
    else if (!w.invites_ok) state = `<div class="alert err">${t('need_more', { need: w.required_invites, have: m.invites })}</div><button class="btn" data-go="#/invite">${t('invite')}</button>`;
    else canForm = true;

    $app.innerHTML = topbar(t('withdraw'), '#/me') + `<div class="page sub">
      <div class="notice"><b>${t('notice')}</b>${t('notice_text')}</div>
      <div class="card"><h3>${t('rules')}</h3><ul class="rules">${rules}</ul>
        <p class="muted" style="margin:8px 0 0">${w.unlimited ? t('unlimited') : t('progress', { n: seq, m: m.invites })}</p></div>
      <div class="card">
        <div class="row"><span class="muted">${t('available')}</span><b>${fmt(avail)}</b></div>
        ${canForm ? `<div class="row" style="margin-top:4px"><span class="muted">${t('max_now')}</span><b>${fmt(maxNow)}</b></div>
        <div class="row" style="margin-top:4px"><span class="muted">${t('min')}</span><span>${fmt(cfg.min_withdraw)}</span></div>
        <form class="form" id="wdForm">
          ${curs.length > 1 ? `<label>${t('currency')}</label><select class="input" name="currency_id">${curs.map((c) => `<option value="${c.id}" ${c.id === cur.id ? 'selected' : ''}>${esc(c.symbol)} ${esc(c.code)}</option>`).join('')}</select>` : ''}
          <div class="hint" id="rateInfo"></div>
          <label>${t('amount')}</label>
          <div class="amount-row"><input class="input" name="amount" inputmode="decimal" required><button type="button" id="allBtn">${t('all')}</button></div>
          <div class="hint" id="est"></div>
          <label>${t('bank_name')}</label><input class="input" name="bank_name" maxlength="100" required>
          <label>${t('account_name')}</label><input class="input" name="account_name" maxlength="100" required value="${esc(m.kyc.name)}">
          <label>${t('account_no')}</label><input class="input" name="account_no" maxlength="60" required>
          <button class="btn" type="submit">${t('submit_withdraw')}</button>
        </form>` : `<div style="margin-top:12px">${state}</div>`}
      </div>
      <div class="card"><h3>${t('records')}</h3><div id="wdList"><div class="empty">${t('loading')}</div></div></div>
    </div>`;
    bindCommon();
    const f = document.getElementById('wdForm');
    if (f) {
      const amt = f.querySelector('[name=amount]');
      const upd = () => {
        const v = Number(String(amt.value).replace(',', '.')) || 0;
        document.getElementById('rateInfo').textContent = t('rate_info', { r: `${cur.symbol}${cur.rate} ${cur.code}` });
        document.getElementById('est').textContent = `${t('estimated')}: ${money(v * cur.rate, cur)}`;
      };
      amt.oninput = upd;
      const sel = f.querySelector('[name=currency_id]');
      if (sel) sel.onchange = () => { cur = curs.find((c) => String(c.id) === sel.value) || curs[0]; lsSet('cur', String(cur.id)); upd(); };
      upd();
      document.getElementById('allBtn').onclick = () => { amt.value = fmt(maxNow); upd(); };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(f));
        const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
        try {
          setMe(await api('/api/withdraw', { amount: Number(String(fd.amount).replace(',', '.')), currency_id: cur.id, bank_name: fd.bank_name.trim(), account_name: fd.account_name.trim(), account_no: fd.account_no.trim() }));
          toast(t('withdraw_ok')); render();
        } catch (err) { toast(errText(err)); btn.disabled = false; if (err.code === 'CURRENCY_INVALID') renderWithdraw(); }
      };
    }
    try {
      const list = await api('/api/withdrawals');
      const el = document.getElementById('wdList'); if (!el) return;
      el.innerHTML = list.length ? list.map((x) => `<div class="list-item"><div><div>${fmt(x.amount)} → ${esc(money(x.money, { symbol: x.symbol, code: x.currency }))}</div>
        <div class="muted">${fdate(x.created_at)} · ${esc(x.bank_name)} ${esc(x.account_no)}</div>${x.note ? `<div class="muted">${t('reject_reason')}: ${esc(x.note)}</div>` : ''}</div>
        <span class="badge ${x.status}">${t('st_' + x.status)}</span></div>`).join('') : `<div class="empty">${t('none')}</div>`;
    } catch (e) { toast(errText(e)); }
  }

  // ---------------- 启动 ----------------
  (async function boot() {
    const code = new URLSearchParams(location.search).get('code');
    if (code) lsSet('ref', code.toUpperCase());
    for (;;) {
      try { S.config = await api('/api/config'); break; }
      catch { $app.innerHTML = `<div class="center-load"><div style="text-align:center"><div class="muted">${t('e_NETWORK')}</div><button class="btn" style="width:160px" id="retry">↻</button></div></div>`;
        await new Promise((r) => (document.getElementById('retry').onclick = r)); }
    }
    if (S.token && !location.hash.match(/^#\/(home|me|invite|kyc|withdraw|about)/)) location.hash = '#/home';
    render();
  })();
})();
