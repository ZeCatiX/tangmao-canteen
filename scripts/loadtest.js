#!/usr/bin/env node
// 唐猫庭院 · 高峰压测基线（2026-11-30）
// 模拟"全店 30 桌同时点单"：每桌 → 取菜单 → 加购 3-4 道 → 下单 → 厨房看板轮询。
// 用途：上线前确认单进程 Node 在真实硬件上的吞吐拐点，作为 pm2 扩容/限流参数的依据。
// 用法: node scripts/loadtest.js [--tables 30] [--rounds 1] [--base http://localhost:3000]
// 注意: 会产生真实测试订单(走正常下单接口, 结束自动取消清理); 只对本地/测试环境跑, 别对生产跑。
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const BASE = (() => {
  const i = process.argv.indexOf('--base');
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : 'http://localhost:3000';
})();
const TABLES = (() => {
  const i = process.argv.indexOf('--tables');
  return i > -1 ? parseInt(process.argv[i + 1], 10) : 30;
})();
const ROUNDS = (() => {
  const i = process.argv.indexOf('--rounds');
  return i > -1 ? parseInt(process.argv[i + 1], 10) : 1;
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, options) {
  const t0 = Date.now();
  const r = await fetch(BASE + path, options);
  let body = null;
  try {
    body = await r.json();
  } catch (e) {}
  return { status: r.status, body, ms: Date.now() - t0 };
}
function pct(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
}
function stats(arr) {
  return {
    n: arr.length,
    p50: pct(arr, 0.5),
    p95: pct(arr, 0.95),
    max: arr.length ? Math.max(...arr) : 0,
  };
}

(async () => {
  console.log(`══ 高峰压测 ${new Date().toLocaleString()} ══`);
  console.log(`目标 ${BASE} · ${TABLES} 桌 × ${ROUNDS} 轮\n`);

  // 管理员 token: 厨房看板接口需要鉴权(管理员可看全量), 用登录接口取——不读密码明文到日志
  const login = await api('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS }),
  });
  const adminToken = (login.body && login.body.token) || '';
  if (!adminToken) {
    console.error('✗ 管理员登录失败(压测需要看板权限), 中止');
    process.exit(2);
  }
  const authHdr = { Authorization: 'Bearer ' + adminToken };

  // 1) 取菜单(所有桌共享同一份, 模拟扫码首屏)
  const menuLat = [];
  const menuT0 = Date.now();
  const menu = await api('/api/dishes');
  menuLat.push(menu.ms);
  const dishes = (menu.body && menu.body.dishes) || [];
  if (!dishes.length) {
    console.error('✗ 取不到菜品数据, 中止:', JSON.stringify(menu.body).slice(0, 120));
    process.exit(2);
  }
  // 只用推荐池内的菜(排除饮品/主食), 按桌号轮转取 3-4 道凑一单
  const pool = dishes.filter((d) => d.is_active !== false && d.category !== '飲品与酒水' && d.category !== '主食');
  // 起售量(与前端 minQtyOf 同规则): 描述/规格里"2个起/3份起"——下单数量必须 ≥ 起售量, 否则 400
  const minQtyOf = (d) => {
    const src = (d.serving || '') + ' ' + (d.description || '');
    const m = String(src).match(/(\d+)\s*[个盒杯碗瓶只块份包袋听支罐]?起/);
    return m ? Math.max(1, parseInt(m[1], 10)) : 1;
  };
  console.log(`✓ 菜单 ${dishes.length} 道(可下单池 ${pool.length}) · 首屏 ${menu.ms}ms · 总耗时 ${Date.now() - menuT0}ms\n`);

  const orderLat = [];
  const kitchenLat = [];
  const statuses = {};
  const errors = [];
  const createdOrders = [];

  for (let round = 1; round <= ROUNDS; round++) {
    console.log(`▶ 第 ${round}/${ROUNDS} 轮 · ${TABLES} 桌并发下单`);
    const t0 = Date.now();
    const tasks = [];
    for (let t = 1; t <= TABLES; t++) {
      const table = String(t).padStart(2, '0');
      tasks.push(
        (async () => {
          // 每桌 3-4 道, 桌号错开取菜避免全部命中同一道(更接近真实)
          const n = 3 + (t % 2);
          const items = [];
          for (let k = 0; k < n; k++) {
            const d = pool[(t * 7 + k * 13) % pool.length];
            if (d && !items.some((x) => x.id === d.id)) items.push({ id: d.id, qty: minQtyOf(d) });
          }
          const res = await api('/api/order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHdr },
            body: JSON.stringify({ tableNumber: table, items }),
          });
          orderLat.push(res.ms);
          statuses[res.status] = (statuses[res.status] || 0) + 1;
          if (res.body && res.body.success && res.body.orderId) createdOrders.push({ id: res.body.orderId, table });
          else errors.push({ table, status: res.status, body: JSON.stringify(res.body).slice(0, 100) });
        })()
      );
    }
    // 同时有服务员在看厨房看板(轮询)
    tasks.push(
      (async () => {
        for (let i = 0; i < 5; i++) {
          const r = await api('/api/orders', { headers: authHdr });
          kitchenLat.push(r.ms);
          await sleep(200);
        }
      })()
    );
    await Promise.all(tasks);
    const wall = Date.now() - t0;
    console.log(`  ${TABLES} 单并发完成 · 墙钟 ${wall}ms · 下单 p95 ${pct(orderLat, 0.95)}ms\n`);
  }

  // 2) 清理: 复用项目既有的 cleanup_test_orders.js(直连 SQL 取消近 20 分钟未完成单, 不受自助取消
  //    60 秒时限约束, 也不依赖服务在线)。自助取消接口对压测单不可靠——两轮压测必超时限。
  let cleaned = 0;
  if (createdOrders.length) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync(process.execPath, [require('path').join(__dirname, 'cleanup_test_orders.js')], {
      encoding: 'utf8',
    });
    const m = String((r.stdout || '') + (r.stderr || '')).match(/取消 (\d+) 张/);
    cleaned = m ? parseInt(m[1], 10) : 0;
  }

  console.log('══ 结果 ══');
  console.log('下单延迟:', JSON.stringify(stats(orderLat)));
  console.log('看板轮询延迟:', JSON.stringify(stats(kitchenLat)));
  console.log('状态码分布:', JSON.stringify(statuses));
  console.log(`清理: 取消 ${cleaned} 张测试单(cleanup_test_orders)`);
  if (errors.length) {
    console.log(`✗ 失败 ${errors.length} 条, 样例:`);
    errors.slice(0, 3).forEach((e) => console.log('  ', JSON.stringify(e)));
  }
  const p95 = pct(orderLat, 0.95);
  const errRate = errors.length / Math.max(1, orderLat.length);
  // 验收口径(参照路线图 T2.5): 无 5xx, p95 < 1s
  const pass = !statuses[500] && !statuses[502] && !statuses[503] && p95 < 1000 && errRate < 0.05;
  console.log(`\n验收(p95<1s 且无 5xx 且错误率<5%): ${pass ? '✓ 通过' : '✗ 未达标'}`);
  process.exit(pass ? 0 : 1);
})();
