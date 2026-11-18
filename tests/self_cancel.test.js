// 顾客限时自助取消回归(2026-11-18 全流程测试补缺): 该功能 2026-11-12 上线时无任何自动化覆盖。
// 覆盖: 窗口内本人取消成功 / 归属校验(非本人且桌号不符 404) / 超 60 秒拒(400)。
// 需要被测服务在跑(默认 http://localhost:3000, TEST_BASE_URL 覆盖); 测试单全部当场取消, 无残留。
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();
const { Pool } = require('pg');

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
const pool = new Pool({
  host: process.env.PG_HOST || 'localhost',
  port: +(process.env.PG_PORT || 5432),
  user: process.env.PG_USER || 'postgres',
  password: process.env.PG_PASSWORD,
  database: process.env.PG_DATABASE || 'tangmao',
});

const USER = 'selfcancel_p' + String(Date.now()).slice(-6);
const PASS = 'Probe!2345';
const RICE_ID = 2069; // 五常大米饭 3 元, 常年在售
let token = null;
const createdOrderIds = [];

async function placeOrder(table) {
  const r = await fetch(BASE + '/api/order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ items: [{ id: RICE_ID, qty: 1 }], tableNumber: table }),
  });
  const d = await r.json();
  assert.equal(d.success, true, '下单应成功: ' + JSON.stringify(d).slice(0, 120));
  createdOrderIds.push(d.orderId);
  return d.orderId;
}

async function selfCancel(orderId, opts = {}) {
  const r = await fetch(BASE + '/api/order/' + orderId + '/self-cancel', {
    method: 'POST',
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      opts.noAuth ? {} : { Authorization: 'Bearer ' + (opts.token || token) }
    ),
    body: JSON.stringify({ tableNumber: opts.tableNumber === undefined ? '21' : opts.tableNumber }),
  });
  return { status: r.status, body: await r.json() };
}

before(async () => {
  const reg = await fetch(BASE + '/api/user/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  }).then((r) => r.json());
  if (reg.token) {
    token = reg.token;
  } else {
    // 重名兜底: 登录拿 token
    const login = await fetch(BASE + '/api/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    }).then((r) => r.json());
    token = login.token;
  }
  assert.ok(token, '应拿到测试用户 token');
});

after(async () => {
  // 兜底清场: 测试单全部置 cancelled(正常路径已当场取消, 这里只兜漏网)
  try {
    if (createdOrderIds.length) {
      const ph = createdOrderIds.map((_, i) => '$' + (i + 1)).join(',');
      await pool.query(`UPDATE orders SET status='cancelled' WHERE id IN (${ph}) AND status IN ('pending','confirmed')`, createdOrderIds);
    }
    await pool.end();
  } catch (e) { /* 尽力而为 */ }
});

test('窗口内本人自助取消成功(正向路径)', async () => {
  const oid = await placeOrder(21);
  const res = await selfCancel(oid, { tableNumber: '21' });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true, '窗口内本人取消应成功: ' + JSON.stringify(res.body));
  const db = await pool.query('SELECT status FROM orders WHERE id=$1', [oid]);
  assert.equal(db.rows[0].status, 'cancelled', 'DB 状态应为 cancelled');
});

test('归属校验: 游客无凭证且桌号不符 → 404', async () => {
  const oid = await placeOrder(22);
  const res = await selfCancel(oid, { noAuth: true, tableNumber: '30' });
  assert.equal(res.status, 404, '非本人且桌号不符应 404');
  const db = await pool.query('SELECT status FROM orders WHERE id=$1', [oid]);
  assert.equal(db.rows[0].status, 'pending', '订单不应被取消');
  // 同桌凭证(无登录, tableNumber 匹配)合法——真实同桌顾客场景
  const res2 = await selfCancel(oid, { noAuth: true, tableNumber: '22' });
  assert.equal(res2.body.success, true, '同桌凭证应可取消');
});

test('超 60 秒窗口 → 400 拒绝(负向)', async () => {
  const oid = await placeOrder(23);
  // 把 created_at 拨回 3 分钟, 免真实等待
  await pool.query("UPDATE orders SET created_at = created_at - interval '3 minutes' WHERE id=$1", [oid]);
  const res = await selfCancel(oid, { tableNumber: '23' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /60 秒|时限/, '应提示超时: ' + res.body.error);
  const db = await pool.query('SELECT status FROM orders WHERE id=$1', [oid]);
  assert.equal(db.rows[0].status, 'pending', '超时后订单不应被取消');
});
