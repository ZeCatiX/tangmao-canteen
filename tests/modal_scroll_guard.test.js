// 弹窗滚动条补偿防护回归(2026-11-28): BS5.3 叠窗簿记会把补偿值残留成永久窄条/滚动锁死
// (实例: 换桌「已设置」弹窗叠在桌号弹窗上, 关闭后导航 1331→1326 不回弹——用户实测)。
// 防护 = 滚动条常驻(html overflow-y scroll) + 无条件清零 body padding-right。
// 本测试静态锁定三端防护状态: 顾客端(styles.css)/管理端(admin.html 内联)必须有防护;
// 厨房端无 Bootstrap 弹窗故无需防护——若未来新增弹窗, 此断言会提醒同步加防护。
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('弹窗滚动条补偿防护(叠窗窄条/滚动锁死回归)', () => {
  it('顾客端 styles.css: 滚动条常驻 + body padding 无条件清零', () => {
    const css = read('styles.css');
    assert.match(css, /html \{ overflow-y: scroll !important; \}/, '滚动条必须强制常驻(补偿失效的前提)');
    assert.match(css, /body \{ padding-right: 0 !important; \}/, '必须无条件清零 body 的 Bootstrap 补偿');
  });

  it('顾客端 index.html: styles.css 引用带版本号(样式变更必须换版本防缓存)', () => {
    const html = read('index.html');
    assert.match(html, /styles\.css\?v=\d+[a-z0-9]*/);
  });

  it('管理端 admin.html: 同款防护内联存在(该页有 12 个 Bootstrap 弹窗)', () => {
    const html = read('admin.html');
    assert.match(html, /html \{ overflow-y: scroll; \}/);
    assert.match(html, /body \{ padding-right: 0 !important; \}/);
  });

  it('厨房端 kitchen.html: 无 Bootstrap 弹窗(无需防护; 新增弹窗须同步加防护)', () => {
    const html = read('kitchen.html');
    const n = (html.match(/class="modal/g) || []).length;
    assert.equal(n, 0, `kitchen 出现了 ${n} 个 Bootstrap 弹窗——请同步加入滚动补偿防护(见 styles.css 同名规则)`);
  });
});
