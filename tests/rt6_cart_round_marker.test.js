// 购物车轮次标注语义回归(第六轮归档)(2026-11-17 用户报告: 加菜进行中"← 当前轮"误标在已结算第1轮上)
// 语义修正: "当前轮"=正在攒单的轮(购物车待加菜区), 不是 lastOrderRounds 数组最后一轮;
// 加菜进行中 → 已结算轮全部转为过去轮(显示时间/降透明度), 分割线标注"待加菜 · 第N轮 · 当前轮";
// 购物车清空(刚结算完/回看) → 最后一轮恢复"当前轮", 分割线回落纯"待加菜"。
// puppeteer 真 Chrome + 合成 DOM 操作(本机输入层丢事件——交接文档十八节)。
// 本地专项: 不进 test:all(CI 无 Chrome); 跑法 node --test tests/rt6_cart_round_marker.test.js
// 纯前端合成数据(sessionStorage/localStorage 种子), 不产生真实订单, 自清场。
'use strict';
const { describe, it } = require('node:test');
const puppeteer = require('D:/食堂网页/.ai/worktrees/dev/node_modules/puppeteer');
const CHROME_PATH = require('D:/食堂网页/.ai/worktrees/dev/tests/_chrome_path');
const BASE = 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = [];
const ok = (n, c, d) => { R.push([n, c]); console.log((c ? '✓ ' : '✗ ') + n + (d ? ' — ' + d : '')); };

async function main() {
  const browser = await puppeteer.launch({ headless: 'new', executablePath: CHROME_PATH, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/', { waitUntil: 'networkidle0', timeout: 20000 });
  await sleep(700);

  // 备份真实购物车(测试后还原), 清种子
  const prevCart = await page.evaluate(() => localStorage.getItem('tm_cart') || localStorage.getItem('cart') || '[]');
  await page.evaluate(() => { sessionStorage.removeItem('lastOrderRounds'); });
  const cartKey = await page.evaluate(() => (typeof STORE_KEYS !== 'undefined' && STORE_KEYS.cart) ? STORE_KEYS.cart : 'cart');

  // 场景A: 加菜进行中(已结算第1轮 + 购物车有待加菜) → 第1轮不得标"当前轮", 分割线标下一轮
  const a = await page.evaluate((ck) => {
    sessionStorage.setItem('lastOrderRounds', JSON.stringify([
      { round: 1, label: '第1轮点餐', time: '21:00', items: [{ id: 1, name: '回归测试菜', qty: 1, price: 3 }], total: 3 }
    ]));
    saveCart([{ id: 1, name: '回归加菜', qty: 2, price: 5 }]);
    menuLang = 'zh';
    showCart();
    return {
      settledHasCur: document.getElementById('settled-list').innerHTML.indexOf('当前轮') >= 0,
      settledHasTime: document.getElementById('settled-list').innerHTML.indexOf('21:00') >= 0,
      divider: (document.querySelector('#settled-divider span') || {}).textContent || ''
    };
  }, cartKey);
  ok('A1 加菜进行中: 已结算轮不标"当前轮"', !a.settledHasCur, JSON.stringify(a));
  ok('A2 加菜进行中: 已结算轮显示时间(过去轮样式)', a.settledHasTime);
  ok('A3 分割线标注"待加菜 · 第2轮 · 当前轮"', a.divider.indexOf('第2轮') >= 0 && a.divider.indexOf('当前轮') >= 0, a.divider);

  // 场景B: 清空购物车(回看已下单轮) → 最后一轮恢复"当前轮", 分割线回落
  const b = await page.evaluate(() => {
    clearCart();
    showCart();
    return {
      settledHasCur: document.getElementById('settled-list').innerHTML.indexOf('当前轮') >= 0,
      divider: (document.querySelector('#settled-divider span') || {}).textContent || ''
    };
  });
  ok('B1 购物车清空: 最后一轮恢复"← 当前轮"', b.settledHasCur, JSON.stringify(b));
  ok('B2 分割线回落纯"待加菜"', b.divider === '待加菜', b.divider);

  // 场景C: 英文态加菜 → 分割线英文文案
  const c = await page.evaluate((ck) => {
    saveCart([{ id: 1, name: 'x', qty: 1, price: 5 }]);
    menuLang = 'en';
    renderCartLangAware();
    const t = (document.querySelector('#settled-divider span') || {}).textContent || '';
    menuLang = 'zh';
    renderCartLangAware();
    return t;
  }, cartKey);
  ok('C1 英文态分割线 "To add · Round 2 · current"', c.indexOf('Round 2') >= 0 && c.indexOf('current') >= 0, c);

  // 场景D: 总合计 = 已下单各轮 + 当前待加菜(2026-11-17 用户需求)
  const d = await page.evaluate((ck) => {
    saveCart([{ id: 1, name: '回归加菜', qty: 2, price: 5 }]); // 待加菜 10.00
    // 已结算 2 轮: 3.00 + 15.50 → 总合计应为 28.50
    sessionStorage.setItem('lastOrderRounds', JSON.stringify([
      { round: 1, label: '第1轮点餐', time: '21:00', items: [{ id: 1, name: 'a', qty: 1, price: 3 }], total: 3 },
      { round: 2, label: '第2轮加菜', time: '21:30', items: [{ id: 2, name: 'b', qty: 1, price: 15.5 }], total: 15.5 }
    ]));
    showCart();
    const zh = (document.getElementById('cart-grand-total') || {}).textContent || '';
    const zhVisible = !!document.getElementById('cart-grand-total') && document.getElementById('cart-grand-total').style.display !== 'none';
    menuLang = 'en';
    renderCartLangAware();
    const enTxt = (document.getElementById('cart-grand-total') || {}).textContent || '';
    menuLang = 'zh';
    renderCartLangAware();
    return { zh, zhVisible, enTxt };
  }, cartKey);
  ok('D1 总合计中文态 28.50(3+15.5+待加菜10)', d.zhVisible && d.zh.indexOf('28.50') >= 0 && d.zh.indexOf('总合计') >= 0, d.zh);
  ok('D2 总合计英文态 Grand total ¥28.50', d.enTxt.indexOf('Grand total') >= 0 && d.enTxt.indexOf('28.50') >= 0, d.enTxt);

  // 场景E: 无已下单轮时总合计隐藏(与合计重复不亮出)
  const e2 = await page.evaluate((ck) => {
    sessionStorage.removeItem('lastOrderRounds');
    showCart();
    return document.getElementById('cart-grand-total').style.display;
  }, cartKey);
  ok('E1 无已下单轮时总合计隐藏', e2 === 'none', 'display=' + e2);

  // 无页面 JS 错误
  ok('无页面 JS 错误', errs.length === 0, errs.join(' | ').slice(0, 200));

  // 清场: 还原购物车 + 清测试轮次
  await page.evaluate((ck, pc) => {
    localStorage.setItem(ck, pc);
    sessionStorage.removeItem('lastOrderRounds');
    if (typeof updateCartBadge === 'function') updateCartBadge();
  }, cartKey, prevCart);
  const cleaned = await page.evaluate((ck) => {
    const c = JSON.parse(localStorage.getItem(ck) || '[]');
    return c.length === 0 || !JSON.stringify(c).includes('回归加菜');
  }, cartKey);
  ok('清场完成(购物车还原+测试轮次移除)', cleaned);

  await browser.close();
  const fail = R.filter((x) => !x[1]).length;
  console.log('\n结果: ' + (R.length - fail) + '/' + R.length + ' 通过' + (fail ? ' — ' + fail + ' 失败' : ''));
  process.exit(fail ? 1 : 0);
}

describe('rt6 购物车轮次标注语义', () => {
  it('加菜进行中已结算轮不标当前轮(2026-11-17 用户报告回归)', async () => {
    await main();
  });
});
