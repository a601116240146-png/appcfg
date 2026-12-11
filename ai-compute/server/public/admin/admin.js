/* 管理后台 */
(function () {
  'use strict';
  const $app = document.getElementById('app');
  const A = { token: ls('admin_token'), poll: null, page: 'dash', userQ: { q: '', filter: 'all', page: 1 }, wdTab: 'pending', kycTab: 'pending', lastWd: Number(ls('admin_last_wd') || 0), lastKyc: Number(ls('admin_last_kyc') || 0) };
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { return null; } }

  const ERR = {
    LOGIN_FAILED: '密码错误', TOO_MANY_ATTEMPTS: '尝试次数过多，请 15 分钟后再试', UNAUTHORIZED: '登录已过期，请重新登录',
    OLD_PASSWORD_WRONG: '原密码错误', PASSWORD_TOO_SHORT: '新密码至少 8 位', PASSWORD_INVALID: '密码需 6–32 位',
    NOT_PENDING: '该记录已被处理，请刷新', KYC_ID_USED: '该证件号已在另一个已通过的账户上使用，不能再次通过',
    BALANCE_LOW: '扣减后余额会小于 0', AMOUNT_INVALID: '数值无效', BAD_NUMBER: '数字设置无效', BAD_CODE: '货币代码需 2–10 位字母或数字，例如 MXN', BAD_SYMBOL: '请填写货币符号（最多 6 个字符）',
    BAD_RATE: '比例必须大于 0', CODE_EXISTS: '该货币代码已存在', LAST_CURRENCY: '至少要保留一种启用的货币',
    APK_INVALID: '不是有效的 APK 安装包', TOO_LARGE: '文件太大（最大 200MB）', BAD_URL: '下载链接必须以 http:// 或 https:// 开头', BAD_LANG: '语言无效', BAD_NAME: '名称需 1–40 字', TOO_LONG: '内容太长',
    NOT_FOUND: '记录不存在', NETWORK: '网络错误', SERVER_ERROR: '服务器错误',
  };
  const LANG_NAME = { es: '西班牙语 Español', pt: '葡萄牙语 Português', ru: '俄语 Русский', en: '英语 English' };
  const KYC_NAME = { none: '未认证', pending: '待审核', approved: '已通过', rejected: '已驳回' };
  const WD_NAME = { pending: '待审核', approved: '已通过', rejected: '已拒绝' };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const f2 = (n) => Number(n || 0).toFixed(2);
  const fd = (ms) => { if (!ms) return '-'; const d = new Date(ms); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

  async function api(path, body) {
    let res;
    try {
      res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (A.token || '') }, body: body ? JSON.stringify(body) : undefined });
    } catch { throw new Error(ERR.NETWORK); }
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) {
      if (res.status === 401 && !path.endsWith('/login')) { logout(); }
      throw new Error(ERR[data.error] || data.error || ERR.SERVER_ERROR);
    }
    return data;
  }
  let tt;
  function toast(m) { const el = document.getElementById('toast'); el.textContent = m; el.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('show'), 2500); }
  const $modal = document.getElementById('modal');
  function modal(html) { document.getElementById('modalBody').innerHTML = html; $modal.classList.remove('hidden'); }
  function closeModal() { $modal.classList.add('hidden'); document.getElementById('modalBody').innerHTML = ''; }
  document.getElementById('modalX').onclick = closeModal;
  $modal.onclick = (e) => { if (e.target === $modal) closeModal(); };

  function logout() { A.token = null; ls('admin_token', null); clearInterval(A.poll); A.poll = null; renderLogin(); }

  // ---------------- 登录 ----------------
  function renderLogin() {
    $app.innerHTML = `<form class="login" id="lf"><h1>管理后台登录</h1><input type="password" name="pw" placeholder="后台密码" autocomplete="current-password" required><button class="btn pri">登录</button></form>`;
    document.getElementById('lf').onsubmit = async (e) => {
      e.preventDefault();
      try { const r = await api('/admin/api/login', { password: e.target.pw.value }); A.token = r.token; ls('admin_token', r.token); start(); }
      catch (err) { toast(err.message); }
    };
  }

  // ---------------- 框架与提醒 ----------------
  const NAV = [['dash', '概览'], ['users', '用户管理'], ['ip', '同IP分析'], ['kyc', '证件审核'], ['wd', '提现审核'], ['set', '系统设置']];
  let counts = { pending_withdrawals: 0, pending_kyc: 0 };
  function shell(inner) {
    $app.innerHTML = `<div class="layout"><nav class="side"><div class="brand">管理后台</div>
      ${NAV.map(([k, n]) => `<a href="#${k}" class="${A.page === k ? 'on' : ''}"><span>${n}</span>${k === 'wd' && counts.pending_withdrawals ? `<span class="cnt">${counts.pending_withdrawals}</span>` : ''}${k === 'kyc' && counts.pending_kyc ? `<span class="cnt">${counts.pending_kyc}</span>` : ''}</a>`).join('')}
      <div class="bottom"><a href="#logout">退出登录</a></div></nav><main class="main" id="main">${inner}</main></div>`;
  }
  window.addEventListener('hashchange', route);
  function route() {
    closeModal();
    const h = location.hash.slice(1) || 'dash';
    if (h === 'logout') { api('/admin/api/logout', {}).catch(() => {}); location.hash = ''; return logout(); }
    A.page = NAV.some(([k]) => k === h) ? h : 'dash';
    if (!A.token) return renderLogin();
    ({ dash: pDash, users: pUsers, ip: pIp, kyc: pKyc, wd: pWd, set: pSet })[A.page]();
  }
  function start() {
    if ('Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission(); } catch {} }
    clearInterval(A.poll); A.poll = setInterval(poll, 10000); poll(true); route();
  }
  let audioCtx;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach((d) => { const o = audioCtx.createOscillator(); const g = audioCtx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
        g.gain.setValueAtTime(0.2, audioCtx.currentTime + d); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + d + 0.2); o.start(audioCtx.currentTime + d); o.stop(audioCtx.currentTime + d + 0.22); });
    } catch {}
  }
  function notify(text) {
    beep(); toast(text);
    try { if ('Notification' in window && Notification.permission === 'granted') new Notification('管理后台', { body: text }); } catch {}
  }
  async function poll(first) {
    if (!A.token) return;
    try {
      const p = await api('/admin/api/poll');
      const changed = p.pending_withdrawals !== counts.pending_withdrawals || p.pending_kyc !== counts.pending_kyc;
      counts = p;
      document.title = (p.pending_withdrawals ? `(${p.pending_withdrawals}) ` : '') + '管理后台';
      if (p.latest_withdraw_id > A.lastWd) { if (!first || A.lastWd) notify(`收到新的提现申请！当前待审核 ${p.pending_withdrawals} 笔`); A.lastWd = p.latest_withdraw_id; ls('admin_last_wd', String(A.lastWd)); if (A.page === 'wd' && A.wdTab === 'pending') pWd(); }
      if (p.latest_kyc_at > A.lastKyc) { if (!first || A.lastKyc) notify(`有新的证件待审核，共 ${p.pending_kyc} 个`); A.lastKyc = p.latest_kyc_at; ls('admin_last_kyc', String(A.lastKyc)); }
      if (changed) updateCounts();
    } catch {}
  }
  function updateCounts() {
    document.querySelectorAll('.side a').forEach((a) => {
      const k = a.getAttribute('href').slice(1);
      const n = k === 'wd' ? counts.pending_withdrawals : k === 'kyc' ? counts.pending_kyc : 0;
      let c = a.querySelector('.cnt');
      if (n) { if (!c) { c = document.createElement('span'); c.className = 'cnt'; a.appendChild(c); } c.textContent = n; } else if (c) c.remove();
    });
  }

  // ---------------- 概览 ----------------
  async function pDash() {
    shell('<h2>概览</h2><div class="empty">加载中…</div>');
    try {
      const s = await api('/admin/api/stats');
      document.getElementById('main').innerHTML = `<h2>概览</h2>
        ${s.pending_withdrawals ? `<div class="alert-bar"><span>有 <b>${s.pending_withdrawals}</b> 笔提现等待审核</span><a class="btn sm no" href="#wd">去处理</a></div>` : ''}
        <div class="cards">
          <div class="kpi link" data-h="users"><div class="n">${s.users}</div><div class="l">注册用户</div></div>
          <div class="kpi"><div class="n">${s.today}</div><div class="l">今日注册</div></div>
          <div class="kpi red link" data-h="ip"><div class="n">${s.sameip_users}</div><div class="l">同IP用户（${s.sameip_groups} 组）</div></div>
          <div class="kpi"><div class="n">${s.banned}</div><div class="l">已封禁</div></div>
          <div class="kpi link" data-h="kyc"><div class="n">${s.pending_kyc}</div><div class="l">证件待审核</div></div>
          <div class="kpi red link" data-h="wd"><div class="n">${s.pending_withdrawals}</div><div class="l">提现待审核</div></div>
          ${(s.approved_money.length ? s.approved_money : [{ currency: '', symbol: '', total: 0 }]).map((c) => `<div class="kpi"><div class="n">${esc(c.symbol)}${f2(c.total)}</div><div class="l">已通过提现 ${esc(c.currency)}</div></div>`).join('')}
        </div>
        <div class="panel muted" style="color:#6b7280">提示：用户名和 IP 显示为<span class="red">红色</span>的，表示该 IP 下注册了多个账户。新提现申请会在后台页面响铃并弹出提醒（请保持本页面打开，并允许浏览器通知）。</div>`;
      document.querySelectorAll('[data-h]').forEach((el) => el.onclick = () => (location.hash = el.dataset.h));
    } catch (e) { toast(e.message); }
  }

  // ---------------- 用户管理 ----------------
  function userRow(u, opts = {}) {
    const cls = [u.same_ip ? 'sameip' : '', u.status === 'banned' ? 'banned' : '', 'click'].join(' ');
    return `<tr class="${cls}" data-uid="${u.id}">
      <td>${esc(u.display_id || u.id)}</td><td class="uc">${esc(u.username)}</td>
      <td class="ipc">${esc(u.reg_ip)}${u.same_ip ? ` (${u.ip_count})` : ''}</td>
      <td>${esc(u.invite_code)}</td><td>${esc(u.inviter || '-')}</td>
      <td>${u.invites}/10</td><td>${u.rate}/h</td><td>${f2(u.balance)}</td>
      <td>${u.mining ? '<span class="tag on">运行中</span>' : '<span class="tag">停止</span>'}</td>
      <td><span class="tag ${u.kyc_status}">${KYC_NAME[u.kyc_status]}</span></td>
      <td>${u.wd_count}</td>
      <td><span class="tag ${u.status}">${u.status === 'active' ? '正常' : '已封禁'}</span></td>
      <td>${fd(u.created_at)}</td>
      ${opts.noOps ? '' : `<td class="ops"><button class="btn sm ${u.status === 'active' ? 'no' : ''}" data-ban="${u.id}" data-b="${u.status === 'active' ? 1 : 0}">${u.status === 'active' ? '封禁' : '解封'}</button></td>`}
    </tr>`;
  }
  const USER_HEAD = (noOps) => `<tr><th>ID</th><th>用户名</th><th>注册IP</th><th>邀请码</th><th>邀请人</th><th>邀请</th><th>算力/时</th><th>余额</th><th>运行</th><th>证件</th><th>已提现次数</th><th>状态</th><th>注册时间</th>${noOps ? '' : '<th>操作</th>'}</tr>`;

  function bindUserTable(root, reload) {
    root.querySelectorAll('[data-ban]').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const ban = b.dataset.b === '1';
      if (!confirm(ban ? '确定封禁该用户？将停止算力、驳回待审核提现并强制下线。' : '确定解封该用户？')) return;
      try { await api(`/admin/api/users/${b.dataset.ban}/ban`, { banned: ban }); toast('已完成'); reload(); } catch (err) { toast(err.message); }
    });
    root.querySelectorAll('tr[data-uid]').forEach((tr) => tr.onclick = () => userDetail(Number(tr.dataset.uid), reload));
  }

  async function pUsers() {
    const q = A.userQ;
    shell(`<h2>用户管理</h2><div class="panel"><div class="toolbar">
      <input id="uq" placeholder="用户名 / ID / 邀请码 / IP" value="${esc(q.q)}">
      <select id="uf">
        <option value="all">全部用户</option><option value="sameip">仅看同IP用户</option><option value="banned">已封禁</option><option value="kyc">已通过证件</option>
      </select><button class="btn pri" id="us">搜索</button>${q.ip ? `<span class="tag rejected">IP: ${esc(q.ip)} <a href="javascript:" id="clrip">×</a></span>` : ''}
      <span id="utotal" style="color:#6b7280"></span></div>
      <div class="tw"><table><thead>${USER_HEAD()}</thead><tbody id="ub"><tr><td colspan="15" class="empty">加载中…</td></tr></tbody></table></div>
      <div class="pager" id="upg"></div></div>`);
    document.getElementById('uf').value = q.filter;
    const go = () => { q.q = document.getElementById('uq').value.trim(); q.filter = document.getElementById('uf').value; q.page = 1; pUsers(); };
    document.getElementById('us').onclick = go;
    document.getElementById('uq').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    document.getElementById('uf').onchange = go;
    const clr = document.getElementById('clrip'); if (clr) clr.onclick = () => { q.ip = ''; pUsers(); };
    try {
      const params = new URLSearchParams({ q: q.q, filter: q.filter, page: q.page, ip: q.ip || '' });
      const r = await api('/admin/api/users?' + params);
      const tb = document.getElementById('ub'); if (!tb) return;
      tb.innerHTML = r.rows.length ? r.rows.map((u) => userRow(u)).join('') : '<tr><td colspan="15" class="empty">没有数据</td></tr>';
      document.getElementById('utotal').textContent = `共 ${r.total} 人`;
      const pages = Math.max(1, Math.ceil(r.total / r.size));
      document.getElementById('upg').innerHTML = `<button class="btn sm" id="pp" ${q.page <= 1 ? 'disabled' : ''}>上一页</button><span>${q.page} / ${pages}</span><button class="btn sm" id="np" ${q.page >= pages ? 'disabled' : ''}>下一页</button>`;
      document.getElementById('pp').onclick = () => { q.page--; pUsers(); };
      document.getElementById('np').onclick = () => { q.page++; pUsers(); };
      bindUserTable(tb, pUsers);
    } catch (e) { toast(e.message); }
  }

  async function userDetail(id, reload) {
    let d;
    try { d = await api('/admin/api/users/' + id); } catch (e) { return toast(e.message); }
    const u = d.user;
    const reasonName = (r) => r === 'withdraw' ? '提现扣除' : r === 'withdraw_rejected' ? '提现驳回退回' : r.startsWith('admin:') ? '后台调整' + r.slice(6) : r;
    modal(`<h2 style="margin-top:0">${u.same_ip ? `<span class="red">${esc(u.username)}</span>` : esc(u.username)} <span class="tag ${u.status}">${u.status === 'active' ? '正常' : '已封禁'}</span></h2>
      <div class="kv">
        <b>用户ID</b><span>${esc(u.display_id || u.id)}<span style="color:#9ca3af">（内部 #${u.id}）</span></span><b>注册IP</b><span class="${u.same_ip ? 'red' : ''}">${esc(u.reg_ip)}（该IP共 ${u.ip_count} 个账户）</span>
        <b>最近登录IP</b><span>${esc(u.last_ip || '-')}</span><b>邀请码</b><span>${esc(u.invite_code)}</span>
        <b>邀请人</b><span>${esc(u.inviter || '-')}</span><b>有效邀请</b><span>${u.invites}/10</span>
        <b>每小时算力</b><span>${u.rate}</span><b>当前余额</b><span>${f2(u.balance)}</span>
        <b>累计提现</b><span>${f2(u.total_withdrawn)}（${u.wd_count} 次）</span><b>算力运行</b><span>${u.mining ? '运行中' + (u.mining_end ? '，至 ' + fd(u.mining_end) : '') : '停止'}</span>
        <b>证件</b><span><span class="tag ${u.kyc_status}">${KYC_NAME[u.kyc_status]}</span> ${esc(u.kyc_name || '')} ${esc(u.kyc_number || '')}</span>
        <b>语言</b><span>${u.lang ? LANG_NAME[u.lang] : '跟随默认'}</span><b>注册时间</b><span>${fd(u.created_at)}</span><b>最近登录</b><span>${fd(u.last_login)}</span>
      </div>
      <div class="toolbar" style="margin-top:14px">
        <button class="btn ${u.status === 'active' ? 'no' : 'ok'}" id="dBan">${u.status === 'active' ? '封禁账户' : '解封账户'}</button>
        <button class="btn" id="dPw">重置密码</button><button class="btn" id="dAdj">调整算力</button>
        ${u.same_ip ? `<button class="btn no" id="dIp">查看该IP全部用户</button>` : ''}
      </div>
      <h3>同IP账户（${d.same_ip_users.length}）</h3>
      ${d.same_ip_users.length ? `<div class="tw"><table><thead>${USER_HEAD(true)}</thead><tbody>${d.same_ip_users.map((x) => userRow(x, { noOps: true })).join('')}</tbody></table></div>` : '<div class="empty">无</div>'}
      <h3>邀请的用户（${d.invitees.length}）</h3>
      ${d.invitees.length ? `<div class="tw"><table><thead>${USER_HEAD(true)}</thead><tbody>${d.invitees.map((x) => userRow(x, { noOps: true })).join('')}</tbody></table></div>` : '<div class="empty">无</div>'}
      <h3>提现记录</h3>
      ${d.withdrawals.length ? `<div class="tw"><table><thead><tr><th>ID</th><th>第几次</th><th>算力</th><th>金额</th><th>银行</th><th>户名</th><th>账号</th><th>状态</th><th>备注</th><th>时间</th></tr></thead><tbody>
        ${d.withdrawals.map((w) => `<tr><td>${w.id}</td><td>${w.seq}</td><td>${f2(w.amount)}</td><td>${esc(w.symbol)}${f2(w.money)} ${esc(w.currency)}</td><td>${esc(w.bank_name)}</td><td>${esc(w.account_name)}</td><td>${esc(w.account_no)}</td><td><span class="tag ${w.status}">${WD_NAME[w.status]}</span></td><td>${esc(w.note || '')}</td><td>${fd(w.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">无</div>'}
      <h3>余额变动（最近50条，不含挖矿收益）</h3>
      ${d.logs.length ? `<div class="tw"><table><thead><tr><th>时间</th><th>变动</th><th>原因</th></tr></thead><tbody>${d.logs.map((l) => `<tr><td>${fd(l.created_at)}</td><td>${l.delta > 0 ? '+' : ''}${f2(l.delta)}</td><td>${esc(reasonName(l.reason))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">无</div>'}`);
    const refresh = () => { userDetail(id, reload); reload && reload(); };
    document.querySelectorAll('#modalBody tr[data-uid]').forEach((tr) => tr.onclick = () => userDetail(Number(tr.dataset.uid), reload));
    document.getElementById('dBan').onclick = async () => {
      const ban = u.status === 'active';
      if (!confirm(ban ? '确定封禁？将停止算力、驳回待审核提现并强制下线。' : '确定解封？')) return;
      try { await api(`/admin/api/users/${id}/ban`, { banned: ban }); toast('已完成'); refresh(); } catch (e) { toast(e.message); }
    };
    document.getElementById('dPw').onclick = async () => {
      const pw = prompt('输入新密码（6–32 位）'); if (!pw) return;
      try { await api(`/admin/api/users/${id}/password`, { password: pw }); toast('密码已重置，用户需重新登录'); } catch (e) { toast(e.message); }
    };
    document.getElementById('dAdj').onclick = async () => {
      const v = prompt('输入调整数量（正数增加，负数减少），例如 10 或 -5'); if (!v) return;
      const note = prompt('备注（可选）') || '';
      try { await api(`/admin/api/users/${id}/adjust`, { delta: Number(v), note }); toast('已调整'); refresh(); } catch (e) { toast(e.message); }
    };
    const dIp = document.getElementById('dIp');
    if (dIp) dIp.onclick = () => { closeModal(); A.userQ = { q: '', filter: 'all', page: 1, ip: u.reg_ip }; if (location.hash === '#users') pUsers(); else location.hash = 'users'; };
  }

  // ---------------- 同IP分析 ----------------
  async function pIp() {
    shell('<h2>同IP分析</h2><div class="empty">加载中…</div>');
    try {
      const groups = await api('/admin/api/ipgroups');
      const main = document.getElementById('main');
      main.innerHTML = `<h2>同IP分析 <span style="font-size:14px;color:#6b7280">共 ${groups.length} 个IP下有多个账户</span></h2>` + (groups.length ? groups.map((g) => `
        <div class="group"><div class="gh"><span class="red">IP：${esc(g.ip)} · ${g.c} 个账户${g.banned ? ` · 已封禁 ${g.banned}` : ''}</span>
          <span><button class="btn sm no" data-ipban="${esc(g.ip)}" data-b="1">全部封禁</button> <button class="btn sm" data-ipban="${esc(g.ip)}" data-b="0">全部解封</button></span></div>
          <div class="tw"><table><thead>${USER_HEAD()}</thead><tbody>${g.users.map((u) => userRow(u)).join('')}</tbody></table></div></div>`).join('') : '<div class="panel empty">暂无同IP用户</div>');
      main.querySelectorAll('[data-ipban]').forEach((b) => b.onclick = async () => {
        const ban = b.dataset.b === '1';
        if (!confirm(`确定${ban ? '封禁' : '解封'} IP ${b.dataset.ipban} 下的全部账户？`)) return;
        try { const r = await api('/admin/api/ipban', { ip: b.dataset.ipban, banned: ban }); toast(`已处理 ${r.count} 个账户`); pIp(); } catch (e) { toast(e.message); }
      });
      bindUserTable(main, pIp);
    } catch (e) { toast(e.message); }
  }

  // ---------------- 证件审核 ----------------
  const blobCache = new Map();
  async function loadImg(img) {
    const key = img.dataset.src;
    try {
      if (!blobCache.has(key)) {
        const res = await fetch(key, { headers: { Authorization: 'Bearer ' + A.token } });
        if (!res.ok) throw 0;
        blobCache.set(key, URL.createObjectURL(await res.blob()));
      }
      img.src = blobCache.get(key);
      img.onclick = () => modal(`<img class="full" src="${blobCache.get(key)}">`);
    } catch { img.alt = '图片加载失败'; }
  }
  async function pKyc() {
    shell(`<h2>证件审核</h2><div class="tabs">${['pending', 'approved', 'rejected'].map((s) => `<button data-t="${s}" class="${A.kycTab === s ? 'on' : ''}">${KYC_NAME[s]}</button>`).join('')}</div><div class="panel" id="kl"><div class="empty">加载中…</div></div>`);
    document.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => { A.kycTab = b.dataset.t; pKyc(); });
    try {
      const list = await api('/admin/api/kyc?status=' + A.kycTab);
      const el = document.getElementById('kl'); if (!el) return;
      el.innerHTML = list.length ? list.map((k) => {
        // 时间戳参数用于让重新上传后的图片不使用旧缓存
        const v = k.kyc_at || 0;
        return `<div class="kyc-item"><div class="kv">
          <b>用户</b><span class="${k.ip_count > 1 ? 'red' : ''}">${esc(k.username)} (ID ${k.id})</span>
          <b>姓名</b><span>${esc(k.kyc_name)}</span><b>证件号</b><span>${esc(k.kyc_number)}</span>
          <b>注册IP</b><span class="${k.ip_count > 1 ? 'red' : ''}">${esc(k.reg_ip)}${k.ip_count > 1 ? `（同IP ${k.ip_count} 个账户）` : ''}</span>
          <b>提交时间</b><span>${fd(k.kyc_at)}</span>
          ${k.dup_count ? `<b>警告</b><span class="red">该证件号还出现在其他 ${k.dup_count} 个账户中</span>` : ''}
          ${k.kyc_note ? `<b>驳回原因</b><span>${esc(k.kyc_note)}</span>` : ''}
          ${k.status === 'banned' ? `<b>账户</b><span class="red">已封禁</span>` : ''}
          ${A.kycTab === 'pending' ? `<span></span><span style="margin-top:8px"><button class="btn ok sm" data-k="${k.id}" data-a="approve">通过</button> <button class="btn no sm" data-k="${k.id}" data-a="reject">驳回</button> <button class="btn sm" data-u="${k.id}">用户详情</button></span>` : `<span></span><span style="margin-top:8px"><button class="btn sm" data-u="${k.id}">用户详情</button></span>`}
        </div><div class="kyc-imgs"><img data-src="/admin/api/kyc-image/${k.id}/front?v=${v}" alt="正面"><img data-src="/admin/api/kyc-image/${k.id}/back?v=${v}" alt="反面"></div></div>`;
      }).join('') : '<div class="empty">没有数据</div>';
      el.querySelectorAll('img[data-src]').forEach(loadImg);
      el.querySelectorAll('[data-u]').forEach((b) => b.onclick = () => userDetail(Number(b.dataset.u), pKyc));
      el.querySelectorAll('[data-k]').forEach((b) => b.onclick = async () => {
        let note = '';
        if (b.dataset.a === 'reject') { note = prompt('驳回原因（会显示给用户，例如：照片模糊）'); if (note === null) return; }
        else if (!confirm('确认通过该证件？')) return;
        try { await api('/admin/api/kyc/' + b.dataset.k, { action: b.dataset.a, note }); toast('已处理'); poll(); pKyc(); } catch (e) { toast(e.message); }
      });
    } catch (e) { toast(e.message); }
  }

  // ---------------- 提现审核 ----------------
  async function pWd() {
    const tabs = [['pending', '待审核'], ['approved', '已通过'], ['rejected', '已拒绝'], ['all', '全部']];
    shell(`<h2>提现审核</h2><div class="tabs">${tabs.map(([k, n]) => `<button data-t="${k}" class="${A.wdTab === k ? 'on' : ''}">${n}</button>`).join('')}</div>
      <div class="panel"><div class="muted" style="color:#6b7280;margin-bottom:8px">请先在线下完成打款，再点击“通过”。点击“拒绝”会把算力退回用户余额。</div>
      <div class="tw"><table><thead><tr><th>ID</th><th>用户</th><th>注册IP</th><th>第几次</th><th>有效邀请</th><th>证件姓名</th><th>算力</th><th>比例</th><th>应付金额</th><th>银行</th><th>户名</th><th>账号</th><th>申请时间</th><th>状态</th><th>操作/备注</th></tr></thead>
      <tbody id="wb"><tr><td colspan="15" class="empty">加载中…</td></tr></tbody></table></div></div>`);
    document.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => { A.wdTab = b.dataset.t; pWd(); });
    try {
      const list = await api('/admin/api/withdrawals' + (A.wdTab === 'all' ? '' : '?status=' + A.wdTab));
      const tb = document.getElementById('wb'); if (!tb) return;
      tb.innerHTML = list.length ? list.map((w) => {
        const red = w.ip_count > 1 ? 'red' : '';
        const nameWarn = w.kyc_name && w.account_name.trim().toLowerCase() !== w.kyc_name.trim().toLowerCase();
        return `<tr>
        <td>${w.id}</td><td class="${red}"><a href="javascript:" data-u="${w.user_id}" class="${red}">${esc(w.username)}</a>${w.user_status === 'banned' ? ' <span class="tag banned">封禁</span>' : ''}</td>
        <td class="${red}">${esc(w.reg_ip)}${w.ip_count > 1 ? ` (${w.ip_count})` : ''}</td><td>${w.seq}</td><td>${w.invites}</td><td>${esc(w.kyc_name || '-')}</td>
        <td>${f2(w.amount)}</td><td style="color:#6b7280">${w.rate ? '1 = ' + esc(w.symbol) + w.rate : '-'}</td><td><b>${esc(w.symbol)}${f2(w.money)} ${esc(w.currency)}</b></td><td>${esc(w.bank_name)}</td>
        <td class="${nameWarn ? 'red' : ''}" title="${nameWarn ? '户名与证件姓名不一致' : ''}">${esc(w.account_name)}</td><td>${esc(w.account_no)}</td>
        <td>${fd(w.created_at)}</td><td><span class="tag ${w.status}">${WD_NAME[w.status]}</span></td>
        <td>${w.status === 'pending' ? `<button class="btn ok sm" data-w="${w.id}" data-a="approve">通过</button> <button class="btn no sm" data-w="${w.id}" data-a="reject">拒绝</button>` : esc(w.note || '') + (w.handled_at ? ` <span style="color:#9ca3af">${fd(w.handled_at)}</span>` : '')}</td></tr>`;
      }).join('') : '<tr><td colspan="15" class="empty">没有数据</td></tr>';
      tb.querySelectorAll('[data-u]').forEach((a) => a.onclick = () => userDetail(Number(a.dataset.u), pWd));
      tb.querySelectorAll('[data-w]').forEach((b) => b.onclick = async () => {
        const approve = b.dataset.a === 'approve';
        let note = '';
        if (approve) { if (!confirm('确认已打款并通过该提现？')) return; note = prompt('备注（可选，例如转账单号）') || ''; }
        else { note = prompt('拒绝原因（会显示给用户）'); if (note === null) return; }
        try { await api('/admin/api/withdrawals/' + b.dataset.w, { action: b.dataset.a, note }); toast('已处理'); poll(); pWd(); } catch (e) { toast(e.message); }
      });
    } catch (e) { toast(e.message); }
  }

  // ---------------- 系统设置 ----------------
  async function pSet() {
    shell('<h2>系统设置</h2><div class="empty">加载中…</div>');
    let s; try { s = await api('/admin/api/settings'); } catch (e) { return toast(e.message); }
    document.getElementById('main').innerHTML = `<h2>系统设置</h2>
      <form class="panel" id="sf"><div class="form-grid">
        <label>APP 名称</label><input name="site_name" value="${esc(s.site_name)}" maxlength="40">
        <label>用户端默认语言</label><select name="default_lang">${Object.entries(LANG_NAME).map(([k, n]) => `<option value="${k}" ${s.default_lang === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <div class="help">用户没有自己选择语言时使用此语言；用户在右上角切换后以用户选择为准。</div>
        <label>客服 Telegram</label><input name="telegram" value="${esc(s.telegram)}" placeholder="@username 或 https://t.me/username">
        <div class="help">用户在“我的 → 客服”点击后自动跳转到 Telegram。留空则显示“暂不可用”。</div>
        <label>最低提现算力</label><input name="min_withdraw" value="${esc(s.min_withdraw)}" inputmode="decimal">
        <label>每次运行时长（小时）</label><input name="session_hours" value="${esc(s.session_hours)}" inputmode="numeric">
        <div class="help">用户点“开始”后连续运行的小时数，到时需再次点击开始。填 0 表示点一次后永久运行。只影响之后新开始的运行。</div>
        <label>同IP最多注册账户数</label><input name="max_per_ip" value="${esc(s.max_per_ip)}" inputmode="numeric">
        <label>APK 外部下载链接</label><input name="apk_url" value="${esc(s.apk_url)}" placeholder="留空 = 使用下方上传的安装包">
        <div class="help">一般留空即可。</div>
        <label>必须用 APP 才能运行算力</label><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="reqApp" ${s.require_app === '1' ? 'checked' : ''}> 开启后，网页版点“开始”会提示下载 APP，只有 APP 内才能运行算力</label>
        <div class="help">开启前请先在下方上传 APK，否则网页用户无法下载。注意：苹果手机装不了 APK，开启后苹果用户将无法运行算力。</div>
        <span></span><button class="btn pri" style="width:120px">保存设置</button>
      </div></form>
      <div class="panel"><h3 style="margin-top:0">提现货币与兑换比例</h3>
        <div style="color:#6b7280;font-size:13px;margin-bottom:10px">每个国家可以单独设置一种货币。修改比例后点“保存”立即生效，用户下一次打开提现页面就是新比例；已经提交的提现按提交时的比例计算，不受影响。启用多种货币时，用户提现时可自己选择。</div>
        <div class="tw"><table><thead><tr><th>货币代码</th><th>货币符号</th><th>1 点算力 = 多少该货币</th><th>示例：100 点</th><th>排序</th><th>启用</th><th>操作</th></tr></thead><tbody id="curBody"></tbody></table></div>
        <div style="margin-top:10px"><button class="btn" id="addCur" type="button">+ 添加货币</button></div>
        <div style="color:#6b7280;font-size:12px;margin-top:8px">常用：墨西哥 MXN $ · 巴西 BRL R$ · 阿根廷 ARS $ · 哥伦比亚 COP $ · 秘鲁 PEN S/ · 智利 CLP $ · 俄罗斯 RUB ₽ · 葡萄牙/西班牙 EUR € · 美元 USD $</div>
      </div>
      <div class="panel"><h3 style="margin-top:0">APP 安装包（APK）</h3>
        <div id="apkInfo" style="margin-bottom:10px;color:#6b7280">加载中…</div>
        <div class="toolbar">
          <label class="btn pri" style="display:inline-flex;align-items:center">上传 / 替换 APK<input type="file" id="apkFile" accept=".apk,application/vnd.android.package-archive" hidden></label>
          <button class="btn no" id="apkDel" type="button">删除安装包</button>
          <span id="apkProg" style="color:#6b7280"></span>
        </div>
        <div style="color:#6b7280;font-size:12px">上传后，用户在手机浏览器的登录页和“我的”页面会看到“下载 APP”按钮（在 APP 内和苹果手机上不显示）。出新版本时直接上传替换即可，下载地址不变。<br>
        如果安装包放在别处（如网盘），也可以在上方“系统设置”的“APK 外部下载链接”里填写链接，填写后优先使用外部链接。</div>
      </div>
      <form class="panel" id="popf"><h3 style="margin-top:0">登录/注册弹窗公告</h3>
        <div style="color:#6b7280;font-size:13px;margin-bottom:12px">用户登录或注册进入后会自动弹出一次。内容可随时修改，保存后对之后进入的用户生效。</div>
        <div class="form-grid">
          <label>启用弹窗</label><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="popEnabled" ${s.popup_enabled === '1' ? 'checked' : ''}> 打开后，用户进入时弹出</label>
          <label>弹窗标题</label><input name="popup_title" value="${esc(s.popup_title)}" maxlength="120" placeholder="例如：欢迎 / 公告（可留空）">
          <label style="align-self:start">弹窗内容</label><textarea name="popup_content" rows="5" maxlength="8000" placeholder="在此输入弹窗文案，可换行">${esc(s.popup_content)}</textarea>
          <span></span><button class="btn pri" style="width:120px">保存弹窗</button>
        </div>
      </form>
      <form class="panel" id="aboutf"><h3 style="margin-top:0">公司背书与项目说明</h3>
        <div style="color:#6b7280;font-size:13px;margin-bottom:12px">填写后，用户在“我的 → 关于我们”可以看到，可介绍公司背景、合作背书、项目说明等。留空则用户端不显示该入口。</div>
        <div class="form-grid">
          <label>标题</label><input name="about_title" value="${esc(s.about_title)}" maxlength="120" placeholder="例如：关于我们（可留空）">
          <label style="align-self:start">内容</label><textarea name="about_content" rows="8" maxlength="8000" placeholder="公司背书、项目说明，可换行">${esc(s.about_content)}</textarea>
          <span></span><button class="btn pri" style="width:120px">保存介绍</button>
        </div>
      </form>
      <form class="panel" id="pf"><h3 style="margin-top:0">修改后台密码</h3><div class="form-grid">
        <label>原密码</label><input type="password" name="old" autocomplete="current-password" required>
        <label>新密码（至少8位）</label><input type="password" name="new" autocomplete="new-password" required minlength="8">
        <label>确认新密码</label><input type="password" name="new2" autocomplete="new-password" required>
        <span></span><button class="btn pri" style="width:120px">修改密码</button></div></form>`;
    loadApk();
    document.getElementById('apkFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadApk(f); };
    document.getElementById('apkDel').onclick = async () => {
      if (!confirm('确定删除服务器上的安装包？删除后用户将看不到下载按钮（如未填写外部链接）。')) return;
      try { showApk(await api('/admin/api/apk/delete', {})); toast('已删除'); } catch (e) { toast(e.message); }
    };
    renderCurrencies(await api('/admin/api/currencies').catch((e) => { toast(e.message); return []; }));
    document.getElementById('addCur').onclick = () => {
      const tb = document.getElementById('curBody');
      if (tb.querySelector('tr[data-new]')) return;
      tb.insertAdjacentHTML('beforeend', curRow({ id: 0, code: '', symbol: '', rate: '', enabled: 1, sort: 0 }));
      bindCurRows();
    };
    document.getElementById('sf').onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      body.require_app = document.getElementById('reqApp').checked ? '1' : '0';
      try { await api('/admin/api/settings', body); toast('设置已保存'); } catch (err) { toast(err.message); }
    };
    document.getElementById('popf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      f.popup_enabled = document.getElementById('popEnabled').checked ? '1' : '0';
      try { await api('/admin/api/settings', f); toast('弹窗已保存'); } catch (err) { toast(err.message); }
    };
    document.getElementById('aboutf').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/admin/api/settings', Object.fromEntries(new FormData(e.target))); toast('介绍已保存'); } catch (err) { toast(err.message); }
    };
    document.getElementById('pf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      if (f.new !== f.new2) return toast('两次输入的新密码不一致');
      try { await api('/admin/api/password', { old: f.old, new: f.new }); toast('密码已修改'); e.target.reset(); } catch (err) { toast(err.message); }
    };
  }

  function showApk(a) {
    const el = document.getElementById('apkInfo'); if (!el) return;
    el.innerHTML = a.exists
      ? `当前安装包：<b>${(a.size / 1048576).toFixed(2)} MB</b>，上传于 ${fd(a.mtime)}　下载地址：<a href="/download/app.apk" target="_blank">${esc(location.origin)}/download/app.apk</a>`
      : '<span class="red">还没有上传安装包</span>';
    if (a.url && !a.url.startsWith('/download/')) el.innerHTML += `<br>正在使用外部链接：${esc(a.url)}`;
  }
  async function loadApk() { try { showApk(await api('/admin/api/apk')); } catch (e) { toast(e.message); } }
  function uploadApk(file) {
    if (!/\.apk$/i.test(file.name)) return toast('请选择 .apk 文件');
    if (file.size > 200 * 1048576) return toast(ERR.TOO_LARGE);
    const prog = document.getElementById('apkProg');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/admin/api/apk');
    xhr.setRequestHeader('Authorization', 'Bearer ' + A.token);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && prog) prog.textContent = `上传中 ${Math.round((e.loaded / e.total) * 100)}%`; };
    xhr.onload = () => {
      if (prog) prog.textContent = '';
      let d = {}; try { d = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) return logout();
      if (xhr.status !== 200) return toast(ERR[d.error] || (xhr.status === 413 ? '文件太大，请检查 Nginx 的 client_max_body_size' : '上传失败'));
      showApk(d); toast('安装包已上传');
    };
    xhr.onerror = () => { if (prog) prog.textContent = ''; toast('上传失败，请检查网络'); };
    xhr.send(file);
  }
  function curRow(c) {
    return `<tr data-cid="${c.id}" ${c.id ? '' : 'data-new="1"'}>
      <td><input data-f="code" value="${esc(c.code)}" placeholder="MXN" style="width:80px;text-transform:uppercase"></td>
      <td><input data-f="symbol" value="${esc(c.symbol)}" placeholder="$" style="width:60px"></td>
      <td><input data-f="rate" value="${esc(c.rate)}" placeholder="0.2" inputmode="decimal" style="width:120px"></td>
      <td data-ex style="color:#6b7280"></td>
      <td><input data-f="sort" value="${esc(c.sort)}" style="width:50px" inputmode="numeric"></td>
      <td><input type="checkbox" data-f="enabled" ${c.enabled ? 'checked' : ''}></td>
      <td><button class="btn sm pri" data-save>保存</button> ${c.id ? '<button class="btn sm no" data-del>删除</button>' : '<button class="btn sm" data-cancel>取消</button>'}</td></tr>`;
  }
  function renderCurrencies(list) {
    const tb = document.getElementById('curBody'); if (!tb) return;
    tb.innerHTML = list.map(curRow).join('');
    bindCurRows();
  }
  function bindCurRows() {
    document.querySelectorAll('#curBody tr').forEach((tr) => {
      const v = (f) => tr.querySelector(`[data-f=${f}]`);
      const ex = () => { const r = Number(v('rate').value); tr.querySelector('[data-ex]').textContent = r > 0 ? `${v('symbol').value}${f2(100 * r)} ${v('code').value.toUpperCase()}` : '-'; };
      ['rate', 'symbol', 'code'].forEach((f) => (v(f).oninput = ex)); ex();
      tr.querySelector('[data-save]').onclick = async () => {
        const body = { id: Number(tr.dataset.cid), code: v('code').value, symbol: v('symbol').value, rate: v('rate').value, sort: v('sort').value, enabled: v('enabled').checked };
        try { renderCurrencies(await api('/admin/api/currencies', body)); toast('货币已保存，立即生效'); } catch (e) { toast(e.message); }
      };
      const del = tr.querySelector('[data-del]');
      if (del) del.onclick = async () => {
        if (!confirm(`确定删除货币 ${v('code').value}？历史提现记录不受影响。`)) return;
        try { renderCurrencies(await api(`/admin/api/currencies/${tr.dataset.cid}/delete`, {})); toast('已删除'); } catch (e) { toast(e.message); }
      };
      const cancel = tr.querySelector('[data-cancel]');
      if (cancel) cancel.onclick = () => tr.remove();
    });
  }

  if (A.token) start(); else renderLogin();
})();
