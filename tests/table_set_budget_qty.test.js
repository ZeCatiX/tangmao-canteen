// 席面预算记账口径回归(2026-11-17 用户报告): 起售菜("X个起"按个卖菜)此前服务端按 1 份记账、
// 客户端显示按 max(起售量,人数) 归一化——加量差价无人预留, 显示人均冲出所选档位
// (实证: 4人/80-89元, 家常版 13 道含核桃包+迷你肉夹馍两道起售菜, 服务端人均 83.75 → 页面显示 96)。
// 修复: 服务端 table_recommend 记账价 = 单价 × max(起售量,人数)(tableQtyOf), 选取/限价/总价全用记账价。
// 纯函数测试, 不依赖服务在线。
'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const tr = require('../table_recommend');

function mkDish(id, name, price, cat, opts = {}) {
  return {
    id, name, price, category: cat, spiciness: '不辣', tags: [], order_count: 10,
    _score: 4.0, serving: opts.serving || '', description: opts.description || '',
    allergies: {},
  };
}

// 与客户端 js/globals.js minQtyOf / js/recommendation.js tableDefaultQtyOf 完全同规则的复算
function clientStyleTotal(set, N) {
  let sum = 0;
  set.dishes.forEach((x) => {
    const m = ((x.dish.serving || '') + ' ' + (x.dish.description || '')).match(
      /(\d+)\s*[个盒杯碗瓶只块份包袋听支罐]?起/
    );
    const min = m ? Math.max(1, parseInt(m[1], 10)) : 1;
    const qty = min > 1 ? Math.min(99, Math.max(min, N)) : 1;
    sum += x.dish.price * qty;
  });
  return Math.round((sum + 12) * 100) / 100; // +米饭预留 12(3元×4人)
}

describe('起售量解析 minQtyOf', () => {
  test('X个起/X盒起 解析, 束缚型规格与非起售返回 1', () => {
    assert.equal(tr.minQtyOf({ serving: '3个起' }), 3);
    assert.equal(tr.minQtyOf({ description: '2盒起，手工现做' }), 2);
    assert.equal(tr.minQtyOf({ serving: '4个/笼' }), 1, '束缚型规格无"起"字');
    assert.equal(tr.minQtyOf({ serving: '' }), 1);
    assert.equal(tr.minQtyOf(null), 1);
    assert.equal(tr.minQtyOf({ serving: '5杯起' }), 5, '量词不限于"个"');
  });
  test('tableQtyOf: max(起售量,人数), 上限 99, 非起售恒 1', () => {
    assert.equal(tr.tableQtyOf({ serving: '3个起' }, 4), 4, '人数大于起售量按人数');
    assert.equal(tr.tableQtyOf({ serving: '6个起' }, 4), 6, '起售量大于人数按起售量');
    assert.equal(tr.tableQtyOf({ serving: '2个起' }, 1), 2);
    assert.equal(tr.tableQtyOf({ serving: '200个起' }, 4), 99, '上限 99');
    assert.equal(tr.tableQtyOf({ serving: '4个/笼' }, 4), 1);
    assert.equal(tr.tableQtyOf({ serving: '3个起' }, 0), 3, '人数缺失按起售量');
  });
});

describe('buildTableSets 起售菜记账口径', () => {
  const pools = () => ({
    signature: [mkDish(1, '招牌鱼', 78, '招牌')],
    hot: [mkDish(2, '热菜甲', 36, '传承陕菜'), mkDish(3, '热菜乙', 28, '热销菜品'), mkDish(4, '时蔬汤', 24, '田园时蔬')],
    cold: [mkDish(6, '凉菜甲', 19, '特色凉菜'), mkDish(7, '凉菜乙', 28, '特色凉菜')],
    staple: [mkDish(9, '核桃包', 5, '陕西小吃', { serving: '3个起' }), mkDish(10, '凉糕', 18, '陕西小吃')],
  });

  test('总价按席面口径(起售菜×max(起售量,人数))记账, 与客户端复算逐分一致', () => {
    const sets = tr.buildTableSets({ pools: pools(), partySize: 4, budgetPerPerson: 89, reservedExtras: 12 });
    assert.equal(sets.length, 3);
    for (const s of sets) {
      const hasBaohu = s.dishes.some((x) => x.dish.id === 9);
      if (!hasBaohu) continue;
      // 核桃包 5元×4人=20 计入总价: 总价必含 ×4 口径
      const client = clientStyleTotal(s, 4);
      assert.equal(
        s.totalPrice + 12,
        client,
        s.style + ' 服务端总价(+' + '米饭)必须等于客户端口径复算: 服务端=' + (s.totalPrice + 12) + ' 客户端=' + client
      );
    }
  });

  test('含饭人均全部落在所选档位内(核心回归: 家常版不再超预算)', () => {
    // 多组预算/人数组合扫雷——任何一套含饭人均超过档位上沿即失败
    for (const [N, bud] of [[4, 89], [4, 59], [6, 79], [3, 99], [5, 49]]) {
      const sets = tr.buildTableSets({ pools: pools(), partySize: N, budgetPerPerson: bud, reservedExtras: 3 * N });
      for (const s of sets) {
        const per = (s.totalPrice + 3 * N) / N;
        assert.ok(
          per <= bud + 0.01,
          `${N}人/${bud}元 ${s.style}: 含饭人均 ${per} 超出档位上沿 ${bud}`
        );
      }
    }
  });

  test('家常版人均不得高于宴请/打卡版(吃饱=便宜的定位不被起售菜打乱)', () => {
    const sets = tr.buildTableSets({ pools: pools(), partySize: 4, budgetPerPerson: 89, reservedExtras: 12 });
    const byKey = Object.fromEntries(sets.map((s) => [s.key, s]));
    assert.ok(
      byKey.home.perPerson <= Math.max(byKey.banquet.perPerson, byKey.checkin.perPerson) + 0.01,
      '家常版人均应≤宴请/打卡: home=' + byKey.home.perPerson + ' banquet=' + byKey.banquet.perPerson + ' checkin=' + byKey.checkin.perPerson
    );
  });
});
