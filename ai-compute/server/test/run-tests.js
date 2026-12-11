'use strict';
// 全流程接口测试：node --disable-warning=ExperimentalWarning test/run-tests.js
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-test-'));
const HOUR = 3600000;
let pass = 0, failN = 0;

function ok(cond, msg) { if (cond) { pass++; console.log('  ✓', msg); } else { failN++; console.log('  ✗', msg); } }
const near = (a, b, eps = 0.02) => Math.abs(a - b) < eps;

async function call(p, { body, token, ip = '10.0.0.1', method, ua } = {}) {
  const r = await fetch(BASE + p, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ua ? { 'User-Agent': ua } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const err = (r) => r.data && r.data.error;

let ipSeq = 100;
const newIp = () => `10.1.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;
async function reg(username, code, ip) {
  const r = await call('/api/register', { body: { username, password: 'secret123', invite_code: code || '' }, ip: ip || newIp() });
  return r;
}
const fakeJpg = () => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]).toString('base64');

(async () => {
  const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, TRUST_PROXY: '1', ADMIN_PASSWORD: 'admin-test-pass' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  srv.stderr.on('data', (d) => (serverErr += d));
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/config'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const db = new DatabaseSync(path.join(DATA, 'app.db'));
  const uid = (name) => db.prepare('SELECT id FROM users WHERE username=?').get(name).id;
  // 把某用户的运行时间整体往前挪，模拟经过了 h 小时
  const timeTravel = (name, h) => db.prepare('UPDATE users SET mining_start=mining_start-?, last_settle=last_settle-?, mining_end=CASE WHEN mining_end IS NULL THEN NULL ELSE mining_end-? END WHERE username=?').run(h * HOUR, h * HOUR, h * HOUR, name);

  try {
    console.log('\n[1] 注册与登录');
    let r = await reg('alice', '', '1.1.1.1');
    ok(r.status === 200 && r.data.token, '无邀请码可以注册');
    const alice = r.data.token;
    ok(err(await reg('al', '', newIp())) === 'USERNAME_INVALID', '用户名太短被拒绝');
    ok(err(await call('/api/register', { body: { username: 'shortpw', password: '123' }, ip: newIp() })) === 'PASSWORD_INVALID', '密码太短被拒绝');
    ok(err(await reg('ALICE', '', newIp())) === 'USERNAME_TAKEN', '用户名不区分大小写，不能重复');
    ok(err(await reg('nobody1', 'ZZZZZZZZ', newIp())) === 'INVITE_INVALID', '错误邀请码被拒绝');
    r = await call('/api/login', { body: { username: 'alice', password: 'wrongpass' } });
    ok(err(r) === 'LOGIN_FAILED', '错误密码无法登录');
    r = await call('/api/login', { body: { username: 'alice', password: 'secret123' } });
    ok(r.status === 200 && r.data.token, '正确密码可以登录');
    let me = (await call('/api/me', { token: alice })).data;
    ok(/^[A-Z2-9]{8}$/.test(me.user.invite_code), '注册时随机生成 8 位邀请码: ' + me.user.invite_code);
    ok(/^[1-9][0-9]{7}$/.test(me.user.display_id), '注册时生成随机 8 位数字 ID: ' + me.user.display_id);
    const aliceDid = me.user.display_id;
    ok(me.rate === 1 && me.balance === 0 && !me.mining.active, '新用户：每小时 1 算力、余额 0、未运行');

    console.log('\n[2] 同 IP 最多 3 个账户');
    ok((await reg('alice2', '', '1.1.1.1')).status === 200, '同 IP 第 2 个账户可注册');
    ok((await reg('alice3', '', '1.1.1.1')).status === 200, '同 IP 第 3 个账户可注册');
    ok(err(await reg('alice4', '', '1.1.1.1')) === 'IP_LIMIT', '同 IP 第 4 个账户被拒绝');

    console.log('\n[3] 算力运行与离线计时');
    r = await call('/api/mining/start', { body: {}, token: alice });
    ok(r.status === 200 && r.data.mining.active, '点击开始后进入运行状态');
    ok(r.data.mining.end - r.data.mining.start === 24 * HOUR, '默认每次运行 24 小时');
    ok(err(await call('/api/mining/start', { body: {}, token: alice })) === 'MINING_ACTIVE', '运行中不能重复开始');
    timeTravel('alice', 3);
    me = (await call('/api/me', { token: alice })).data;
    ok(near(me.balance, 3), '离线 3 小时后余额 = 3（实际 ' + me.balance + '）');

    console.log('\n[4] 邀请奖励：每邀请 1 人 +1/小时，最多 10 人');
    const code = me.user.invite_code;
    for (let i = 1; i <= 10; i++) await reg('friend' + i, code.toLowerCase(), newIp()); // 小写邀请码也能用
    me = (await call('/api/me', { token: alice })).data;
    ok(me.invites === 10 && me.rate === 11, '邀请 10 人后每小时 11 算力');
    ok(near(me.balance, 3), '邀请发生前的收益按旧速率结算，未被放大（' + me.balance + '）');
    ok(err(await reg('friend11', code, newIp())) === 'INVITE_FULL', '第 11 个用邀请码注册被拒绝');
    timeTravel('alice', 2);
    me = (await call('/api/me', { token: alice })).data;
    ok(near(me.balance, 3 + 22), '之后 2 小时按 11/小时累计：25（实际 ' + me.balance + '）');
    const inv = (await call('/api/invites', { token: alice })).data;
    ok(inv.length === 10 && inv[0].username.includes('***'), '邀请列表 10 人，用户名已打码');

    console.log('\n[5] 运行时长到期自动停止');
    db.prepare('UPDATE users SET mining_end=? WHERE username=?').run(Date.now() - HOUR, 'alice');
    const balBefore = (await call('/api/me', { token: alice })).data.balance;
    timeTravel('alice', 5);
    me = (await call('/api/me', { token: alice })).data;
    ok(!me.mining.active, '到期后状态变为未运行');
    ok(me.balance <= balBefore + 1e-6, '到期后不再增加算力');
    r = await call('/api/mining/start', { body: {}, token: alice });
    ok(r.status === 200 && r.data.mining.active, '到期后可以再次点击开始');

    console.log('\n[6] 证件认证');
    ok(err(await call('/api/withdraw', { body: { amount: 1, bank_name: 'B', account_name: 'A', account_no: '1' }, token: alice })) === 'KYC_REQUIRED', '未认证不能提现');
    ok(err(await call('/api/kyc', { body: { real_name: 'Alice A', id_number: 'X1234567', front: 'data:image/jpeg;base64,AAAA', back: fakeJpg() }, token: alice })) === 'IMAGE_INVALID', '无效图片被拒绝');
    r = await call('/api/kyc', { body: { real_name: 'Alice A', id_number: 'x 1234567', front: fakeJpg(), back: fakeJpg() }, token: alice });
    ok(r.status === 200 && r.data.kyc.status === 'pending', '上传证件后状态为待审核');
    ok(err(await call('/api/kyc', { body: { real_name: 'Alice A', id_number: 'X1234567', front: fakeJpg(), back: fakeJpg() }, token: alice })) === 'KYC_PENDING', '审核中不能重复提交');
    const bob = (await reg('bobby', '', newIp())).data.token;
    ok(err(await call('/api/kyc', { body: { real_name: 'Bob', id_number: 'X1234567', front: fakeJpg(), back: fakeJpg() }, token: bob })) === 'KYC_ID_USED', '同一证件号不能用于第二个账户');
    ok(err(await call('/api/withdraw', { body: { amount: 1, bank_name: 'B', account_name: 'A', account_no: '1' }, token: alice })) === 'KYC_REQUIRED', '审核中仍不能提现');

    console.log('\n[7] 后台登录与鉴权');
    ok((await call('/admin/api/stats')).status === 401, '未登录无法访问后台接口');
    ok(err(await call('/admin/api/login', { body: { password: 'nope' } })) === 'LOGIN_FAILED', '后台错误密码被拒绝');
    const adm = (await call('/admin/api/login', { body: { password: 'admin-test-pass' } })).data.token;
    ok(!!adm, '后台登录成功');
    let p = (await call('/admin/api/poll', { token: adm })).data;
    ok(p.pending_kyc === 1, '后台提醒：1 个证件待审核');
    const img = await fetch(`${BASE}/admin/api/kyc-image/${uid('alice')}/front`, { headers: { Authorization: 'Bearer ' + adm } });
    ok(img.status === 200 && img.headers.get('content-type') === 'image/jpeg', '后台可以查看证件图片');
    ok((await fetch(`${BASE}/admin/api/kyc-image/${uid('alice')}/front`)).status === 401, '未登录无法查看证件图片');
    r = await call('/admin/api/kyc/' + uid('alice'), { body: { action: 'reject', note: 'blurry' }, token: adm });
    me = (await call('/api/me', { token: alice })).data;
    ok(me.kyc.status === 'rejected' && me.kyc.note === 'blurry', '驳回后用户看到驳回原因');
    r = await call('/api/kyc', { body: { real_name: 'Alice A', id_number: 'X1234567', front: fakeJpg(), back: fakeJpg() }, token: alice });
    ok(r.status === 200, '被驳回后可以重新提交');
    await call('/admin/api/kyc/' + uid('alice'), { body: { action: 'approve' }, token: adm });
    me = (await call('/api/me', { token: alice })).data;
    ok(me.kyc.status === 'approved', '后台通过后状态为已认证');

    console.log('\n[8] 同 IP 后台标记');
    let users = (await call('/admin/api/users?filter=sameip', { token: adm })).data;
    ok(users.total === 3 && users.rows.every((u) => u.same_ip && u.reg_ip === '1.1.1.1'), '“仅看同IP用户”筛选出 3 个 1.1.1.1 账户');
    const groups = (await call('/admin/api/ipgroups', { token: adm })).data;
    ok(groups.length === 1 && groups[0].c === 3, '同IP分析：1 组 3 人');
    const all = (await call('/admin/api/users', { token: adm })).data;
    ok(all.rows.find((u) => u.username === 'bobby').same_ip === false, '不同IP用户不标红');
    ok(all.rows.every((u) => /^[1-9][0-9]{7}$/.test(u.display_id)), '后台用户列表都带 8 位展示 ID');
    const byDid = (await call('/admin/api/users?q=' + aliceDid, { token: adm })).data;
    ok(byDid.rows.length === 1 && byDid.rows[0].username === 'alice', '后台可按 8 位 ID 搜索到用户');

    console.log('\n[9] 提现阶梯规则（新用户 carol，无邀请）');
    const carol = (await reg('carol', '', newIp())).data.token;
    await call('/api/kyc', { body: { real_name: 'Carol C', id_number: 'C-777', front: fakeJpg(), back: fakeJpg() }, token: carol });
    await call('/admin/api/kyc/' + uid('carol'), { body: { action: 'approve' }, token: adm });
    await call(`/admin/api/users/${uid('carol')}/adjust`, { body: { delta: 1000, note: 'test' }, token: adm });
    const bank = { bank_name: 'Banco X', account_name: 'Carol C', account_no: '0011223344', currency_id: 1 };
    ok(err(await call('/api/withdraw', { body: { amount: 30, ...bank }, token: carol })) === 'WITHDRAW_CAP', '第 1 次提现超过 1 天算力（24）被拒绝');
    ok(err(await call('/api/withdraw', { body: { amount: 0.5, ...bank }, token: carol })) === 'WITHDRAW_MIN', '低于最低提现额被拒绝');
    ok(err(await call('/api/withdraw', { body: { amount: 10, bank_name: '', account_name: 'x', account_no: '1' }, token: carol })) === 'BANK_INVALID', '银行信息不全被拒绝');
    r = await call('/api/withdraw', { body: { amount: 24, ...bank }, token: carol });
    ok(r.status === 200 && r.data.withdraw.pending && near(r.data.balance, 976), '第 1 次提现 24 成功，余额扣除为 976');
    ok(err(await call('/api/withdraw', { body: { amount: 1, ...bank }, token: carol })) === 'WITHDRAW_PENDING', '有待审核提现时不能再提');
    p = (await call('/admin/api/poll', { token: adm })).data;
    ok(p.pending_withdrawals === 1 && p.latest_withdraw_id > 0, '后台收到提现提醒');
    let wds = (await call('/admin/api/withdrawals?status=pending', { token: adm })).data;
    ok(wds.length === 1 && near(wds[0].money, 0.24) && wds[0].symbol === '$' && wds[0].currency === 'USD', '后台看到应付金额 $0.24 USD（默认 1 点 = 0.01）');
    await call('/admin/api/withdrawals/' + wds[0].id, { body: { action: 'approve', note: 'TX001' }, token: adm });
    ok(err(await call('/admin/api/withdrawals/' + wds[0].id, { body: { action: 'reject' }, token: adm })) === 'NOT_PENDING', '已处理的提现不能重复处理');
    r = await call('/api/withdraw', { body: { amount: 100, ...bank }, token: carol });
    ok(err(r) === 'WITHDRAW_INVITES' && r.data.params.need === 2, '第 2 次提现需要邀请 2 人');
    const cc = (await call('/api/me', { token: carol })).data.user.invite_code;
    await reg('c_f1', cc, newIp()); await reg('c_f2', cc, newIp());
    r = await call('/api/withdraw', { body: { amount: 100, ...bank }, token: carol });
    ok(r.status === 200, '邀请 2 人后第 2 次提现成功（且不再受 1 天上限限制）');
    wds = (await call('/admin/api/withdrawals?status=pending', { token: adm })).data;
    await call('/admin/api/withdrawals/' + wds[0].id, { body: { action: 'reject', note: 'wrong account' }, token: adm });
    me = (await call('/api/me', { token: carol })).data;
    ok(near(me.balance, 976, 0.5), '拒绝后算力退回余额（976）');
    ok(me.withdraw.seq === 2, '被拒绝的提现不计入次数，仍是第 2 次');
    const recs = (await call('/api/withdrawals', { token: carol })).data;
    ok(recs[0].status === 'rejected' && recs[0].note === 'wrong account' && recs[0].account_no === '****3344', '用户看到拒绝原因，账号已打码');
    await call('/api/withdraw', { body: { amount: 100, ...bank }, token: carol });
    wds = (await call('/admin/api/withdrawals?status=pending', { token: adm })).data;
    await call('/admin/api/withdrawals/' + wds[0].id, { body: { action: 'approve' }, token: adm });
    r = await call('/api/withdraw', { body: { amount: 10, ...bank }, token: carol });
    ok(err(r) === 'WITHDRAW_INVITES' && r.data.params.need === 5, '第 3 次提现需要共邀请 5 人（再邀请 3 人）');
    for (let i = 3; i <= 5; i++) await reg('c_f' + i, cc, newIp());
    ok((await call('/api/withdraw', { body: { amount: 10, ...bank }, token: carol })).status === 200, '邀请满 5 人后第 3 次提现成功');
    wds = (await call('/admin/api/withdrawals?status=pending', { token: adm })).data;
    await call('/admin/api/withdrawals/' + wds[0].id, { body: { action: 'approve' }, token: adm });
    r = await call('/api/withdraw', { body: { amount: 10, ...bank }, token: carol });
    ok(err(r) === 'WITHDRAW_INVITES' && r.data.params.need === 10, '第 4 次提现需要共邀请 10 人（再邀请 5 人）');
    for (let i = 6; i <= 10; i++) await reg('c_f' + i, cc, newIp());
    me = (await call('/api/me', { token: carol })).data;
    ok(me.withdraw.unlimited, '邀请满 10 人后提现无限制');
    ok((await call('/api/withdraw', { body: { amount: 500, ...bank }, token: carol })).status === 200, '第 4 次提现 500 成功');
    ok(err(await call('/api/withdraw', { body: { amount: 99999, ...bank }, token: carol })) === 'WITHDRAW_PENDING', '仍然一次只能有一笔待审核');

    console.log('\n[10] 首次提现上限 = 24 × 当前每小时算力');
    const dave = (await reg('dave', '', newIp())).data.token;
    const dc = (await call('/api/me', { token: dave })).data.user.invite_code;
    await reg('d_f1', dc, newIp());
    await call('/api/kyc', { body: { real_name: 'Dave', id_number: 'D-1001', front: fakeJpg(), back: fakeJpg() }, token: dave });
    await call('/admin/api/kyc/' + uid('dave'), { body: { action: 'approve' }, token: adm });
    await call(`/admin/api/users/${uid('dave')}/adjust`, { body: { delta: 500 }, token: adm });
    me = (await call('/api/me', { token: dave })).data;
    ok(me.withdraw.cap === 48, '邀请 1 人（2/小时）时首次上限为 48');

    console.log('\n[11] 封禁 = 取消所有资格');
    await call('/api/mining/start', { body: {}, token: dave });
    r = await call('/api/withdraw', { body: { amount: 40, bank_name: 'B', account_name: 'Dave', account_no: '123456', currency_id: 1 }, token: dave });
    ok(r.status === 200, 'dave 提现申请成功 ' + JSON.stringify(r.data && r.data.error));
    await call(`/admin/api/users/${uid('d_f1')}/ban`, { body: { banned: true }, token: adm });
    me = (await call('/api/me', { token: dave })).data;
    ok(me.invites === 0 && me.rate === 1, '被邀请人被封禁后，邀请人算力相应减少');
    r = await call(`/admin/api/users/${uid('dave')}/ban`, { body: { banned: true }, token: adm });
    ok(err(await call('/api/me', { token: dave })) === 'BANNED', '被封禁用户立即被强制下线');
    ok(err(await call('/api/login', { body: { username: 'dave', password: 'secret123' } })) === 'BANNED', '被封禁用户无法登录');
    const dw = db.prepare('SELECT status FROM withdrawals WHERE user_id=?').get(uid('dave'));
    ok(dw.status === 'rejected', '被封禁用户的待审核提现自动驳回');
    r = await call('/admin/api/ipban', { body: { ip: '1.1.1.1', banned: true }, token: adm });
    ok(r.data.count === 3, '一键封禁同 IP 下全部 3 个账户');
    ok(err(await call('/api/me', { token: alice })) === 'BANNED', '同IP被封禁后 alice 也被下线');
    await call('/admin/api/ipban', { body: { ip: '1.1.1.1', banned: false }, token: adm });
    ok((await call('/api/login', { body: { username: 'alice', password: 'secret123' } })).status === 200, '解封后可以重新登录');

    console.log('\n[12] 后台设置');
    await call('/admin/api/settings', { body: { default_lang: 'pt', telegram: '@my_support', session_hours: '0' }, token: adm });
    const cfg = (await call('/api/config')).data;
    ok(cfg.default_lang === 'pt' && cfg.telegram === 'https://t.me/my_support', '默认语言 / 客服 Telegram 链接生效');
    ok(err(await call('/admin/api/settings', { body: { default_lang: 'xx' }, token: adm })) === 'BAD_LANG', '无效语言被拒绝');
    const erin = (await reg('erin', '', newIp())).data.token;
    r = await call('/api/mining/start', { body: {}, token: erin });
    ok(r.data.mining.end === null, '运行时长设为 0 时，点一次后永久运行');
    ok((await call('/api/lang', { body: { lang: 'ru' }, token: erin })).status === 200, '用户可以切换语言');
    ok(err(await call('/admin/api/password', { body: { old: 'bad', new: 'newpass123' }, token: adm })) === 'OLD_PASSWORD_WRONG', '修改后台密码需要原密码');

    console.log('\n[12b] 多货币与实时汇率');
    let cl = (await call('/admin/api/currencies', { body: { code: 'brl', symbol: 'R$', rate: 0.05 }, token: adm })).data;
    const brl = cl.find((c) => c.code === 'BRL');
    ok(brl && brl.symbol === 'R$', '后台添加货币 BRL，符号 R$（代码自动转大写）');
    ok(err(await call('/admin/api/currencies', { body: { code: 'BRL', symbol: 'R$', rate: 1 }, token: adm })) === 'CODE_EXISTS', '货币代码不能重复');
    ok(err(await call('/admin/api/currencies', { body: { code: 'MXN', symbol: '$', rate: 0 }, token: adm })) === 'BAD_RATE', '比例必须大于 0');
    let pc = (await call('/api/config')).data.currencies;
    ok(pc.length === 2 && pc.some((c) => c.code === 'BRL' && c.rate === 0.05), '用户端立即看到 2 种货币');
    // 用 frank 提现（满 10 邀请人前的第 1 次，额度 24）
    const frank = (await reg('frank', '', newIp())).data.token;
    await call('/api/kyc', { body: { real_name: 'Frank', id_number: 'F-9999', front: fakeJpg(), back: fakeJpg() }, token: frank });
    await call('/admin/api/kyc/' + uid('frank'), { body: { action: 'approve' }, token: adm });
    await call(`/admin/api/users/${uid('frank')}/adjust`, { body: { delta: 100 }, token: adm });
    const fb = { bank_name: 'Itau', account_name: 'Frank', account_no: '99887766' };
    ok(err(await call('/api/withdraw', { body: { amount: 20, ...fb }, token: frank })) === 'CURRENCY_INVALID', '不选货币不能提现');
    r = await call('/api/withdraw', { body: { amount: 20, ...fb, currency_id: brl.id }, token: frank });
    ok(r.status === 200, '选择 BRL 提现成功');
    await call('/admin/api/currencies', { body: { id: brl.id, code: 'BRL', symbol: 'R$', rate: 0.1 }, token: adm });
    pc = (await call('/api/config')).data.currencies;
    ok(pc.find((c) => c.code === 'BRL').rate === 0.1, '后台改比例后用户端立即是新比例 0.1');
    const fw = (await call('/admin/api/withdrawals?status=pending', { token: adm })).data.find((w) => w.username === 'frank');
    ok(near(fw.money, 1) && fw.symbol === 'R$' && fw.rate === 0.05, '已提交的提现仍按提交时比例 0.05 计算：R$1.00');
    const ur = (await call('/api/withdrawals', { token: frank })).data[0];
    ok(ur.symbol === 'R$' && ur.currency === 'BRL', '用户提现记录显示货币符号');
    await call('/admin/api/withdrawals/' + fw.id, { body: { action: 'reject' }, token: adm });
    await call('/admin/api/currencies', { body: { id: brl.id, code: 'BRL', symbol: 'R$', rate: 0.1, enabled: false }, token: adm });
    ok(err(await call('/api/withdraw', { body: { amount: 20, ...fb, currency_id: brl.id }, token: frank })) === 'CURRENCY_INVALID', '停用的货币不能再用于提现');
    ok((await call('/api/config')).data.currencies.length === 1, '停用后用户端只剩 1 种货币');
    ok(err(await call('/admin/api/currencies', { body: { id: 1, code: 'USD', symbol: '$', rate: 0.01, enabled: false }, token: adm })) === 'LAST_CURRENCY', '不能停用最后一种启用的货币');
    ok(err(await call('/admin/api/currencies/1/delete', { body: {}, token: adm })) === 'LAST_CURRENCY', '不能删除最后一种启用的货币');
    cl = (await call(`/admin/api/currencies/${brl.id}/delete`, { body: {}, token: adm })).data;
    ok(cl.length === 1, '可以删除其他货币');
    ok((await call('/api/withdrawals', { token: frank })).data[0].symbol === 'R$', '删除货币后历史记录仍显示 R$');
    const st = (await call('/admin/api/stats', { token: adm })).data;
    ok(Array.isArray(st.approved_money) && st.approved_money.some((x) => x.currency === 'USD'), '概览按货币分别统计已通过提现');

    console.log('\n[12c] APK 安装包上传与下载');
    ok((await call('/api/config')).data.apk_url === '', '未上传时没有下载链接');
    const up = (buf) => fetch(BASE + '/admin/api/apk', { method: 'POST', headers: { Authorization: 'Bearer ' + adm, 'Content-Type': 'application/octet-stream' }, body: buf });
    ok((await fetch(BASE + '/admin/api/apk', { method: 'POST', body: Buffer.alloc(2000) })).status === 401, '未登录不能上传安装包');
    let ur2 = await up(Buffer.alloc(5000, 1));
    ok(ur2.status === 400 && (await ur2.json()).error === 'APK_INVALID', '非 APK 文件被拒绝');
    const apk = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(3000, 2), Buffer.from('AndroidManifest.xml'), Buffer.alloc(3000, 3)]);
    ur2 = await up(apk);
    const ai = await ur2.json();
    ok(ur2.status === 200 && ai.exists && ai.size === apk.length, '上传 APK 成功');
    const cu = (await call('/api/config')).data.apk_url;
    ok(cu.startsWith('/download/app.apk?v='), '用户端拿到下载链接: ' + cu);
    const dl = await fetch(BASE + cu);
    const dlb = Buffer.from(await dl.arrayBuffer());
    ok(dl.status === 200 && dl.headers.get('content-type') === 'application/vnd.android.package-archive' && dlb.equals(apk), '下载的文件与上传的一致，类型正确');
    ok(/attachment; filename="vast\.ai\.apk"/.test(dl.headers.get('content-disposition')), '下载文件名按站点名为 vast.ai.apk（保留点号）');

    console.log('\n[12d] 弹窗与公司介绍（后台可编辑）');
    let cfg2 = (await call('/api/config')).data;
    ok(cfg2.popup && cfg2.popup.enabled === false && cfg2.about, '默认弹窗关闭、about 字段存在');
    ok(err(await call('/admin/api/settings', { body: { popup_enabled: '2' }, token: adm })) === 'BAD_NUMBER', '弹窗开关只能是 0/1');
    await call('/admin/api/settings', { body: { popup_enabled: '1', popup_title: '欢迎', popup_content: '这是一条公告\n第二行', about_title: '关于 vast.ai', about_content: '公司背书与项目说明' }, token: adm });
    cfg2 = (await call('/api/config')).data;
    ok(cfg2.popup.enabled === true && cfg2.popup.title === '欢迎' && cfg2.popup.content.includes('第二行'), '弹窗内容保存并在 config 返回');
    ok(cfg2.about.title === '关于 vast.ai' && cfg2.about.content === '公司背书与项目说明', '公司介绍保存并返回');
    await call('/admin/api/settings', { body: { popup_enabled: '1', popup_content: '   ' }, token: adm });
    ok((await call('/api/config')).data.popup.enabled === false, '内容为空时弹窗视为关闭');
    ok(err(await call('/admin/api/settings', { body: { about_content: 'x'.repeat(8001) }, token: adm })) === 'TOO_LONG', '内容超长被拒绝');
    const st2 = (await call('/admin/api/settings', { token: adm })).data;
    ok(st2.popup_content !== undefined && st2.about_content !== undefined, '后台设置接口返回弹窗与介绍字段');

    await call('/admin/api/settings', { body: { apk_url: 'https://example.com/my.apk' }, token: adm });
    ok((await call('/api/config')).data.apk_url === 'https://example.com/my.apk', '填写外部链接后优先使用外部链接');
    ok(err(await call('/admin/api/settings', { body: { apk_url: 'ftp://x' }, token: adm })) === 'BAD_URL', '无效外部链接被拒绝');
    await call('/admin/api/settings', { body: { apk_url: '' }, token: adm });
    await call('/admin/api/apk/delete', { body: {}, token: adm });
    ok((await call('/api/config')).data.apk_url === '' && (await fetch(BASE + '/download/app.apk')).status === 404, '删除后下载按钮消失、链接 404');

    console.log('\n[12e] 必须用 APP 才能运行算力');
    const appUser = (await reg('appuser', '', newIp())).data.token;
    // 默认关闭：网页也能运行
    ok((await call('/api/mining/start', { body: {}, token: appUser })).status === 200, '默认关闭时网页可运行算力');
    await call('/admin/api/settings', { body: { require_app: '1' }, token: adm });
    ok((await call('/api/config')).data.require_app === true, '后台开启“必须用 APP”，config 返回 true');
    const appUser2 = (await reg('appuser2', '', newIp())).data.token;
    ok(err(await call('/api/mining/start', { body: {}, token: appUser2 })) === 'APP_REQUIRED', '开启后：网页（无 APP 标识）运行算力被拒绝');
    ok((await call('/api/mining/start', { body: {}, token: appUser2, ua: 'Mozilla/5.0 (Android) AIComputeApp/1.0.0' })).status === 200, '开启后：APP 内（UA 带 AIComputeApp）可以运行算力');
    ok(err(await call('/admin/api/settings', { body: { require_app: '2' }, token: adm })) === 'BAD_NUMBER', '该开关只能是 0/1');
    await call('/admin/api/settings', { body: { require_app: '0' }, token: adm });
    ok((await call('/api/mining/start', { body: {}, token: appUser })).status === 400, '关闭后网页恢复（此用户已在运行，返回 MINING_ACTIVE）');

    console.log('\n[13] 页面与安全');
    ok((await fetch(BASE + '/')).status === 200, '用户端首页可以打开');
    ok((await fetch(BASE + '/admin/')).status === 200, '后台页面可以打开');
    ok((await fetch(BASE + '/admin/api/users', { headers: { Authorization: 'Bearer ' + alice } })).status === 401, '用户 token 不能访问后台');
    const tr = await fetch(BASE + '/..%2f..%2fserver.js');
    ok(tr.status !== 200 || !(await tr.text()).includes('require('), '路径穿越无法读取服务器文件');
    ok((await fetch(BASE + '/data/app.db')).status === 404, '数据库文件不能被下载');
  } catch (e) {
    failN++; console.error('测试异常', e);
  } finally {
    srv.kill();
    if (serverErr.trim()) console.log('\n服务器错误输出:\n' + serverErr);
    console.log(`\n结果：通过 ${pass}，失败 ${failN}`);
    fs.rmSync(DATA, { recursive: true, force: true });
    process.exit(failN ? 1 : 0);
  }
})();
