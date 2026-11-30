// 限流键回归(2026-11-30): 店内顾客共用出口 IP, 专用限流器按 IP 计数 = 整店共用一份额度。
// 修正后键为 IP+桌号/订单号: 每桌(每单)独立额度, 同一 IP 下不同桌互不影响。
// 用独立 X-Forwarded-For 隔离测试流量, 不挤占本机 IP 的全局限流额度(1000/15分钟)。需要被测服务在线。
'use strict';
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
require('dotenv').config();

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
// 每次运行用不同的文档保留地址(198.51.100.0/24): 避免上一轮/手动 curl 残留的额度干扰
const TEST_IP = '198.51.100.' + (1 + Math.floor(Math.random() * 253));
const HDR = { 'Content-Type': 'application/json', 'X-Forwarded-For': TEST_IP };

async function call(path, body) {
  const r = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: HDR,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, body: json };
}

const pool = new Pool({
  host: process.env.PG_HOST || 'localhost',
  port: +(process.env.PG_PORT || 5432),
  database: process.env.PG_DATABASE || 'tangmao',
  user: process.env.PG_USER || 'postgres',
  password: process.env.PG_PASSWORD,
});
after(async () => {
  // 清掉测试呼叫记录(专用桌号 28/29), 不留在管理端"今日已处理"
  try {
    await pool.query("DELETE FROM service_calls WHERE table_number IN ('28','29')");
  } catch (e) {}
  await pool.end().catch(() => {});
});

describe('专用限流器按 IP+资源 计数(店内共享出口 IP 场景)', () => {
  it('服务呼叫: 桌 28 用尽 10 次后 429, 同 IP 的桌 29 不受影响', async () => {
    let ok = 0;
    let limited = 0;
    for (let i = 0; i < 10; i++) {
      const r = await call('/api/service-call', { tableNumber: '28', callType: 'water' });
      if (r.status === 200) ok++;
      else if (r.status === 429) limited++;
    }
    assert.equal(ok, 10, '桌 28 前 10 次应全部通过: ' + ok + '/' + limited);
    const over = await call('/api/service-call', { tableNumber: '28', callType: 'water' });
    assert.equal(over.status, 429, '桌 28 第 11 次应被限流(每桌 10 次/分钟)');
    const other = await call('/api/service-call', { tableNumber: '29', callType: 'water' });
    assert.equal(other.status, 200, '同一 IP 的桌 29 不应被桌 28 的额度影响');
  });

  it('订单状态查询: 订单 A 用尽 30 次后 429, 同 IP 的订单 B 不受影响', async () => {
    let nonLimited = 0;
    for (let i = 0; i < 30; i++) {
      const r = await call('/api/order/99900101/status-check?tableNumber=01');
      if (r.status !== 429) nonLimited++; // 订单不存在 → 404, 但请求照常计数
    }
    assert.equal(nonLimited, 30, '订单 A 前 30 次不应被限流');
    const over = await call('/api/order/99900101/status-check?tableNumber=01');
    assert.equal(over.status, 429, '订单 A 第 31 次应被限流');
    const other = await call('/api/order/99900102/status-check?tableNumber=01');
    assert.notEqual(other.status, 429, '同一 IP 的订单 B 不应被订单 A 的额度影响, 实际 ' + other.status);
  });

  it('席面生成: 桌 X 用尽额度后 429, 同 IP 的桌 Y 不受影响(按桌号独立计数)', async () => {
    const max = parseInt(process.env.TABLE_RATE_LIMIT_MAX || '100', 10);
    // 用非法 partySize 触发 400: 在调用 ML worker 之前就被参数校验拦下, 便宜, 但照常计入限流
    const bad = { partySize: 0, tableNumber: '26' };
    let nonLimited = 0;
    for (let i = 0; i < max; i++) {
      const r = await call('/api/recommend/table', bad);
      if (r.status !== 429) nonLimited++;
    }
    assert.equal(nonLimited, max, '桌 X 前 ' + max + ' 次不应被限流, 实际 ' + nonLimited);
    const over = await call('/api/recommend/table', bad);
    assert.equal(over.status, 429, '桌 X 第 ' + (max + 1) + ' 次应被限流');
    const other = await call('/api/recommend/table', { partySize: 0, tableNumber: '27' });
    assert.equal(other.status, 400, '同一 IP 的桌 Y 不应被桌 X 的额度影响(应仍是参数校验的 400), 实际 ' + other.status);
  });
});
