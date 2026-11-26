// 消息弹窗状态机 · 随机化压力测试(浏览器端脚本, 2026-11-26)
// 背景: showMessage 状态机与 Bootstrap Modal 的过渡时序耦合很深——show() 在淡出未完成时会被静默忽略,
// hidden 事件比内部标志复位晚约 150ms 到达(会"迟到"到下一轮显示之后)。这些缺陷只在调用恰好落进
// ~150ms 窗口时出现, 手点几乎不可能稳定复现(开发时连续三次"失败后复现不了"), 故用固定种子的随机操作序列压测。
//
// 用法(页面已加载 index.html 且脚本就绪后):
//   await window.__msgStress.init(seed);        // 复位并播种
//   const r = await window.__msgStress.run(15000); // 跑到预算用尽或首个失败
//   r.failures.length === 0 即通过; 失败时带 ops 与事件时间线
// 契约(模型据此逐条校验):
//   · 点「确定」: 当前消息有回调 → 触发(confirmOnly 也触发)
//   · 点 X / Esc : 仅普通回调消息触发; confirmOnly 不触发
//   · 显示中被后一条覆盖(未关闭): 普通回调在下一次关闭时补触发; confirmOnly 不触发
//   · 最新一条消息必须真的显示出来(没有被 Bootstrap 吞掉)
//   · 关闭后必须收到 hidden 且弹窗不再显示
(function () {
  const DELAYS = [0, 0, 0, 30, 80, 140, 200, 330, 500, 900];
  const me = document.getElementById('message-modal');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inst = () => bootstrap.Modal.getInstance(me);
  const isShown = () => me.classList.contains('show');
  const body = () => document.getElementById('modal-body').textContent;

  // 轻量时间线(仅失败时随结果返回, 用于还原)
  const TL = { ev: [], t0: 0 };
  let armed = false;
  function arm() {
    if (armed) return;
    armed = true;
    ['show', 'shown', 'hide', 'hidden'].forEach((k) => {
      me.addEventListener(k + '.bs.modal', () => {
        TL.ev.push([Math.round(performance.now() - TL.t0), k, body()]);
      });
    });
    document
      .getElementById('modal-confirm-btn')
      .addEventListener('click', () => TL.ev.push([Math.round(performance.now() - TL.t0), 'CLICK确定', body()]));
    document
      .getElementById('modal-close-btn')
      .addEventListener('click', () => TL.ev.push([Math.round(performance.now() - TL.t0), 'CLICK-X', body()]));
    const P = bootstrap.Modal.prototype;
    ['show', 'hide'].forEach((k) => {
      const orig = P[k];
      P[k] = function () {
        if (this._element && this._element.id === 'message-modal') {
          TL.ev.push([
            Math.round(performance.now() - TL.t0),
            'call ' + k + '(' + this._isShown + ',' + this._isTransitioning + ')',
            body(),
          ]);
        }
        return orig.apply(this, arguments);
      };
    });
    const origMsg = window.showMessage;
    window.showMessage = function (title, msg, cb, auto, opts) {
      const i = inst();
      TL.ev.push([
        Math.round(performance.now() - TL.t0),
        'showMessage(' +
          msg +
          (cb ? ' cb' : '') +
          (opts && opts.confirmOnly ? ' confirmOnly' : '') +
          ') [' +
          i._isShown +
          ',' +
          i._isTransitioning +
          ',' +
          me.classList.contains('show') +
          ']',
      ]);
      return origMsg.apply(this, arguments);
    };
  }

  // 事件驱动: 等到 hidden 真正触发(回调契约挂在它上面), 再留 60ms 让监听跑完。
  // 不能用内部标志判断"已关闭": 标志复位早于 hidden 约 150ms, 会跑在回调之前。
  function onceHidden(timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const h = () => {
        if (done) return;
        done = true;
        me.removeEventListener('hidden.bs.modal', h);
        setTimeout(() => resolve(true), 60);
      };
      me.addEventListener('hidden.bs.modal', h);
      setTimeout(() => {
        if (done) return;
        done = true;
        me.removeEventListener('hidden.bs.modal', h);
        resolve(false);
      }, timeoutMs);
    });
  }

  let S = null;

  async function init(seed) {
    arm();
    bootstrap.Modal.getOrCreateInstance(me, { focus: false }); // 等价于"已显示过至少一条消息"的运行时状态
    const i0 = inst();
    if (isShown() || i0._isTransitioning || i0._isShown) {
      const p = onceHidden(3000);
      i0._isTransitioning = false;
      i0.hide();
      await p;
    }
    let s = seed >>> 0;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    S = { rnd, msgs: [], cur: null, ops: [], failures: [], closeOps: 0, showOps: 0 };
    TL.ev.length = 0;
    TL.t0 = performance.now();
    await sleep(250);
  }

  function verify(ctx) {
    const bad = S.msgs.filter((m) => m.fired !== m.expected);
    if (bad.length) {
      S.failures.push({
        ctx,
        ops: S.ops.slice(-18).join(' '),
        bad: bad.map((m) => '#' + m.id + m.kind + ' exp=' + m.expected + ' got=' + m.fired),
      });
    }
  }

  async function doClose(op, ctx) {
    const m = S.cur;
    const p = onceHidden(3000);
    if (op === 'confirm') {
      document.getElementById('modal-confirm-btn').click();
      if (m.kind !== 'nocb') m.expected = 1;
    } else {
      if (m.kind === 'cb') m.expected = 1;
      if (op === 'x') document.getElementById('modal-close-btn').click();
      else
        (document.activeElement || document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );
    }
    S.closeOps++;
    S.ops.push(op[0].toUpperCase() + m.id);
    const gotHidden = await p;
    if (!gotHidden)
      S.failures.push({
        ctx: ctx + ' 关闭后 3s 内未触发 hidden',
        on: '#' + m.id + m.kind,
        ops: S.ops.slice(-18).join(' '),
      });
    else if (inst()._isShown)
      S.failures.push({ ctx: ctx + ' 关闭后弹窗仍在显示', on: '#' + m.id + m.kind, ops: S.ops.slice(-18).join(' ') });
    S.cur = null;
    await sleep(120);
    verify(ctx + ' 关闭#' + m.id + '后');
  }

  async function run(budgetMs) {
    if (!S) return 'no-init';
    const tEnd = Date.now() + budgetMs;
    while (Date.now() < tEnd && !S.failures.length) {
      const r = S.rnd();
      await sleep(DELAYS[Math.floor(S.rnd() * DELAYS.length)]);
      if (r < 0.45) {
        const kind = ['cb', 'nocb', 'confirm'][Math.floor(S.rnd() * 3)];
        const m = { id: S.msgs.length + 1, kind, msg: 'M' + (S.msgs.length + 1), fired: 0, expected: 0 };
        S.msgs.push(m);
        // 契约: 上一条"逻辑上打开着"(Bootstrap _isShown, 含淡入中)就被覆盖 → 普通回调在下次关闭时补触发
        if (S.cur && inst()._isShown && S.cur.kind === 'cb') S.cur.expected = 1;
        const fn = () => {
          m.fired++;
        };
        if (kind === 'nocb') showMessage('T', m.msg);
        else if (kind === 'confirm') showMessage('T', m.msg, fn, undefined, { confirmOnly: true });
        else showMessage('T', m.msg, fn);
        S.ops.push('S' + m.id + kind[0]);
        S.showOps++;
        S.cur = m;
      } else {
        const op = r < 0.63 ? 'confirm' : r < 0.81 ? 'x' : 'esc';
        if (!S.cur || !isShown()) {
          S.ops.push('-');
          continue;
        }
        if (body() !== S.cur.msg) {
          S.failures.push({
            ctx: '显示的不是最新消息',
            shown: body(),
            latest: S.cur.msg,
            ops: S.ops.slice(-18).join(' '),
          });
          break;
        }
        await doClose(op, 'op');
      }
    }
    if (!S.failures.length && S.cur && isShown()) {
      if (body() === S.cur.msg) await doClose('x', 'settle');
      else S.failures.push({ ctx: '收尾时显示的不是最新消息', shown: body(), latest: S.cur.msg });
    }
    return {
      msgs: S.msgs.length,
      shows: S.showOps,
      closes: S.closeOps,
      failures: S.failures,
      timeline: S.failures.length ? TL.ev : undefined,
    };
  }

  window.__msgStress = { init, run };
})();
