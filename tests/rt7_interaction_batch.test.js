// 交互批次回归(第七轮归档, 2026-11-26): ①订单三节点进度 ②全站 Esc/确认语义 ③席面「不要这道」
// ④服务呼叫补充说明 note(管理端金色显示) ⑤桌号选择器即时校验 ⑥showMessage 状态机(自动关闭/覆盖补触发/迟到 hidden)。
// puppeteer 真 Chrome; 消息状态机用固定种子随机压测(见 tests/_msg_stress_harness.js, 只在 ~150ms 过渡窗口
// 命中的缺陷手点无法稳定复现)。纯前端合成数据, 不产生真实订单; 服务呼叫造数用桌号 96 并在用例内标记已处理。
// 本地专项: 不进 test:all(CI 无 Chrome); 跑法 node --test tests/rt7_interaction_batch.test.js
'use strict';
const { describe, it } = require('node:test');
const path = require('path');
const puppeteer = require('D:/食堂网页/.ai/worktrees/dev/node_modules/puppeteer');
const CHROME_PATH = require('D:/食堂网页/.ai/worktrees/dev/tests/_chrome_path');
const { Pool } = require('pg');
require('dotenv').config();

const BASE = 'http://localhost:3000';
const NOTE_TABLE = '96';
const NOTE_TEXT = '回归说明：要个小凳子';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = [];
const ok = (n, c, d) => {
  R.push([n, c]);
  console.log((c ? '✓ ' : '✗ ') + n + (d ? ' — ' + d : ''));
};

async function main() {
  if (!CHROME_PATH) {
    console.log('未找到 Chrome/Edge, 跳过 GUI 回归');
    return;
  }
  const pool = new Pool({
    host: process.env.PG_HOST || 'localhost',
    port: +(process.env.PG_PORT || 5432),
    database: process.env.PG_DATABASE || 'tangmao',
    user: process.env.PG_USER || 'postgres',
    password: process.env.PG_PASSWORD,
  });
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: CHROME_PATH,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1360, height: 900 });
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(BASE + '/', { waitUntil: 'networkidle0', timeout: 20000 });
    await sleep(600);

    // ══ ⑥A 无回调消息自动关闭 + 显式 autoClose ══
    const auto = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const el = document.getElementById('message-modal');
      const shown = () => el.classList.contains('show');
      showMessage('T', '短消息'); // 无回调 → 默认按字数自动关(短消息 3200ms)
      await sleep(1200);
      const early = shown();
      await sleep(3200);
      const late = shown();
      showMessage('T', '显式关闭', null, 500);
      await sleep(1400);
      const quick = shown();
      return { early, late, quick };
    });
    ok('A1 无回调消息 1.2s 时仍在显示(给足阅读时间)', auto.early, JSON.stringify(auto));
    ok('A2 无回调消息 ~4.4s 后已自动关闭', !auto.late);
    ok('A3 显式 autoClose=500ms 生效', !auto.quick);

    // ══ ⑥B 固定种子随机压测(消息状态机) ══
    await page.addScriptTag({ path: path.join(__dirname, '_msg_stress_harness.js') });
    for (const seed of [20261126, 7]) {
      const r = await page.evaluate(async (s) => {
        await window.__msgStress.init(s);
        return await window.__msgStress.run(8000);
      }, seed);
      ok(
        'B 消息状态机压测 seed=' + seed + '(消息' + r.msgs + ' 关闭' + r.closes + ')',
        r.failures.length === 0,
        JSON.stringify(r.failures).slice(0, 400)
      );
    }

    // ══ ① 订单三节点进度条 ══
    const prog = await page.evaluate(() => {
      const el = document.getElementById('banner-order-status');
      const snap = (s) => {
        renderOrderStatusBadge(s);
        return { text: el.textContent, aria: el.getAttribute('aria-label') || '', hidden: el.style.display === 'none' };
      };
      menuLang = 'zh';
      const out = {
        pending: snap('pending'),
        preparing: snap('preparing'),
        completed: snap('completed'),
        cancelled: snap('cancelled'),
        gone: snap('gone'),
      };
      menuLang = 'en';
      out.en = snap('confirmed');
      menuLang = 'zh';
      renderOrderStatusBadge(null);
      return out;
    });
    ok(
      'C1 pending → 第 1/3 步已下单',
      prog.pending.aria.includes('第 1/3 步') && prog.pending.aria.includes('已下单'),
      prog.pending.aria
    );
    ok(
      'C2 preparing → 第 2/3 步制作中',
      prog.preparing.aria.includes('第 2/3 步') && prog.preparing.aria.includes('制作中'),
      prog.preparing.aria
    );
    ok(
      'C3 completed → 第 3/3 步已出餐',
      prog.completed.aria.includes('第 3/3 步') && prog.completed.aria.includes('已出餐'),
      prog.completed.aria
    );
    ok(
      'C4 cancelled → 灰标已取消',
      prog.cancelled.text.includes('已取消') && !prog.cancelled.hidden,
      prog.cancelled.text
    );
    ok('C5 gone → 隐藏', prog.gone.hidden);
    ok('C6 EN → Ordered/Cooking/Served', prog.en.aria === 'Order progress: Cooking (step 2 of 3)', prog.en.aria);

    // ══ ③ 席面「不要这道」 ══
    const rm = await page.evaluate(() => {
      const d1 = {
        id: 9001,
        name: '回归甲',
        price: 100,
        category: '热菜',
        spiciness: '不辣',
        reason: '测试',
        pool: '热菜',
        image_url: '',
        _qty: 1,
      };
      const d2 = {
        id: 9002,
        name: '回归乙',
        price: 222,
        category: '热菜',
        spiciness: '不辣',
        reason: '测试',
        pool: '热菜',
        image_url: '',
        _qty: 1,
      };
      tableSets = [
        {
          style: '家常版',
          dishes: [d1, d2],
          totalPrice: 322,
          perPerson: 161,
          overBudget: true,
          autoItems: [],
          chosenDrinkIds: [],
        },
      ];
      lastTableParams = { partySize: 2, budgetPerPerson: 150 };
      tableSwappedOut = [];
      renderTableSets();
      const box = document.getElementById('table-result-container');
      const before = box.textContent;
      // 点第一道菜的 ✕
      box.querySelectorAll('.table-remove-btn')[0].click();
      const after = box.textContent;
      const toast1 = (document.getElementById('app-toast') || {}).textContent || '';
      // 再移除剩下的唯一一道 → 应被拦截
      const btn = box.querySelector('.table-remove-btn');
      if (btn) btn.click();
      const toast2 = (document.getElementById('app-toast') || {}).textContent || '';
      const s = tableSets[0];
      return {
        before,
        after,
        toast1,
        toast2,
        left: s.dishes.map((x) => x.id),
        total: s.totalPrice,
        per: s.perPerson,
        over: s.overBudget,
        swapped: tableSwappedOut.slice(),
        finalText: box.textContent,
      };
    });
    ok(
      'D1 初始 322元/人均161元/略超预算',
      rm.before.includes('322元') && rm.before.includes('161元') && rm.before.includes('略超预算')
    );
    ok(
      'D2 移除后剩 1 道、总价 222元、人均 111元',
      rm.left.join() === '9002' && rm.total === 222 && rm.per === 111,
      JSON.stringify(rm.left) + ' ' + rm.total + '/' + rm.per
    );
    ok('D3 移除后预算回归(222<300 不再略超)', rm.over === false && !rm.finalText.includes('略超预算'));
    ok('D4 移除的菜进「曾换出」名单(可在换菜候选选回)', rm.swapped.includes(9001), JSON.stringify(rm.swapped));
    ok('D5 移除有 toast 提示', rm.toast1.includes('已移除「回归甲」'), rm.toast1);
    ok('D6 最后一道不可移除(至少保留一道)', rm.left.length === 1 && rm.toast2.includes('至少保留一道菜'), rm.toast2);

    // ══ ③b 席面「加一道」(用户需求: 既然能减一道, 也要能加一道) ══
    // 当前方案 1 道/222元, 预算 2人×150=300 → 剩余 78
    const addModal = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const box = document.getElementById('table-result-container');
      const btn = box.querySelector('.table-adddish-btn');
      if (!btn) return { opened: false };
      btn.click();
      await sleep(400);
      return {
        opened: document.getElementById('swap-modal').style.display === 'flex',
        title: document.getElementById('swap-modal-title').textContent,
        sub: document.getElementById('swap-modal-sub').textContent,
        tabs: Array.from(document.querySelectorAll('#swap-modal-tabs .swap-pool-tab')).map((b) => b.textContent),
      };
    });
    let addCandidates = 0;
    try {
      await page.waitForFunction(() => document.querySelectorAll('#swap-modal-list .swap-candidate-row').length > 0, {
        timeout: 15000,
      });
      addCandidates = await page.evaluate(() => document.querySelectorAll('#swap-modal-list .swap-candidate-row').length);
    } catch (e) {}
    ok(
      'D7 点「加一道菜」打开加菜弹窗(标题/剩余预算/无本位置标签)',
      addModal.opened &&
        addModal.title === '加一道' &&
        addModal.sub.includes('预算还剩约') &&
        !addModal.tabs.some((t) => t.includes('本位置')),
      JSON.stringify(addModal)
    );
    ok('D8 候选列表加载(排除方案已有菜)', addCandidates > 0, '候选 ' + addCandidates);
    const added = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const row = document.querySelector('#swap-modal-list .swap-candidate-row');
      const btn = row ? row.querySelector('.swap-confirm-btn') : null;
      if (!btn) return { clicked: false };
      const inId = parseInt(row.dataset.id, 10);
      const addLabel = btn.textContent.trim();
      btn.click();
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        if (tableSets[0].dishes.some((d) => d.id === inId)) break;
      }
      const s = tableSets[0];
      return {
        clicked: true,
        addLabel,
        inId,
        n: s.dishes.length,
        hasNew: s.dishes.some((d) => d.id === inId),
        total: s.totalPrice,
        toast: (document.getElementById('app-toast') || {}).textContent || '',
        modalClosed: document.getElementById('swap-modal').style.display === 'none',
        head: document.querySelector('.table-set-card .card-header').innerText.replace(/\s+/g, ' '),
      };
    });
    ok('D9 候选按钮文案为「加入」', added.addLabel === '加入', added.addLabel);
    ok(
      'D10 加入后方案 2 道/总价上调/弹窗关闭/toast',
      added.clicked &&
        added.n === 2 &&
        added.hasNew &&
        added.total > 222 &&
        added.toast.includes('已加「') &&
        added.modalClosed &&
        /共 2 道/.test(added.head),
      JSON.stringify(added)
    );

    // ══ ③c 375px 席面卡片不溢出(2026-11-30 走查截图发现: 加「✕ 不要这道」后控件组超宽, flex-end 向左溢出,
    //    价格首位被卡片 overflow:hidden 裁掉——页面级 scrollWidth 测不出, 必须直接量控件组内部) ══
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    const mob = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const d1 = { id: 9001, name: '回归甲', price: 100, category: '热菜', spiciness: '不辣', reason: '测试', pool: '热菜', image_url: '', _qty: 1 };
      const d2 = { id: 9002, name: '回归乙', price: 222, category: '热菜', spiciness: '不辣', reason: '测试', pool: '热菜', image_url: '', _qty: 1 };
      tableSets = [{ style: '家常版', dishes: [d1, d2], totalPrice: 322, perPerson: 161, overBudget: false, autoItems: [], chosenDrinkIds: [] }];
      lastTableParams = { partySize: 2, budgetPerPerson: 150 };
      // 必须先把席面结果页切出来再量: 区块不活跃时是 display:none, 所有矩形为 0, 断言会空转通过
      const prev = (document.querySelector('.section.active') || {}).id || 'home-section';
      renderTableSets();
      showSection('table-result-section');
      await sleep(400);
      const rows = Array.from(document.querySelectorAll('.tsc-controls'));
      const bad = [];
      let measured = 0;
      rows.forEach((c) => {
        const cr = c.getBoundingClientRect();
        if (cr.width === 0) return;
        measured++;
        if (c.scrollWidth > c.clientWidth + 1) bad.push('内部溢出 ' + c.scrollWidth + '>' + c.clientWidth);
        Array.from(c.children).forEach((ch) => {
          const r = ch.getBoundingClientRect();
          if (r.left < cr.left - 1 || r.right > cr.right + 1) bad.push('子元素越界 ' + ch.className);
        });
      });
      const btns = Array.from(document.querySelectorAll('.table-set-card .card-header .btn')).filter((b) => b.offsetHeight > 0);
      const tallBtn = btns.filter((b) => b.offsetHeight > 44).length; // 文字被挤成两行 → 高度异常
      showSection(prev);
      return { rows: rows.length, measured, bad, btnMeasured: btns.length, tallBtn, vw: window.innerWidth };
    });
    await page.setViewport({ width: 1360, height: 900 });
    // measured>0 且 btnMeasured>0 才说明真的量到了可见元素(防再次空转)
    ok('D11 375px 席面控件组不溢出(价格不被裁/换行不越界)', mob.measured > 0 && mob.bad.length === 0, JSON.stringify(mob));
    ok('D12 375px 套卡头按钮文字不折行', mob.btnMeasured > 0 && mob.tallBtn === 0, '按钮 ' + mob.btnMeasured + ' 异常 ' + mob.tallBtn);

    // ══ ⑤ 桌号选择器即时校验 ══
    const tp = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      openTablePicker();
      await sleep(400);
      const m = document.getElementById('table-picker-modal');
      const inp = document.getElementById('table-input');
      const btn = document.getElementById('table-input-confirm');
      const hint = document.getElementById('table-picker-hint');
      const snap = () => ({ disabled: btn.disabled, hint: hint.textContent, color: hint.style.color });
      const out = { shown: m.classList.contains('show'), initial: snap() };
      inp.value = 'ab';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      out.invalid = snap();
      inp.value = '01';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      out.valid = snap();
      closeTablePicker();
      await sleep(500);
      return out;
    });
    ok('E1 打开选桌器: 空输入确认灰置', tp.shown && tp.initial.disabled);
    ok(
      'E2 非法输入红字提示且确认保持灰置',
      tp.invalid.disabled && tp.invalid.hint.includes('不符合桌号格式') && tp.invalid.color === 'rgb(231, 76, 60)',
      JSON.stringify(tp.invalid)
    );
    ok(
      'E3 合法输入恢复基础提示且确认可点',
      !tp.valid.disabled && !tp.valid.hint.includes('不符合') && tp.valid.color === '',
      JSON.stringify(tp.valid)
    );

    ok('页面无 JS 错误', errs.length === 0, errs.join(' | ').slice(0, 300));

    // ══ ④ 服务呼叫 note: 管理端金色显示 + 已处理折叠(顺带验证折叠 id 修复) ══
    const login = await fetch(BASE + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS }),
    }).then((r) => r.json());
    const token = login.token || '';
    // 测试专用桌号先清场, 结束后整表清掉(不在管理端「今日已处理」留垃圾)
    await pool.query('DELETE FROM service_calls WHERE table_number=$1', [NOTE_TABLE]);
    const post = await fetch(BASE + '/api/service-call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableNumber: NOTE_TABLE, callType: 'other', note: NOTE_TEXT }),
    }).then((r) => r.json());

    const adminPage = await browser.newPage();
    await adminPage.setViewport({ width: 1360, height: 900 });
    const adminErrs = [];
    adminPage.on('pageerror', (e) => adminErrs.push(e.message));
    await adminPage.evaluateOnNewDocument((t) => localStorage.setItem('adminToken', t), token);
    await adminPage.goto(BASE + '/admin.html', { waitUntil: 'networkidle0', timeout: 25000 });
    ok('F0 管理端造数成功(呼叫返回 id)', !!post.id, JSON.stringify(post).slice(0, 120));
    let gold = false;
    try {
      await adminPage.waitForFunction(
        (note) => {
          const spans = Array.from(document.querySelectorAll('#service-calls-list span'));
          const sp = spans.find((x) => x.textContent.trim() === note);
          return !!sp && getComputedStyle(sp).color === 'rgb(201, 169, 110)' && sp.style.fontWeight === '600';
        },
        { timeout: 15000 },
        NOTE_TEXT
      );
      gold = true;
    } catch (e) {}
    const bannerShown = await adminPage.evaluate(() => {
      const b = document.getElementById('service-calls-banner');
      return b && b.style.display !== 'none';
    });
    ok('F1 服务呼叫横幅显示', bannerShown);
    ok('F2 note 以金色加粗渲染在管理端', gold);

    // 点「已处理」→ 今日已处理折叠区出现且可展开(修复前 #handled-calls-sec 不存在, 点击不展开)
    const fold = await adminPage.evaluate(async (note) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const spans = Array.from(document.querySelectorAll('#service-calls-list span'));
      const sp = spans.find((x) => x.textContent.trim() === note);
      if (!sp) return { click: false };
      const row = sp.closest('div');
      const btn = row && row.querySelector('button');
      if (!btn) return { click: false };
      btn.click();
      // 等重新拉取渲染
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        const sec = document.getElementById('handled-calls-sec');
        if (sec) {
          const head = sec.querySelector('.handled-calls-head');
          head.click();
          const wrap = sec.querySelector('.handled-calls-items');
          const spans2 = Array.from(sec.querySelectorAll('span'));
          const sp2 = spans2.find((x) => x.textContent.trim() === note);
          return {
            click: true,
            visible: wrap.style.display === 'block',
            noteInHandled: !!sp2,
            goldInHandled: sp2 ? getComputedStyle(sp2).color === 'rgb(201, 169, 110)' : false,
          };
        }
      }
      return { click: true, visible: false };
    }, NOTE_TEXT);
    ok('F3 点已处理后进入「今日已处理」折叠区', fold.click && fold.noteInHandled, JSON.stringify(fold));
    ok('F4 折叠区点击展开(handled-calls-sec id 修复)', fold.visible);
    ok('F5 已处理记录里 note 仍是金色', fold.goldInHandled);
    ok('管理端无 JS 错误', adminErrs.length === 0, adminErrs.join(' | ').slice(0, 300));
    await adminPage.close();

    await pool.query('DELETE FROM service_calls WHERE table_number=$1', [NOTE_TABLE]);
  } finally {
    await pool.end().catch(() => {});
    await browser.close();
  }
  const fail = R.filter((x) => !x[1]).length;
  console.log('\n结果: ' + (R.length - fail) + '/' + R.length + ' 通过' + (fail ? ' — ' + fail + ' 失败' : ''));
  process.exit(fail ? 1 : 0);
}

describe('rt7 交互批次回归', () => {
  it('六项交互优化(进度条/移除菜/即时校验/消息状态机/服务呼叫 note)', async () => {
    await main();
  });
});
