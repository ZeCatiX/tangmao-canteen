// 换菜弹窗回归(2026-11-18): 单击盲换升级为弹窗列同位置候选自选(用户需求: 顾客要有选择权+能换回)。
// 覆盖: list 候选列表模式(排除集正确/曾换出标记/档内标记) / inId 点名换入(绕过换出排除=可换回) /
//       inId 越池拒绝 / 自动模式(无 inId)回归不变。
// 需要被测服务在跑(默认 http://localhost:3000, TEST_BASE_URL 覆盖)。
// 桌 09 招牌池数据基线(真实菜单): 2070 锅子鱼78 / 2071 葫芦鸡98 / 2072 望塔酥59 / 2073 妃子笑58 / 毛笔酥42(招牌tag)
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

const OUT = 2072; // 唐僧望塔酥(换出的菜)
const BACK = 2073; // 大唐妃子笑(曾换出, 要换回的菜)
const SWAP_BASE = {
  partySize: 4,
  budgetPerPerson: 89,
  spiciness: '无',
  pool: 'signature',
  outId: OUT,
  style: 'home',
  planTotal: 322,
  outPrice: 59,
};

after(async () => {
  try {
    await pool.end();
  } catch (e) { /* 尽力而为 */ }
});

test('list 模式: 返回候选列表, 排除换出菜与排除集, 档内标记正确', async () => {
  const r = await fetch(BASE + '/api/recommend/table/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...SWAP_BASE,
      list: true,
      excludeIds: [2070, 2101], // 锅子鱼(席面现有) + 醋泡花生米(购物车)
      swappedOutIds: [BACK], // 妃子笑曾换出 → 应出现在列表且带标记
    }),
  });
  const d = await r.json();
  assert.equal(d.success, true, 'list 模式应成功: ' + JSON.stringify(d).slice(0, 120));
  assert.ok(Array.isArray(d.candidates) && d.candidates.length >= 2, '应返回候选数组');
  assert.equal(d.total, d.candidates.length, 'total 应与候选数一致(2026-11-18 去前12截断: 标签浏览需全量)');
  const ids = d.candidates.map((c) => c.id);
  assert.ok(!ids.includes(OUT), '换出的菜(当前槽位)不应在候选里');
  assert.ok(!ids.includes(2070) && !ids.includes(2101), '排除集(席面现有/购物车)不应出现');
  assert.ok(ids.includes(BACK), '曾换出的妃子笑必须出现在候选里(顾客换回的入口)');
  const fan = d.candidates.find((c) => c.id === BACK);
  assert.equal(fan.swappedOut, true, '妃子笑应带曾换出标记');
  // 档内标记: maxSwapIn = 59 + (89*4-322) = 92 → 葫芦鸡98 超档, 望塔酥59/妃子笑58 档内
  const big = d.candidates.find((c) => c.id === 2071);
  if (big) {
    assert.equal(big.inBudget, false, '葫芦鸡 98>92 应标超档');
  }
  const cheap = d.candidates.find((c) => c.price <= 59);
  assert.ok(cheap && cheap.inBudget === true, '档内价候选应标 inBudget');
  // 候选按 ML 分降序
  const scores = d.candidates.map((c) => c.matchPct || 0);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), '候选应按分数降序');
});

test('inId 点名换入: 绕过换出排除, 可换回曾换出的菜', async () => {
  const r = await fetch(BASE + '/api/recommend/table/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...SWAP_BASE,
      inId: BACK,
      excludeIds: [2070], // 妃子笑(2073)在历史换出集里也不在 excludeIds——直接点名
      swappedOutIds: [BACK],
    }),
  });
  const d = await r.json();
  assert.equal(d.success, true, '点名换回应成功: ' + JSON.stringify(d).slice(0, 120));
  assert.equal(d.dish.id, BACK, '换入的应正是点名的妃子笑');
  assert.ok(d.dish.reason, '换入菜应带话术');
});

test('inId 越池拒绝: 凉菜 id 换入招牌位 → 404', async () => {
  const r = await fetch(BASE + '/api/recommend/table/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...SWAP_BASE, inId: 2101, excludeIds: [2070] }),
  });
  assert.equal(r.status, 404, '凉菜(醋泡花生米)不属于招牌池应 404');
  const d = await r.json();
  assert.match(d.error, /不可换入/);
});

test('加菜模式(list 无 outId, outPrice=0): 剩余预算作为档内上限(2026-11-26 席面加一道)', async () => {
  const r = await fetch(BASE + '/api/recommend/table/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      partySize: 4,
      budgetPerPerson: 89,
      spiciness: '无',
      pool: 'signature',
      style: 'home',
      planTotal: 322,
      outPrice: 0,
      list: true,
      excludeIds: [2072], // 方案里已有望塔酥 → 不能重复加
    }),
  });
  const d = await r.json();
  assert.equal(d.success, true, '加菜候选应成功: ' + JSON.stringify(d).slice(0, 120));
  // 预算 356 - 方案 322 = 剩余 34 → maxSwapIn=34, 候选按 价格≤34 标档内
  assert.equal(d.maxSwapIn, 34, '加菜档内上限应等于剩余预算');
  const ids = d.candidates.map((c) => c.id);
  assert.ok(!ids.includes(2072), '方案已有菜不应出现在加菜候选');
  assert.ok(ids.includes(2070), '未在方案里的招牌菜应可选');
  for (const c of d.candidates) {
    assert.equal(c.inBudget, (Number(c.price) || 0) <= 34.001, '档内标记应按剩余预算判定: ' + c.id);
  }
  assert.ok(d.candidates.every((c) => c.inBudget === false), '本池暂无 ≤34 元的招牌菜, 全部应标超档');
});

test('自动模式(无 inId 无 list): 回归不变, 返回单道最高分', async () => {
  const r = await fetch(BASE + '/api/recommend/table/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...SWAP_BASE, excludeIds: [2070] }),
  });
  const d = await r.json();
  assert.equal(d.success, true);
  assert.ok(d.dish && d.dish.id, '自动模式应返回单道换入菜');
  assert.ok(d.dish.id !== OUT, '不应换回自己');
  assert.ok(d.dish.reason, '应带话术');
});
