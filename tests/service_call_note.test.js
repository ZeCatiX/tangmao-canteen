// 服务呼叫补充说明 note 回归(2026-11-26 新增): "其他服务"可附一句短说明(如"要个小凳子")。
// 覆盖: POST 落库/顾客状态接口回读/管理端列表回读 / 同桌60秒幂等 / 缺省与非字符串存 null / 超 60 字截断 / XSS 原样存储(渲染时转义)。
// 直连 DB 校验落库值(不经接口二手推断); 每个场景前清掉同桌 open 呼叫以绕过 60 秒幂等窗口。
// 需要被测服务在线。测试数据自清理(标记 handled, 不留 open 呼叫污染管理端横幅)。
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
require('dotenv').config();

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
const TABLE = '97'; // 本文件专用桌号(其他测试不用)
const pool = new Pool({
  host: process.env.PG_HOST || 'localhost',
  port: +(process.env.PG_PORT || 5432),
  database: process.env.PG_DATABASE || 'tangmao',
  user: process.env.PG_USER || 'postgres',
  password: process.env.PG_PASSWORD,
});
let adminToken = '';

async function api(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, body: json };
}

// 清掉本桌 open 呼叫(绕过 60 秒同桌幂等), 返回清理条数
async function clearOpen() {
  const r = await pool.query(
    "UPDATE service_calls SET status = 'handled', handled_at = NOW() WHERE table_number = $1 AND status = 'open'",
    [TABLE]
  );
  return r.rowCount;
}
// 本文件专用桌号的记录整体清掉——别把测试造数留在管理端「今日已处理」里
async function purgeRows() {
  await pool.query('DELETE FROM service_calls WHERE table_number = $1', [TABLE]);
}
async function latestRow() {
  const r = await pool.query(
    'SELECT id, call_type, status, note FROM service_calls WHERE table_number = $1 ORDER BY id DESC LIMIT 1',
    [TABLE]
  );
  return r.rows[0] || null;
}

before(async () => {
  const login = await api('POST', '/api/admin/login', {
    username: process.env.ADMIN_USER || 'admin',
    password: process.env.ADMIN_PASS,
  });
  adminToken = login.body.token || '';
  assert.ok(adminToken, '管理员登录应成功(检查 .env ADMIN_PASS)');
  await purgeRows();
});

after(async () => {
  await purgeRows();
  await pool.end();
});

describe('服务呼叫 note', () => {
  it('POST other+note: 落库 trim 后的值, 顾客状态接口与管理端列表均可回读', async () => {
    const post = await api('POST', '/api/service-call', {
      tableNumber: TABLE,
      callType: 'other',
      note: '  要个小凳子  ',
    });
    assert.equal(post.body.success, true, '呼叫应成功: ' + JSON.stringify(post.body).slice(0, 120));
    assert.ok(post.body.id, '应返回呼叫 id');

    const row = await latestRow();
    assert.equal(row.note, '要个小凳子', 'DB 应存 trim 后的说明');
    assert.equal(row.call_type, 'other');

    // 顾客端状态回显(公开接口)
    const st = await api('GET', '/api/service-call/status?table=' + TABLE);
    assert.equal(st.body.success, true);
    assert.equal(st.body.status, 'open');
    assert.equal(st.body.note, '要个小凳子', '状态接口应带回 note');

    // 管理端列表(金色说明的数据源)
    const adm = await api('GET', '/api/admin/service-calls?status=open', null, adminToken);
    const mine = (adm.body.calls || []).find((c) => c.id === post.body.id);
    assert.ok(mine, '管理端 open 列表应包含该呼叫');
    assert.equal(mine.note, '要个小凳子', '管理端列表应带回 note');
  });

  it('同桌 60 秒内重复呼叫幂等, 不产生第二条记录', async () => {
    const again = await api('POST', '/api/service-call', { tableNumber: TABLE, callType: 'other', note: '不同的说明' });
    assert.equal(again.body.success, true);
    assert.equal(again.body.duplicate, true, '60 秒内应幂等返回 duplicate');
    const cnt = await pool.query(
      "SELECT COUNT(*)::int AS n FROM service_calls WHERE table_number = $1 AND created_at > NOW() - INTERVAL '60 seconds'",
      [TABLE]
    );
    assert.equal(cnt.rows[0].n, 1, '幂等路径不应插入新记录');
  });

  it('note 缺省 / 非字符串 → 存 null', async () => {
    await clearOpen();
    await api('POST', '/api/service-call', { tableNumber: TABLE, callType: 'water' });
    assert.equal((await latestRow()).note, null, '缺省 note 应存 null');

    await clearOpen();
    await api('POST', '/api/service-call', { tableNumber: TABLE, callType: 'other', note: 12345 });
    assert.equal((await latestRow()).note, null, '非字符串 note 应忽略存 null');
  });

  it('超 60 字截断, XSS 字符原样存储(渲染层转义)', async () => {
    await clearOpen();
    await api('POST', '/api/service-call', { tableNumber: TABLE, callType: 'other', note: '椅'.repeat(80) });
    assert.equal((await latestRow()).note.length, 60, 'note 应截断到 60 字');

    await clearOpen();
    await api('POST', '/api/service-call', {
      tableNumber: TABLE,
      callType: 'other',
      note: '<img src=x onerror=alert(1)>',
    });
    assert.equal((await latestRow()).note, '<img src=x onerror=alert(1)>', '应原样存储, 不做服务端剥离(渲染用 esc)');
  });
});
