// 服务端安全/库存回归(2026-12-01): 锁住一轮代码审阅(sensenova 通读全量服务端 + 逐条实测)修掉的 5 个问题。
//   ① 游客订单换桌越权: user_id='guest' 让任何匿名请求都成"本人", 不知道原桌号也能挪别人的单
//   ② 桌号 '1.5' 被 parseInt 放行入库
//   ③ 状态接口对"订单所有者"开放: 登录顾客可把自己的单改成已完成白拿积分、或让看板撤单
//   ④ 加菜接口无防重: 连点两次同一批菜进两份
//   ⑤ 取消订单不回补估清库存: sold_today 只加不减, 点了最后几份再取消就一直售罄到日切
// 需要被测服务在线; 直连 DB 造/还原估清备量。测试订单走自助取消清理。
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
require('dotenv').config();

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
const pool = new Pool({
  host: process.env.PG_HOST || 'localhost',
  port: +(process.env.PG_PORT || 5432),
  database: process.env.PG_DATABASE || 'tangmao',
  user: process.env.PG_USER || 'postgres',
  password: process.env.PG_PASSWORD,
});
const call = (method, path, body, headers) =>
  fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    let j = null;
    try {
      j = await r.json();
    } catch (e) {}
    return { status: r.status, body: j };
  });

let adminHdr = null;
let stockDish = null;
let stockBase = 0;
let mainDish = 0; // 动态选取可售菜, 不写死 id(某道菜被售罄/下架时测试不该跟着挂)
let addDish = 0;

const dishRow = async (id) => (await pool.query('SELECT sold_today, daily_stock, is_sold_out FROM dishes WHERE id=$1', [id])).rows[0];

describe('服务端安全/库存回归', () => {
  before(async () => {
    // 取三道可售且未设备量的菜: 前两道给普通用例, 第三道专供库存用例
    const r = await pool.query(
      "SELECT id FROM dishes WHERE is_active = true AND is_sold_out = false AND daily_stock IS NULL AND category NOT IN ('飲品与酒水','主食') ORDER BY id LIMIT 3"
    );
    mainDish = r.rows[0] ? r.rows[0].id : 0;
    addDish = r.rows[1] ? r.rows[1].id : mainDish;
    stockDish = r.rows[2] ? { id: r.rows[2].id } : null;
  });

  after(async () => {
    // 还原要彻底: 备量、售罄标记、已售数一起还原——即使中途断言失败(比如在旧代码上跑), 也不把菜卡在售罄
    if (stockDish) {
      await pool
        .query('UPDATE dishes SET daily_stock = NULL, is_sold_out = FALSE, sold_today = $2 WHERE id = $1', [stockDish.id, stockBase])
        .catch(() => {});
    }
    await pool.end().catch(() => {});
  });

  it('③ 状态接口管理员专属: 顾客不能改自己的订单状态、拿不到积分', async () => {
    const u = 'sec_' + Date.now();
    await call('POST', '/api/user/register', { username: u, password: 'Sec123!9' });
    const tk = (await call('POST', '/api/user/login', { username: u, password: 'Sec123!9' })).body.token;
    const H = { Authorization: 'Bearer ' + tk };
    const o = await call('POST', '/api/order', { tableNumber: '24', items: [{ id: mainDish, qty: 1 }] }, H);
    const oid = o.body.orderId;
    assert.ok(oid, '应创建订单: ' + JSON.stringify(o.body).slice(0, 100));
    const done = await call('PUT', '/api/orders/' + oid + '/status', { status: 'completed' }, H);
    assert.equal(done.status, 403, '顾客改自己的订单状态应 403, 实际 ' + done.status);
    const prep = await call('PUT', '/api/orders/' + oid + '/status', { status: 'preparing' }, H);
    assert.equal(prep.status, 403);
    const pts = await call('GET', '/api/user/points', null, H);
    assert.equal(Number((pts.body && (pts.body.points != null ? pts.body.points : pts.body.total)) || 0), 0, '不应获得积分');
    const anon = await call('PUT', '/api/orders/' + oid + '/status', { status: 'completed' });
    assert.equal(anon.status, 401, '无 token 应 401');
    if (!adminHdr) {
      const lg = await call('POST', '/api/admin/login', { username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS });
      adminHdr = { Authorization: 'Bearer ' + lg.body.token };
    }
    const byAdmin = await call('PUT', '/api/orders/' + oid + '/status', { status: 'cancelled' }, adminHdr);
    assert.equal(byAdmin.status, 200, '管理员仍可改状态');
  });

  it('① 换桌: 游客必须提供原桌号; ② 桌号严格整数', async () => {
    const o = await call('POST', '/api/order', { tableNumber: '25', items: [{ id: mainDish, qty: 1 }] });
    const oid = o.body.orderId;
    assert.ok(oid);
    const wrong = await call('PATCH', '/api/order/' + oid + '/table', { tableNumber: '26', fromTable: '99' });
    assert.equal(wrong.status, 400, '不知道原桌号不应能挪单, 实际 ' + wrong.status);
    const none = await call('PATCH', '/api/order/' + oid + '/table', { tableNumber: '26' });
    assert.equal(none.status, 400, '不带原桌号不应能挪单');
    const ok = await call('PATCH', '/api/order/' + oid + '/table', { tableNumber: '26', fromTable: '25' });
    assert.equal(ok.status, 200, '提供正确原桌号可以挪单(游客换桌的正常路径)');
    const bad = await call('PATCH', '/api/order/' + oid + '/table', { tableNumber: '1.5', fromTable: '26' });
    assert.equal(bad.status, 400, '目标桌号 1.5 应被拒');
    for (const t of ['1.5', '01a', '0', '31', '2.0', '-1', '１']) {
      const r = await call('POST', '/api/order', { tableNumber: t, items: [{ id: mainDish, qty: 1 }] });
      assert.equal(r.status, 400, '桌号 ' + JSON.stringify(t) + ' 应 400, 实际 ' + r.status);
    }
    const fine = await call('POST', '/api/order', { tableNumber: '27', items: [{ id: mainDish, qty: 1 }] });
    assert.equal(fine.body.success, true, "'27' 应可下单");
    await call('POST', '/api/order/' + oid + '/self-cancel', { tableNumber: '26' });
    await call('POST', '/api/order/' + fine.body.orderId + '/self-cancel', { tableNumber: '27' });
  });

  it('④ 加菜防重: 同一批菜 10 秒内重复提交只生效一次', async () => {
    const o = await call('POST', '/api/order', { tableNumber: '28', items: [{ id: mainDish, qty: 1 }] });
    const oid = o.body.orderId;
    const items = [{ id: addDish, qty: 1 }];
    const a1 = await call('POST', '/api/order/' + oid + '/add', { items, tableNumber: '28' });
    const a2 = await call('POST', '/api/order/' + oid + '/add', { items, tableNumber: '28' });
    assert.equal(a1.body.success, true, '首次加菜成功');
    assert.equal(a2.body.success, true, '重复提交按成功返回');
    assert.equal(a2.body.duplicate, true, '重复提交应标记 duplicate');
    const row = (await pool.query('SELECT items FROM orders WHERE id=$1', [oid])).rows[0];
    const its = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
    assert.equal(its.filter((x) => x.id === addDish).reduce((s, x) => s + (x.qty || 1), 0), 1, '该菜在订单里应只有 1 份');
    await call('POST', '/api/order/' + oid + '/self-cancel', { tableNumber: '28' });
  });

  it('⑤ 取消订单回补估清库存(自助取消与管理员取消), 重复取消不重复回补', async () => {
    if (!adminHdr) {
      const lg = await call('POST', '/api/admin/login', { username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS });
      adminHdr = { Authorization: 'Bearer ' + lg.body.token };
    }
    assert.ok(stockDish, 'before() 应已选好专供库存用例的菜');
    const id = stockDish.id;
    // 造"仅剩 1 份": 备量 = 当前已售 + 1; stock_date 设为今天, 避免下单时的日切把 sold_today 清零
    const cur = await dishRow(id);
    stockBase = parseInt(cur.sold_today) || 0;
    await pool.query('UPDATE dishes SET daily_stock = $1, stock_date = CURRENT_DATE WHERE id = $2', [stockBase + 1, id]);

    const o1 = await call('POST', '/api/order', { tableNumber: '29', items: [{ id, qty: 1 }] });
    assert.equal(o1.body.success, true, '买最后一份应成功: ' + JSON.stringify(o1.body).slice(0, 100));
    let d = await dishRow(id);
    assert.equal(parseInt(d.sold_today), stockBase + 1);
    assert.equal(d.is_sold_out, true, '卖完应自动售罄');
    const o2 = await call('POST', '/api/order', { tableNumber: '30', items: [{ id, qty: 1 }] });
    assert.equal(o2.body.success, false, '售罄后不应还能下单');

    // 自助取消 → 回补
    const c1 = await call('POST', '/api/order/' + o1.body.orderId + '/self-cancel', { tableNumber: '29' });
    assert.equal(c1.body.success, true);
    d = await dishRow(id);
    assert.equal(parseInt(d.sold_today), stockBase, '取消后 sold_today 应回到原值');
    assert.equal(d.is_sold_out, false, '回补后应解除售罄');
    const menu = await call('GET', '/api/dishes');
    const mem = (menu.body.dishes || []).find((x) => x.id === id);
    assert.equal(mem.is_sold_out, false, '/api/dishes 内存快照也应解除售罄');

    // 管理员取消 → 回补; 再取消一次不重复回补
    const o3 = await call('POST', '/api/order', { tableNumber: '29', items: [{ id, qty: 1 }] });
    assert.equal(o3.body.success, true, '回补后应能再买');
    await call('PUT', '/api/orders/' + o3.body.orderId + '/status', { status: 'cancelled' }, adminHdr);
    d = await dishRow(id);
    assert.equal(parseInt(d.sold_today), stockBase, '管理员取消也应回补');
    await call('PUT', '/api/orders/' + o3.body.orderId + '/status', { status: 'cancelled' }, adminHdr);
    d = await dishRow(id);
    assert.equal(parseInt(d.sold_today), stockBase, '重复取消不应把库存减成负数/多回补');
  });
});
