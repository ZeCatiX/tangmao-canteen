'use strict';
// 唐猫庭院 · 点餐与反馈域(下单/加菜/订单状态/反馈提交与查询)——从 server.js 拆出(2026-10-13 可维护性改造4)
// 含: 起售量校验/订单项重算/下单频度防刷(内存计数,定时清理已 unref)/估清库存联动(2026-11-02)
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// 桌号严格校验(2026-12-01 修复): 只认 1-30 的纯整数写法或'打包'。此前用 parseInt('1.5')=1 放行, '1.5' 这种桌号会入库
function isValidTableNo(t) {
  const v = String(t == null ? '' : t).trim();
  if (v === '打包') return true;
  if (!/^[0-9]{1,2}$/.test(v)) return false;
  const n = parseInt(v, 10);
  return n >= 1 && n <= 30;
}

// 加菜防重(2026-12-01 修复): 连点/弱网重发会让同一批菜进两份(实测连发两次同一道菜进了 2 份)。
// 同一订单 + 同一批菜 10 秒内只生效一次(进程内缓存, 单实例部署足够)。
const addDedupe = new Map(); // key -> 过期时间戳
const state = require('../state'); // 估清扣减后同步内存 dishData, 让 /api/dishes 立即反映剩余
const { ensureStockDate } = require('../stock');

function register(app, deps) {
  const { db, logger, softAuth, authMiddleware } = deps;
  const pool = db; // 顶层声明一次,不再每个 handler 重复 const pool = db

  // ── 共享辅助函数(消除跨 handler 重复模式) ──
  function getUser(req) {
    return req.user?.username || 'guest';
  }
  function serverError(res) {
    res.status(500).json({ success: false, error: '服务器开小差了，请稍后再试' });
  }

  // 起售数量校验：从菜品备注(serving)解析"X个起"，校验各菜品最终数量≥最小起售量
  // items 应为合并后的最终状态（建单=新items；加菜=merged）
  function validateMinQty(items, dishMeta) {
    const bad = [];
    for (const it of items) {
      const meta = dishMeta.get(parseInt(it.id));
      if (!meta) {
        continue;
      }
      // 起售备注口径与前端 minQtyOf 一致：serving 与 description 都参与解析
      const metaSrc = String((meta.serving || '') + ' ' + (meta.description || ''));
      // 量词不限于"个"——后台自建菜可能写 2盒起/3杯起
      const m = metaSrc.match(/(\d+)\s*[个盒杯碗瓶只块份包袋听支罐]?起/);
      if (!m) {
        continue;
      }
      const min = parseInt(m[1], 10);
      const qty = parseInt(it.qty) || 1;
      if (qty < min) {
        bad.push((meta.name || '菜品' + it.id) + ' 需' + min + '个起售（当前' + qty + '个）');
      }
    }
    return bad;
  }

  // ─── 估清(库存联动, 2026-11-02 对标商龙库存扣减) ───
  // 日切逻辑在共享模块 server/stock.js(挂点: 下单/加菜此处 + GET /api/dishes)

  // 余量校验: 同单同菜多行(不同备注/赠菜)合并数量后对比剩余, 超出报"仅剩N份"
  // 返回 null=通过; string=拒绝原因。校验与扣减之间有并发窗口, 真正防超卖在 deductStock 事务内条件更新。
  async function checkStockRemain(pool, items) {
    const need = new Map();
    items.forEach((it) => {
      const id = parseInt(it.id);
      if (isNaN(id)) return;
      const q = parseInt(it.qty !== undefined ? it.qty : it.quantity) || 1;
      need.set(id, (need.get(id) || 0) + q);
    });
    if (!need.size) return null;
    const r = await pool.query('SELECT id, name, daily_stock, sold_today FROM dishes WHERE id = ANY($1::int[])', [
      [...need.keys()],
    ]);
    const info = new Map(r.rows.map((x) => [parseInt(x.id), x]));
    for (const [id, q] of need) {
      const d = info.get(id);
      if (!d || d.daily_stock === null || d.daily_stock === undefined) continue;
      const remain = d.daily_stock - (parseInt(d.sold_today) || 0);
      if (q > remain) {
        return `「${d.name || '菜品' + id}」今日仅剩 ${Math.max(0, remain)} 份，请调整数量`;
      }
    }
    return null;
  }

  // 扣减: 必须在订单事务内调用。按菜聚合数量, 条件更新天然防并发超卖;
  // 卖完自动置 is_sold_out=true(复用现有售罄展示/加购禁用链路)。
  // 返回 { err: null, applied }——applied 是每菜扣减结果, 供事务 COMMIT 后同步内存 dishData;
  // err 非空=某菜并发售空(调用方必须回滚事务)。
  async function deductStock(client, items) {
    const byId = new Map();
    items.forEach((it) => {
      const id = parseInt(it.id);
      if (isNaN(id)) return;
      byId.set(id, (byId.get(id) || 0) + (parseInt(it.qty) || 1));
    });
    const applied = [];
    for (const [id, qty] of byId) {
      const r = await client.query(
        `UPDATE dishes SET sold_today = sold_today + $1
         WHERE id = $2 AND (daily_stock IS NULL OR sold_today + $1 <= daily_stock)
         RETURNING daily_stock, sold_today`,
        [qty, id]
      );
      if (r.rows.length === 0) {
        // 并发窗口内被抢完: 查最新剩余给出拒绝原因, 由调用方回滚事务
        const d = await client.query('SELECT name, daily_stock, sold_today FROM dishes WHERE id=$1', [id]);
        const dd = d.rows[0] || {};
        const remain =
          dd.daily_stock === null || dd.daily_stock === undefined
            ? null
            : dd.daily_stock - (parseInt(dd.sold_today) || 0);
        return {
          err: `「${dd.name || '菜品' + id}」今日仅剩 ${remain === null ? '?' : Math.max(0, remain)} 份，请调整数量`,
        };
      }
      const d = r.rows[0];
      let soldOut = false;
      if (d.daily_stock !== null && d.daily_stock !== undefined && parseInt(d.sold_today) >= d.daily_stock) {
        await client.query('UPDATE dishes SET is_sold_out = TRUE WHERE id = $1 AND is_sold_out = FALSE', [id]);
        soldOut = true;
      }
      applied.push({ id, soldToday: parseInt(d.sold_today) || 0, dailyStock: d.daily_stock, soldOut });
    }
    return { err: null, applied };
  }

  // 回补(2026-12-01 修复): 取消订单时把估清菜的 sold_today 减回去。此前 sold_today 只加不减——
  // 一桌点了最后几份后取消, 这道菜就一直售罄到日切。调用方必须保证只在订单"确实从未完成态变为已取消"
  // 的那一刻调用一次(先查旧状态再更新), 否则会重复回补。
  // 只解开"因库存售罄"的标记: 回补前 sold_today>=备量 才算; 店家手动点的售罄(库存还有余)不动。
  async function restoreStock(items) {
    const byId = new Map();
    (Array.isArray(items) ? items : []).forEach((it) => {
      const id = parseInt(it && it.id);
      if (!isNaN(id)) byId.set(id, (byId.get(id) || 0) + (parseInt(it.qty) || 1));
    });
    const applied = [];
    for (const [id, qty] of byId) {
      const r = await pool.query(
        `UPDATE dishes SET sold_today = GREATEST(sold_today - $1, 0)
         WHERE id = $2 AND daily_stock IS NOT NULL
         RETURNING daily_stock, sold_today`,
        [qty, id]
      );
      if (!r.rows.length) continue;
      const d = r.rows[0];
      const sold = parseInt(d.sold_today) || 0;
      const stock = d.daily_stock === null || d.daily_stock === undefined ? null : parseInt(d.daily_stock);
      const wasSoldOutByStock = stock !== null && sold + qty >= stock; // 回补前: 库存已卖满
      const unSoldOut = wasSoldOutByStock && sold < stock;
      if (unSoldOut) {
        await pool.query('UPDATE dishes SET is_sold_out = FALSE WHERE id = $1 AND is_sold_out = TRUE', [id]);
      }
      applied.push({ id, soldToday: sold, dailyStock: stock, unSoldOut });
    }
    return applied;
  }
  // 事务成功后同步内存 dishData: /api/dishes 的内存快照立即反映剩余与售罄
  function syncStockToMemory(applied) {
    for (const a of applied || []) {
      const mem = state.dishData.find((x) => parseInt(x.id) === a.id);
      if (!mem) continue;
      mem.sold_today = a.soldToday;
      if (a.dailyStock !== null && a.dailyStock !== undefined) {
        mem.daily_stock = parseInt(a.dailyStock);
        if (a.soldOut) mem.is_sold_out = true;
        if (a.unSoldOut) mem.is_sold_out = false; // 取消回补后解除"因库存售罄"
      }
    }
  }

  // 服务端重算订单价格：按 dish id 查 DB，拒绝客户端价格；赠菜受方(giftFrom)记 0 元
  async function recomputeOrderItems(pool, items) {
    const ids = items.map((i) => parseInt(i.id)).filter((n) => !isNaN(n));
    const priceMap = {};
    const nameMap = {};
    const soldOutNames = [];
    if (ids.length) {
      const pr = await pool.query(
        'SELECT id, price, is_sold_out, name, daily_stock, sold_today FROM dishes WHERE id = ANY($1::int[])',
        [ids]
      );
      pr.rows.forEach((r) => {
        priceMap[r.id] = parseFloat(r.price);
        // 2026-11-12: 回填菜名——API 直发的 items 可能缺 name(仅 UI 下单自带), 缺失时以 DB 名兜底, 否则日报动销出现空菜名行
        nameMap[r.id] = r.name || '菜品' + r.id;
        if (r.is_sold_out === true) {
          soldOutNames.push(r.name || '菜品' + r.id);
        }
      });
    }
    if (soldOutNames.length) {
      return { error: '以下菜品已售罄：' + soldOutNames.join('、') + '，请移除后再结算' };
    }
    const validated = items.map((i) => {
      const did = parseInt(i.id);
      if (isNaN(did) || priceMap[did] === undefined) {
        return null;
      }
      // 数量必须为 1-999 的整数(2026-09-17 安全修复:负/零数量会与正单价相乘产生负价订单;缺省=1)
      const rawQty = i.qty !== undefined ? parseInt(i.qty) : parseInt(i.quantity);
      const qty = Number.isFinite(rawQty) ? rawQty : 1;
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
        return null;
      }
      const note = String(i.note || '')
        .trim()
        .slice(0, 50);
      const dbPrice = priceMap[did];
      // 2026-11-12: 菜名兜底(API 直发 items 缺 name 时以 DB 名回填, 防日报动销空菜名行)
      const dbName = String(i.name || '')
        .trim()
        .slice(0, 100) || nameMap[did];
      return i.giftFrom ? { ...i, name: dbName, qty, price: 0, origPrice: dbPrice, note } : { ...i, name: dbName, qty, price: dbPrice, note };
    });
    if (validated.some((i) => i === null)) {
      return null;
    }
    const sum = validated.reduce((s, i) => s + (parseFloat(i.price) || 0) * (parseInt(i.qty) || 1), 0);
    return { validated, total: Math.round(sum * 100) / 100 };
  }

  // 下单频度防刷：同一桌号（无桌号按 IP）60 秒内最多 5 单。
  // 正常顾客一桌一轮用餐加菜 2-3 次，远低于此阈值；用于挡脚本刷单。
  // 内存级即可（重启清零可接受）；按桌号而非 IP——店内所有顾客共享同一出口 IP，按 IP 会误伤。
  const _orderFreqMap = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, arr] of _orderFreqMap) {
      const alive = arr.filter((t) => now - t < 60000);
      if (alive.length) {
        _orderFreqMap.set(k, alive);
      } else {
        _orderFreqMap.delete(k);
      }
    }
  }, 300000).unref();
  // 防刷 key 三级取值:桌号 → 登录用户名 → IP。
  // 无桌号订单不能一律落到 IP:堂食 Wi-Fi 下所有顾客共享 NAT 出口,打包/外卖顾客会互相误触发限流;
  // 登录用户按用户名分桶,只有匿名无桌号单才回退 IP(防脚本滥用)。
  // 每桌/每身份 60 秒窗口内最多 N 单(防刷单)。测试并发跑同一服务时同桌易爆,可经 ORDER_FREQ_LIMIT 放宽(与 LOGIN_RATE_LIMIT_MAX 同款手法)
  const orderFreqLimit = parseInt(process.env.ORDER_FREQ_LIMIT || '5');

  function orderFreqCheck(tableNumber, identity) {
    const key = String(tableNumber || identity || 'unknown');
    const now = Date.now();
    const arr = (_orderFreqMap.get(key) || []).filter((t) => now - t < 60000);
    if (arr.length >= orderFreqLimit) {
      _orderFreqMap.set(key, arr);
      return false;
    }
    arr.push(now);
    _orderFreqMap.set(key, arr);
    return true;
  }

  // 订单 API（软身份验证）
  app.post('/api/order', softAuth, async (req, res) => {
    try {
      // 估清日切先于一切校验: 隔天首单必须先复位昨日售罄态, 否则 recompute 撞旧 is_sold_out 误拒
      await ensureStockDate(pool, state, logger);
      const { items, tableNumber } = req.body; // userId 取 JWT、totalPrice 服务端重算，均不信任客户端
      if (!items || !items.length) {
        return res.status(400).json({ success: false, error: '订单不能为空' });
      }
      // F2 收尾(2026-10-16): 桌号格式服务端校验——只放行 1-30 号桌或"打包"
      if (tableNumber !== undefined && tableNumber !== null && tableNumber !== '') {
        const tn = String(tableNumber).trim();
        if (!isValidTableNo(tn)) {
          return res.status(400).json({ success: false, error: '桌号格式不正确（01-30 或"打包"）' });
        }
      }
      if (!orderFreqCheck(tableNumber, req.user?.username || req.ip)) {
        return res.status(429).json({ success: false, error: '下单过于频繁，请稍后再试' });
      }
      const effectiveUserId = getUser(req);
      // 服务端重算价格：按 dish id 查 DB，防止客户端篡改价格（0 元单）
      const recomputed = await recomputeOrderItems(pool, items);
      if (recomputed && recomputed.error) {
        return res.status(400).json({ success: false, error: recomputed.error });
      }
      if (!recomputed) {
        return res.status(400).json({ success: false, error: '订单包含无效菜品' });
      }
      const { validated: validatedItems, total: totalPrice } = recomputed;
      // 起售数量校验：X个起 的菜低于最小起售量直接拒单
      const metaIds = [...new Set(validatedItems.map((i) => parseInt(i.id)))];
      const metaR = await pool.query('SELECT id, name, serving, description FROM dishes WHERE id = ANY($1::int[])', [
        metaIds,
      ]);
      const dishMeta = new Map(metaR.rows.map((r) => [r.id, r]));
      const minBad = validateMinQty(validatedItems, dishMeta);
      if (minBad.length) {
        return res.status(400).json({ success: false, error: '起售数量不足：' + minBad.join('；') });
      }
      // 幂等性检查：同一用户 10 秒内相同内容且仍在进行中(pending/confirmed)的订单视为重复
      // 已完成/取消的单不算重复——顾客上单送达后重下相同单应新建
      // 时钟必须全在 PG 侧：created_at 是无时区 naive 列(存本地时间)，此前拿 UTC ISO 字符串
      // 作比较值，PG 按无时区直接剥离 Z，比较值比本地慢 8 小时 → 窗口实际≈8小时，
      // 不同桌的相同购物车会被并进旧桌订单；现改 NOW() 单侧计时并加桌号匹配
      const itemsStr = JSON.stringify(validatedItems);
      const existing = await pool.query(
        "SELECT id FROM orders WHERE user_id = $1 AND items = $2::jsonb AND created_at > NOW() - INTERVAL '10 seconds' AND status IN ('pending','confirmed') AND table_number IS NOT DISTINCT FROM $3 LIMIT 1",
        [effectiveUserId, itemsStr, tableNumber || null]
      );
      if (existing.rows.length > 0) {
        return res.json({ success: true, message: '订单已存在（防重复提交）', orderId: existing.rows[0].id });
      }
      // 估清: 余量校验(同单同菜合并口径; 日切已在 handler 开头做过)
      const stockErr = await checkStockRemain(pool, validatedItems);
      if (stockErr) {
        return res.status(400).json({ success: false, error: stockErr });
      }
      // 检查 orders 表是否有 table_number 列
      const colCheck = await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name='orders' AND column_name='table_number'"
      );
      // 建单与库存扣减同事务: 扣减遇并发售空则整体回滚, 绝不出现"单建了菜超卖"
      // 幂等闸原子化(2026-11-02 压测抓到的竞态): 检查-插入之间的并发窗口可产生重复单——
      // 事务内对同 key(user+桌+内容) 加 advisory lock 串行化, 后到者拿锁后重查必见先到者的单
      const client = await pool.connect();
      let result;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          effectiveUserId + '|' + (tableNumber || '') + '|' + itemsStr,
        ]);
        const existing2 = await client.query(
          "SELECT id FROM orders WHERE user_id = $1 AND items = $2::jsonb AND created_at > NOW() - INTERVAL '10 seconds' AND status IN ('pending','confirmed') AND table_number IS NOT DISTINCT FROM $3 LIMIT 1",
          [effectiveUserId, itemsStr, tableNumber || null]
        );
        if (existing2.rows.length > 0) {
          await client.query('COMMIT');
          return res.json({ success: true, message: '订单已存在（防重复提交）', orderId: existing2.rows[0].id });
        }
        if (colCheck.rows.length > 0) {
          result = await client.query(
            'INSERT INTO orders (user_id, items, total_price, dish_count, table_number) VALUES ($1,$2,$3,$4,$5) RETURNING id',
            [effectiveUserId, JSON.stringify(validatedItems), totalPrice, validatedItems.length, tableNumber || null]
          );
        } else {
          result = await client.query(
            'INSERT INTO orders (user_id, items, total_price, dish_count) VALUES ($1,$2,$3,$4) RETURNING id',
            [effectiveUserId, JSON.stringify(validatedItems), totalPrice, validatedItems.length]
          );
        }
        const deduct = await deductStock(client, validatedItems);
        if (deduct.err) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: deduct.err });
        }
        await client.query('COMMIT');
        syncStockToMemory(deduct.applied);
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      res.json({ success: true, message: '订单已创建', orderId: result.rows[0].id });
    } catch (e) {
      logger.error('API错误:', e.message);
      serverError(res);
    }
  });

  // 加菜：往现有订单追加菜品（同订单累计，一张小票）
  app.post('/api/order/:id/add', softAuth, async (req, res) => {
    try {
      await ensureStockDate(pool, state, logger); // 估清日切先于校验(同下单)
      const orderId = parseInt(req.params.id);
      const { items, tableNumber } = req.body;
      if (!orderId || !items || !items.length) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      // 归属校验：本人(登录用户)、管理员、或同桌（请求桌号与订单桌号一致——桌号即凭证）
      // 游客单的 user_id 一律是 'guest'，不能作为归属凭证（否则任何游客可给任何游客订单加菜）
      const effectiveUserId = getUser(req);
      const isAdmin = req.user?.role === 'admin';
      const existing = await pool.query(
        'SELECT items, total_price, status, table_number, user_id FROM orders WHERE id=$1',
        [orderId]
      );
      if (existing.rows.length === 0) {
        return res.status(404).json({ success: false, error: '订单不存在或无权操作' });
      }
      const row = existing.rows[0];
      const isOwner = effectiveUserId !== 'guest' && row.user_id === effectiveUserId;
      const isTableMatch = row.table_number && tableNumber && String(row.table_number) === String(tableNumber);
      if (!isAdmin && !isOwner && !isTableMatch) {
        return res.status(404).json({ success: false, error: '订单不存在或无权操作' });
      }
      if (row.status === 'completed' || row.status === 'cancelled') {
        return res
          .status(400)
          .json({ success: false, error: '订单已' + (row.status === 'completed' ? '完成' : '取消') + '，不能加菜' });
      }
      // 防重复提交: 命中则按成功返回(带 duplicate:true), 不重复加菜
      const dedupeKey = orderId + ':' + JSON.stringify((Array.isArray(items) ? items : []).map((i) => [i && i.id, i && i.qty]).sort());
      const dedupeExp = addDedupe.get(dedupeKey);
      if (dedupeExp && dedupeExp > Date.now()) {
        let its = row.items;
        try { if (typeof its === 'string') its = JSON.parse(its); } catch (e) { its = []; }
        return res.json({ success: true, message: '加菜成功', orderId, addedCount: items.length, totalPrice: row.total_price, dishCount: (its || []).length, duplicate: true });
      }
      addDedupe.set(dedupeKey, Date.now() + 10000);
      if (addDedupe.size > 2000) for (const [k, v] of addDedupe) if (v <= Date.now()) addDedupe.delete(k);
      // 服务端重算加菜价格：按 dish id 查 DB，防止客户端篡改价格
      const recomputed = await recomputeOrderItems(pool, items);
      if (recomputed && recomputed.error) {
        return res.status(400).json({ success: false, error: recomputed.error });
      }
      if (!recomputed) {
        return res.status(400).json({ success: false, error: '加菜包含无效菜品' });
      }
      const addItems = recomputed.validated;
      const oldItems = Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]');
      // 同菜合并：id 与赠菜标记都相同才合并（普通菜与赠菜价格不同，不能混为一行）；备注不同视为不同行（厨房分开出）
      const keyOf = (it) => it.id + '|' + (it.giftTo || '') + '|' + (it.giftFrom || '') + '|' + (it.note || '');
      const mergedItems = oldItems.map((x) => ({ ...x }));
      for (const it of addItems) {
        const k = keyOf(it);
        const ex = mergedItems.find((m) => keyOf(m) === k);
        if (ex) {
          ex.qty = (parseInt(ex.qty || ex.quantity, 10) || 1) + (parseInt(it.qty || it.quantity, 10) || 1);
        } else {
          mergedItems.push({ ...it });
        }
      }
      const oldTotal = parseFloat(row.total_price) || 0;
      const newTotal = Math.round((oldTotal + recomputed.total) * 100) / 100;
      // 起售数量校验（合并口径）：同 id 订单已有数量 + 新加数量 ≥ 最小起售量
      const existingById = new Map();
      (Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]')).forEach((x) => {
        const q = parseInt(x.qty || x.quantity, 10) || 0;
        existingById.set(parseInt(x.id), (existingById.get(parseInt(x.id)) || 0) + q);
      });
      const metaIds = [...new Set([...mergedItems.map((i) => parseInt(i.id)), ...existingById.keys()])];
      const metaR = await pool.query('SELECT id, name, serving, description FROM dishes WHERE id = ANY($1::int[])', [
        metaIds,
      ]);
      const dishMeta = new Map(metaR.rows.map((r) => [r.id, r]));
      const minBad = validateMinQty(mergedItems, dishMeta);
      if (minBad.length) {
        return res.status(400).json({ success: false, error: '起售数量不足：' + minBad.join('；') });
      }
      // 估清: 余量校验按本次加菜数量(已有订单的菜已扣过库存, 只校验增量); 日切已在 handler 开头
      const stockErr = await checkStockRemain(pool, addItems);
      if (stockErr) {
        return res.status(400).json({ success: false, error: stockErr });
      }
      // 更新订单与扣减库存同事务: 并发售空则整体回滚
      const client = await pool.connect();
      let upd;
      try {
        await client.query('BEGIN');
        upd = await client.query(
          "UPDATE orders SET items=$1, total_price=$2, dish_count=$3 WHERE id=$4 AND status NOT IN ('completed','cancelled')",
          [JSON.stringify(mergedItems), newTotal, mergedItems.length, orderId]
        );
        if (upd.rowCount === 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: '订单状态已变化，不能加菜' });
        }
        const deduct = await deductStock(client, addItems);
        if (deduct.err) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: deduct.err });
        }
        await client.query('COMMIT');
        syncStockToMemory(deduct.applied);
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      res.json({
        success: true,
        message: '加菜成功',
        orderId,
        addedCount: items.length,
        totalPrice: newTotal,
        dishCount: mergedItems.length,
      });
    } catch (e) {
      logger.error('加菜API错误:', e.message);
      serverError(res);
    }
  });

  // 挪桌：修改进行中订单的桌号（订单跟客人走）
  app.patch('/api/order/:id/table', softAuth, async (req, res) => {
    try {
      const orderId = parseInt(req.params.id);
      const { tableNumber, fromTable } = req.body;
      if (!orderId || !tableNumber) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      // F2 收尾(2026-10-16): 桌号格式校验——只放行 1-30 号桌或"打包"
      if (!isValidTableNo(tableNumber)) {
        return res.status(400).json({ success: false, error: '桌号格式不正确（01-30 或"打包"）' });
      }
      // 归属校验：本人、管理员、或同桌（fromTable=订单当前桌号——游客下单后登录挪桌，旧桌号即凭证）
      const effectiveUserId = getUser(req);
      const isAdmin = req.user?.role === 'admin';
      const colCheck = await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name='orders' AND column_name='table_number'"
      );
      if (colCheck.rows.length === 0) {
        return res.json({ success: false, error: '订单表不支持桌号' });
      }
      const own = await pool.query('SELECT user_id, table_number, status FROM orders WHERE id=$1', [orderId]);
      if (own.rows.length === 0) {
        return res.status(400).json({ success: false, error: '订单不存在或无权操作' });
      }
      // 游客不算'本人'(2026-12-01 修复): 游客订单 user_id='guest', 任何匿名请求的 effectiveUserId 也是 'guest',
      // 此前人人都是'本人'——不知道原桌号也能把任意游客订单挪到别的桌。游客必须提供 fromTable=订单当前桌号
      const isOwner = effectiveUserId !== 'guest' && own.rows[0].user_id === effectiveUserId;
      const isTableMatch =
        own.rows[0].table_number && fromTable && String(own.rows[0].table_number) === String(fromTable);
      if (!isAdmin && !isOwner && !isTableMatch) {
        return res.status(400).json({ success: false, error: '订单不存在或无权操作' });
      }
      const r = await pool.query(
        "UPDATE orders SET table_number=$1 WHERE id=$2 AND status NOT IN ('completed','cancelled') RETURNING id",
        [String(tableNumber), orderId]
      );
      if (r.rows.length === 0) {
        return res.status(400).json({ success: false, error: '订单不存在或无权操作' });
      }
      res.json({ success: true, orderId, tableNumber });
    } catch (e) {
      logger.error('改桌号API错误:', e.message);
      serverError(res);
    }
  });

  // 订单存活校验(F3类收尾,2026-10-16): 前端会话绑定横幅/结算前自查,防对已完结订单宣称"正在加菜"
  // 授权与 /add 同口径(本人/管理员/同桌凭证);无权视同不存在(不泄露订单存在性)
  // 独立限流(30/分钟): 走 DB 查询,不宜被滥用
  // 限流键修正(2026-11-30): 店内顾客连同一个 WiFi、共用一个出口 IP, 默认"按 IP 计数"等于整店共用一份额度——
  // 满座时 30 桌各自每分钟查一次就到 30 的上限, 第 31 桌起全部 429、进度条卡住。
  // 改为 IP+订单号: 每个订单独立额度; 轮换订单号刷请求的仍受全局限流(1000/15分钟/IP)兜底。
  const statusCheckLimiter = rateLimit({
    windowMs: 60000,
    max: 30,
    keyGenerator: (req) => ipKeyGenerator(req.ip) + ':o' + ((req.params && req.params.id) || 'x'),
    message: { success: false, error: '请求过于频繁' },
  });
  app.get('/api/order/:id/status-check', statusCheckLimiter, softAuth, async (req, res) => {
    try {
      const orderId = parseInt(req.params.id);
      if (!orderId || isNaN(orderId) || orderId <= 0) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      const tableNumber = req.query.tableNumber || '';
      const r = await pool.query('SELECT status, table_number, user_id, created_at FROM orders WHERE id=$1', [orderId]);
      if (r.rows.length === 0) {
        return res.json({ success: true, exists: false });
      }
      const row = r.rows[0];
      const effectiveUserId = getUser(req);
      const isAdmin = req.user?.role === 'admin';
      const isOwner = effectiveUserId !== 'guest' && row.user_id === effectiveUserId;
      const isTableMatch = row.table_number && tableNumber && String(row.table_number) === String(tableNumber);
      if (!isAdmin && !isOwner && !isTableMatch) {
        return res.json({ success: true, exists: false });
      }
      res.json({ success: true, exists: true, status: row.status, table_number: row.table_number, created_at: row.created_at });
    } catch (e) {
      logger.error('订单存活校验API错误:', e.message);
      serverError(res);
    }
  });

  // 催菜(2026-11-02 对标商龙KDS配套): 顾客对进行中订单催单 → 厨房看板红色徽章+置顶
  // 门槛: 进行中(pending/confirmed) 且 下单≥10分钟 且 距上次催≥30分钟; 归属校验同status-check口径
  const rushLimiter = rateLimit({
    windowMs: 60000,
    max: 30, // 业务侧有10分钟门槛+30分钟冷却双保险, IP限流只防脚本滥用; 30/分与status-check同款
    message: { success: false, error: '请求过于频繁' },
  });
  // 顾客限时自助取消(2026-11-12): 下单 60 秒内可自助取消(点错菜场景, 减少服务员介入);
  // 归属校验同催菜口径(本人/管理员/同桌凭证), 超时需找服务员由后台操作
  app.post('/api/order/:id/self-cancel', statusCheckLimiter, softAuth, async (req, res) => {
    try {
      const orderId = parseInt(req.params.id);
      if (!orderId || isNaN(orderId) || orderId <= 0) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      const r = await pool.query('SELECT status, table_number, user_id, created_at FROM orders WHERE id=$1', [orderId]);
      if (r.rows.length === 0) {
        return res.status(404).json({ success: false, error: '订单不存在' });
      }
      const row = r.rows[0];
      const effectiveUserId = getUser(req);
      const isAdmin = req.user?.role === 'admin';
      const isOwner = effectiveUserId !== 'guest' && row.user_id === effectiveUserId;
      const tableNumber = (req.body && req.body.tableNumber) || '';
      const isTableMatch = row.table_number && tableNumber && String(row.table_number) === String(tableNumber);
      if (!isAdmin && !isOwner && !isTableMatch) {
        return res.status(404).json({ success: false, error: '订单不存在或无权操作' });
      }
      if (!['pending', 'confirmed'].includes(row.status)) {
        return res.status(400).json({ success: false, error: '订单已进入制作流程，无法自助取消，请联系服务员' });
      }
      const elapsedSec = (Date.now() - new Date(row.created_at).getTime()) / 1000;
      if (elapsedSec > 60) {
        return res.status(400).json({ success: false, error: '已超过 60 秒自助取消时限，请联系服务员' });
      }
      const cancelled = await pool.query(
        "UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status IN ('pending','confirmed') RETURNING items",
        [orderId]
      );
      if (cancelled.rows.length) {
        // 回补估清库存(2026-12-01): 带条件的 UPDATE 保证只在真正取消的那一刻回补一次
        let its = cancelled.rows[0].items;
        try { if (typeof its === 'string') its = JSON.parse(its); } catch (e) { its = []; }
        syncStockToMemory(await restoreStock(its));
      }
      logger.info(`自助取消: 订单 ${orderId} 由 ${effectiveUserId} 在下单 ${Math.round(elapsedSec)} 秒后取消`);
      res.json({ success: true, message: '订单已取消' });
    } catch (e) {
      logger.error('自助取消API错误:', e.message);
      serverError(res);
    }
  });

  // 服务呼叫(2026-11-12): 顾客一键呼叫服务员(加水/加餐具/结账/其他); 同桌 60 秒内已有未处理呼叫则幂等返回
  const serviceCallLimiter = rateLimit({
    windowMs: 60000,
    max: 10,
    // 同上(2026-11-30): IP+桌号——每桌独立 10 次/分钟, 不再是"整店一分钟只能呼叫 10 次"
    keyGenerator: (req) => ipKeyGenerator(req.ip) + ':t' + ((req.body && String(req.body.tableNumber || '').trim()) || 'x'),
    message: { success: false, error: '呼叫过于频繁，请稍等' },
  });
  app.post('/api/service-call', serviceCallLimiter, async (req, res) => {
    try {
      const tableNumber = String((req.body && req.body.tableNumber) || '').trim();
      const callType = ['water', 'tableware', 'bill', 'other'].includes((req.body || {}).callType)
        ? req.body.callType
        : 'other';
      if (!/^[0-9]{1,2}$/.test(tableNumber) && tableNumber !== '打包') {
        return res.status(400).json({ success: false, error: '桌号格式不正确' });
      }
      // 补充说明(2026-11-26): "其他服务"可附一句短说明(如"要个小凳子"), 让服务员知道要做什么; 可选, ≤60 字
      const note = typeof (req.body || {}).note === 'string' ? req.body.note.trim().slice(0, 60) : '';
      const dup = await pool.query(
        "SELECT id FROM service_calls WHERE table_number = $1 AND status = 'open' AND created_at > NOW() - INTERVAL '60 seconds' LIMIT 1",
        [tableNumber]
      );
      if (dup.rows.length) {
        return res.json({ success: true, duplicate: true, message: '该桌呼叫已通知服务员，请稍候' });
      }
      const r = await pool.query(
        'INSERT INTO service_calls (table_number, call_type, note) VALUES ($1, $2, $3) RETURNING id, created_at',
        [tableNumber, callType, note || null]
      );
      res.json({ success: true, id: r.rows[0].id, message: '已通知服务员' });
    } catch (e) {
      logger.error('服务呼叫错误:', e.message);
      serverError(res);
    }
  });

  // 呼叫状态回显(2026-11-19 C): 顾客端轮询本桌最近一次呼叫的处理进度(公开, 只暴露状态无敏感信息)。
  // 2 小时前的呼叫视为过期(隔桌/隔天), 返回 none 让顾客端复位
  app.get('/api/service-call/status', async (req, res) => {
    try {
      const tableNumber = String((req.query.table || '')).trim();
      if (!/^[0-9]{1,2}$/.test(tableNumber) && tableNumber !== '打包') {
        return res.status(400).json({ success: false, error: '桌号格式不正确' });
      }
      const r = await pool.query(
        "SELECT status, call_type, note, created_at, handled_at FROM service_calls WHERE table_number = $1 AND created_at > NOW() - INTERVAL '2 hours' ORDER BY created_at DESC LIMIT 1",
        [tableNumber]
      );
      if (!r.rows.length) {
        return res.json({ success: true, status: 'none' });
      }
      const row = r.rows[0];
      res.json({
        success: true,
        status: row.status,
        call_type: row.call_type,
        note: row.note || null,
        created_at: row.created_at,
        handled_at: row.handled_at,
      });
    } catch (e) {
      logger.error('呼叫状态查询错误:', e.message);
      serverError(res);
    }
  });

  app.post('/api/order/:id/rush', rushLimiter, softAuth, async (req, res) => {
    try {
      const orderId = parseInt(req.params.id);
      if (!orderId || isNaN(orderId) || orderId <= 0) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      const r = await pool.query(
        'SELECT status, table_number, user_id, created_at, rush_requested_at FROM orders WHERE id=$1',
        [orderId]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ success: false, error: '订单不存在' });
      }
      const row = r.rows[0];
      const effectiveUserId = getUser(req);
      const isAdmin = req.user?.role === 'admin';
      const isOwner = effectiveUserId !== 'guest' && row.user_id === effectiveUserId;
      const tableNumber = (req.body && req.body.tableNumber) || '';
      const isTableMatch = row.table_number && tableNumber && String(row.table_number) === String(tableNumber);
      if (!isAdmin && !isOwner && !isTableMatch) {
        return res.status(404).json({ success: false, error: '订单不存在或无权操作' });
      }
      if (!['pending', 'confirmed'].includes(row.status)) {
        const label = row.status === 'completed' ? '已完成' : row.status === 'cancelled' ? '已取消' : '已进入制作尾段';
        return res.status(400).json({ success: false, error: '订单' + label + '，无需催菜' });
      }
      const elapsedMin = (Date.now() - new Date(row.created_at).getTime()) / 60000;
      if (elapsedMin < 10) {
        return res.status(400).json({
          success: false,
          error: '下单还不到 10 分钟，厨房正在准备，再等等～',
          waitMinutes: Math.ceil(10 - elapsedMin),
        });
      }
      if (row.rush_requested_at) {
        const sinceRushMin = (Date.now() - new Date(row.rush_requested_at).getTime()) / 60000;
        if (sinceRushMin < 30) {
          return res.status(400).json({
            success: false,
            error: '已催过啦，厨房正在加急，' + Math.ceil(30 - sinceRushMin) + ' 分钟后可再次催',
            waitMinutes: Math.ceil(30 - sinceRushMin),
          });
        }
      }
      const upd = await pool.query(
        "UPDATE orders SET rush_requested_at = NOW() WHERE id=$1 AND status IN ('pending','confirmed') RETURNING rush_requested_at",
        [orderId]
      );
      if (upd.rows.length === 0) {
        return res.status(400).json({ success: false, error: '订单状态已变化' });
      }
      logger.info('催菜: 订单#' + orderId + '（' + (row.table_number || '无桌号') + '）');
      res.json({ success: true, message: '已通知厨房加急处理', rushRequestedAt: upd.rows[0].rush_requested_at });
    } catch (e) {
      logger.error('催菜API错误:', e.message);
      serverError(res);
    }
  });

  app.get('/api/orders', authMiddleware, async (req, res) => {
    try {
      const { status } = req.query;
      const userId = req.user?.username;
      if (!userId) {
        return res.status(401).json({ success: false, error: '请先登录' });
      }
      let query = 'SELECT * FROM orders';
      const params = [];
      const conditions = [];
      // 管理员可查看所有订单（厨房看板）；普通用户只能查看自己的订单
      const isAdmin = req.user?.role === 'admin';
      const queryUserId = req.query.userId || '';
      if (isAdmin) {
        if (queryUserId) {
          conditions.push('user_id = $' + (params.length + 1));
          params.push(queryUserId);
        }
      } else {
        conditions.push('user_id = $' + (params.length + 1));
        params.push(userId);
      }
      if (status) {
        const statuses = status.split(',');
        conditions.push('status = ANY($' + (params.length + 1) + '::text[])');
        params.push(statuses);
      }
      if (conditions.length > 0) {
        query += ' WHERE ' + conditions.join(' AND ');
      }
      query += ' ORDER BY created_at DESC';
      // 厨房看板等按状态筛选的场景：限制返回最新 100 条，避免海量订单一次性渲染导致页面卡顿
      // （普通用户查看自己订单不受影响）
      if (status) {
        query += ' LIMIT 100';
      }
      const result = await pool.query(query, params);
      res.json({ success: true, orders: result.rows });
    } catch (e) {
      logger.error('API错误:', e.message);
      serverError(res);
    }
  });

  // 更新订单状态
  app.put('/api/orders/:id/status', authMiddleware, async (req, res) => {
    try {
      const orderId = parseInt(req.params.id);
      if (isNaN(orderId) || orderId <= 0) {
        return res.status(400).json({ success: false, error: '无效的订单ID' });
      }
      const { status } = req.body;
      // 管理员专属(2026-12-01 修复): 这是厨房看板用的出餐接口。此前"订单所有者"也能调——登录顾客
      // 可以把自己的订单改成已完成白拿积分(实测 0→78 分), 甚至改成制作中/已完成让看板把单子撤掉。
      // 顾客侧的自助操作只有 self-cancel(取消)和 rush(催菜), 不走这里。
      if (!req.user || req.user.role !== 'admin') {
        return res.status(403).json({ success: false, error: '仅限厨房/管理员操作' });
      }
      const validStatuses = ['pending', 'confirmed', 'preparing', 'completed', 'cancelled'];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ success: false, error: '无效的状态' });
      }
      let result;
      // 记下旧状态: 变为"已取消"且之前不是已取消时, 才回补估清库存(防重复回补)
      // 推进到 completed 时记完成时间（厨房"当日已完成"归档用；重复完成/回退不覆盖已有值）
      const before = await pool.query('SELECT status, items FROM orders WHERE id=$1', [orderId]);
      result = await pool.query(
        "UPDATE orders SET status = $1::text, completed_at = CASE WHEN $1::text = 'completed' AND completed_at IS NULL THEN NOW() ELSE completed_at END WHERE id = $2",
        [status, orderId]
      );
      if (result.rowCount > 0 && status === 'cancelled' && before.rows[0] && before.rows[0].status !== 'cancelled') {
        let its = before.rows[0].items;
        try { if (typeof its === 'string') its = JSON.parse(its); } catch (e) { its = []; }
        syncStockToMemory(await restoreStock(its));
      }
      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: '订单不存在或无权限' });
      }
      // 积分入账(2026-11-02 对标商龙会员域): 推进到 completed 时登录用户按 1元=1分 入账;
      // point_logs.order_id 部分唯一索引防重复入账(重复完成/回退再完成都不加); 游客单无账户不积分
      if (status === 'completed') {
        try {
          const od = await pool.query('SELECT user_id, total_price FROM orders WHERE id=$1', [orderId]);
          const uid = od.rows[0]?.user_id;
          if (uid && uid !== 'guest') {
            const pts = Math.max(0, Math.round(parseFloat(od.rows[0].total_price) || 0));
            if (pts > 0) {
              const ins = await pool.query(
                `INSERT INTO point_logs (user_id, delta, reason, order_id) VALUES ($1,$2,'订单完成奖励',$3)
                 ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING RETURNING id`,
                [uid, pts, orderId]
              );
              if (ins.rows.length > 0) {
                await pool.query('UPDATE users SET points = COALESCE(points,0) + $1 WHERE username=$2', [pts, uid]);
              }
            }
          }
        } catch (pErr) {
          logger.error('积分入账失败(不阻塞状态更新): ' + pErr.message);
        }
      }
      res.json({ success: true, message: '订单状态已更新' });
    } catch (e) {
      logger.error('API错误:', e.message);
      serverError(res);
    }
  });

  // 反馈 API（软身份验证）
  app.post('/api/feedback', softAuth, async (req, res) => {
    try {
      const { dishId, score, userPreferences, comment } = req.body;
      if (score === undefined) {
        return res.status(400).json({ success: false, error: '缺少必要参数' });
      }
      const scoreNum = parseFloat(score);
      if (isNaN(scoreNum) || scoreNum < 0 || scoreNum > 5) {
        return res.status(400).json({ success: false, error: '评分必须在 0-5 之间' });
      }
      const dishIdNum = dishId !== undefined && dishId !== null ? parseInt(dishId) : null;
      if (dishIdNum === null || isNaN(dishIdNum) || dishIdNum < 0) {
        return res.status(400).json({ success: false, error: '无效的菜品 ID' });
      }
      // 文字评价(2026-11-19): 可选, ≤120 字, 空白视为无
      const commentText = typeof comment === 'string' ? comment.trim().slice(0, 120) : '';
      // dishId 为 0 表示整体满意度，允许
      // 优先使用 token 验证的用户 ID
      const effectiveUserId = getUser(req);
      await pool.query('INSERT INTO feedback (dish_id, user_id, rating, user_preferences, comment) VALUES ($1,$2,$3,$4,$5)', [
        dishIdNum,
        effectiveUserId,
        scoreNum,
        userPreferences ? JSON.stringify(userPreferences) : '{}',
        commentText || null,
      ]);
      res.json({ success: true, message: '反馈成功' });
    } catch (e) {
      logger.error('API错误:', e.message);
      serverError(res);
    }
  });

  // 菜品评价列表(2026-11-12): 公开, 顾客点菜前查看该菜的真实评分(匿名不含 user_id)
  app.get('/api/dish/:id/reviews', async (req, res) => {
    try {
      const dishId = parseInt(req.params.id);
      if (!dishId || isNaN(dishId) || dishId <= 0) {
        return res.status(400).json({ success: false, error: '参数无效' });
      }
      const r = await pool.query(
        "SELECT rating, comment, created_at FROM feedback WHERE dish_id = $1 ORDER BY created_at DESC LIMIT 5",
        [dishId]
      );
      res.json({
        success: true,
        reviews: r.rows.map((row) => ({
          rating: parseFloat(row.rating) || 0,
          comment: row.comment || null,
          created_at: row.created_at,
        })),
        count: r.rows.length,
      });
    } catch (e) {
      logger.error('菜品评价查询错误:', e.message);
      serverError(res);
    }
  });

  app.get('/api/feedback', authMiddleware, async (req, res) => {
    try {
      const userId = req.user?.username;
      if (!userId) {
        return res.status(401).json({ success: false, error: '请先登录' });
      }
      const result = await pool.query('SELECT * FROM feedback WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
      res.json({ success: true, feedbacks: result.rows });
    } catch (e) {
      logger.error('API错误:', e.message);
      serverError(res);
    }
  });
}

module.exports = { register };
