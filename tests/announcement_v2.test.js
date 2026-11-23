// 店内公告 v2 回归(2026-11-23 丰富化): 多条公告(类型/有效期/启用)。
// 覆盖: PUT items 全量替换回读 / 类型与有效期校验 / 顾客端公开接口只返回 启用且未过期 条目 /
//       超 10 条上限 400 / v1 单条兼容包装。
// 测试前后保存并还原原公告数据, 不污染真实内容。需要被测服务在线。
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
let token = null;
let originalItems = null;

async function adminLogin() {
  const d = await fetch(BASE + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASS || 'tm_admin_f1e2d3c4b5a6978' }),
  }).then((r) => r.json());
  assert.ok(d.token, '管理员登录应成功');
  return d.token;
}

const api = (method, path, body) =>
  fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());

before(async () => {
  token = await adminLogin();
  const d = await api('GET', '/api/admin/announcement');
  originalItems = Array.isArray(d.items) ? d.items : [];
});

after(async () => {
  // 还原原公告数据(测试期间被 items 全量替换)
  if (token && originalItems) {
    await api('PUT', '/api/admin/announcement', { items: originalItems });
  }
});

test('GET 返回 items 数组且条目结构完整(v1 旧文件自动迁移)', async () => {
  const d = await api('GET', '/api/admin/announcement');
  assert.equal(d.success, true);
  assert.ok(Array.isArray(d.items), '应返回 items 数组');
  for (const it of d.items) {
    assert.ok(typeof it.id === 'string' && it.id, '每条应有 id');
    assert.ok(typeof it.text === 'string', '每条应有 text');
    assert.ok(['new', 'promo', 'notice'].includes(it.type), 'type 应为三态之一');
    assert.ok(typeof it.active === 'boolean', 'active 应为布尔');
  }
});

test('PUT items 全量替换 + 公开接口只返回 启用且未过期 条目', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const r = await api('PUT', '/api/admin/announcement', {
    items: [
      { text: '新品测试公告', type: 'new', active: true },
      { text: '过期优惠测试', type: 'promo', active: true, until: '2020-01-01' },
      { text: '停用提示测试', type: 'notice', active: false },
    ],
  });
  assert.equal(r.success, true, '保存应成功: ' + JSON.stringify(r).slice(0, 120));
  assert.equal(r.items.length, 3);
  assert.ok(r.items.every((x) => x.id && x.updatedAt), '每条应有 id 与 updatedAt');
  // 公开接口: 启用+未过期 → 只有新品测试公告; 过期优惠与停用条目都不出现
  const pub = await fetch(BASE + '/api/announcement').then((x) => x.json());
  assert.ok(Array.isArray(pub.items), '公开接口应返回 items');
  assert.equal(pub.items.length, 1, '过期与停用条目应被过滤');
  assert.equal(pub.items[0].text, '新品测试公告');
  assert.ok(!pub.announcement.active || pub.announcement.text === '新品测试公告', 'v1 兼容字段应指向首条');
});

test('校验: 超 200 字文本 / 未知类型默认 notice / 超 10 条 400', async () => {
  const bad = await api('PUT', '/api/admin/announcement', {
    items: [{ text: 'x'.repeat(201), type: 'new', active: true }],
  });
  assert.equal(bad.success, false, '超长文本应拒绝');
  const r10 = await api('PUT', '/api/admin/announcement', {
    items: Array.from({ length: 11 }, (_, i) => ({ text: '公告' + i, type: 'notice', active: true })),
  });
  assert.equal(r10.success, false, '超 10 条应拒绝');
  const ok = await api('PUT', '/api/admin/announcement', {
    items: [{ text: '未知类型默认', type: 'unknown', active: true }],
  });
  assert.equal(ok.success, true, '未知类型应默认 notice 不拒绝');
  assert.equal(ok.items[0].type, 'notice');
});

test('v1 单条兼容: {text, active} 包装为单条 notice', async () => {
  const r = await api('PUT', '/api/admin/announcement', { text: 'v1 兼容测试', active: true });
  assert.equal(r.success, true);
  const g = await api('GET', '/api/admin/announcement');
  assert.equal(g.items.length, 1);
  assert.equal(g.items[0].type, 'notice');
  assert.equal(g.items[0].text, 'v1 兼容测试');
});
