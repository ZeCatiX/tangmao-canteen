// 页面初始化模块
document.addEventListener('DOMContentLoaded', function () {
  if (_initialized) {
    return;
  }
  _initialized = true;
  // 从localStorage恢复登录状态
  const savedUser = localStorage.getItem('currentUser');
  if (savedUser && getUserData(savedUser)) {
    currentUser = savedUser;
  }
  // 启动时按 token 实况统一认证态(登录态显示首页退出按钮/隐藏登录注册, 2026-11-11)
  if (typeof updateNavAuthState === 'function') {
    updateNavAuthState();
  }
  // 店内公告横幅 v2(2026-11-23 丰富化): 多条公告带类型角标(🆕新品/🏷️优惠/📢提示);
  // 服务端已过滤启用+未过期, 到期自动隐藏; 兼容 v1 单条响应(announcement.text)
  (function () {
    safeFetch('/api/announcement')
      .then((r) => r.json())
      .then((d) => {
        const banner = document.getElementById('announcement-banner');
        if (!banner || !d.success) return;
        const TYPE_META = {
          new: { emoji: '🆕', label: '新品上市', color: '#b8860b', bg: 'rgba(184,134,11,0.14)' },
          promo: { emoji: '🏷️', label: '限时优惠', color: '#c0392b', bg: 'rgba(192,57,43,0.14)' },
          notice: { emoji: '📢', label: '温馨提示', color: '#5a6a7a', bg: 'rgba(90,106,122,0.14)' },
        };
        let items = Array.isArray(d.items) ? d.items : null;
        if (!items) {
          // v1 兼容: 单条 → 视作 notice
          const a = d.announcement || {};
          items = a.active && a.text ? [{ text: a.text, type: 'notice' }] : [];
        }
        if (!items.length) {
          banner.style.display = 'none';
          return;
        }
        banner.innerHTML = items
          .map(function (it) {
            const meta = TYPE_META[it.type] || TYPE_META.notice;
            return (
              '<div style="padding:8px 14px;border-radius:12px;background:' +
              meta.bg +
              ';border:1px solid rgba(201,169,110,0.45);margin-bottom:6px;font-size:0.9rem;color:var(--text);">' +
              '<span style="font-weight:600;color:' +
              meta.color +
              ';margin-right:6px;">' +
              meta.emoji +
              ' ' +
              meta.label +
              '</span>' +
              esc(it.text) +
              '</div>'
            );
          })
          .join('');
        banner.style.display = 'block';
      })
      .catch(function () {});
  })();
  // 常客记忆欢迎条(2026-11-02 对标商龙VIP到店关怀): 登录回头客→光临次数+上次点过的菜+再来一单
  // 2026-11-11: 提取为全局 refreshWelcomeCard()——登录/注册成功回调也调用(此前只页面加载时拉一次, 登录后需刷新才见欢迎条)
  function refreshWelcomeCard() {
    const card = document.getElementById('welcome-back-card');
    if (!card) return;
    const token = localStorage.getItem('userToken');
    if (!token) return; // 游客不显示
    safeFetch('/api/user/visit-summary', { headers: authHeaders() })
      .then((r) => r.json())
      .then((d) => {
        if (!d.success || !d.visitCount || !d.visitCount >= 1 || !(d.lastOrderItems || []).length) return;
        document.getElementById('welcome-visit-text').textContent =
          menuLang === 'en'
            ? 'Welcome back · Visit #' + d.visitCount
            : '欢迎回来 · 第 ' + d.visitCount + ' 次光临';
        const list = document.getElementById('welcome-last-items');
        list.innerHTML = (d.lastOrderItems || [])
          .map(function (it) {
            return (
              '<div style="flex:0 0 auto;text-align:center;min-width:64px;">' +
              '<div style="width:52px;height:52px;border-radius:10px;background:rgba(201,169,110,0.15);display:flex;align-items:center;justify-content:center;overflow:hidden;margin:0 auto;">' +
              (it.image && it.image.startsWith('/')
                ? '<img src="' + esc(it.image) + '" style="width:100%;height:100%;object-fit:cover;" onerror="this.parentNode.textContent=\'🍽\'">'
                : '<span style="font-size:1.4rem;">' + esc(it.image || '🍽') + '</span>') +
              '</div>' +
              '<div style="font-size:0.72rem;color:var(--text-light);margin-top:3px;max-width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
              esc(it.name) +
              '</div></div>'
            );
          })
          .join('');
        card.style.display = 'block';
        document.getElementById('reorder-last-btn').onclick = function () {
          let skipped = 0;
          (d.lastOrderItems || []).forEach(function (it) {
            const dish = (typeof dishData !== 'undefined' ? dishData : []).find(function (x) { return x.id === it.id; });
            if (!dish || dish.is_sold_out === true || dish.is_active === false) { skipped++; return; }
            addToCart(dish, it.qty || 1);
          });
          if (skipped) {
            showMessage('部分菜品不可用', skipped + ' 道菜已售罄或下架，已自动跳过', null, 3000);
          }
          if (typeof showCart === 'function') showCart();
        };
      })
      .catch(function () {});
  }
  window.refreshWelcomeCard = refreshWelcomeCard; // 暴露全局(函数声明在 DOMContentLoaded 回调作用域内, 须手动挂载): core.js 登录/注册成功回调跨作用域调用(2026-11-11)
  refreshWelcomeCard();
  // 恢复登录态 UI：导航"我的"显示/登录入口隐藏 + 首页登录/注册按钮隐藏（此前只覆盖登录动作瞬间，刷新后按钮复活）
  if (currentUser && savedUser) {
    const pi = document.getElementById('nav-profile-item'),
      nu = document.getElementById('nav-user');
    if (pi) {
      pi.classList.remove('d-none');
    }
    if (nu) {
      nu.classList.add('d-none');
    }
    const hlb = document.getElementById('login-btn'),
      hrb = document.getElementById('register-btn');
    if (hlb) {
      hlb.classList.add('d-none');
    }
    if (hrb) {
      hrb.classList.add('d-none');
    }
  }
  showSection('home-section');
  // 恢复购物车徽标（刷新后保持显示）
  if (typeof updateCartBadge === 'function') {
    updateCartBadge();
  }
  // 恢复语言按钮文字（中英切换记忆）
  (function () {
    const t = document.getElementById('lang-toggle-text');
    if (t && typeof menuLang !== 'undefined') {
      t.textContent = menuLang === 'en' ? '中' : 'EN';
    }
  })();
  // 按存储语言应用 UI 骨架（导航/首页按钮/页头）——刷新后英文模式不回退中文
  if (typeof applyUiLang === 'function') {
    applyUiLang();
  }
  // 动态渲染补翻译：任何 DOM 更新(菜单重绘/购物车/弹窗)后 en 模式自动补翻，防自触发
  // 品牌启动动画「数据长成唐猫」：每会话首访播放一次(纯图形中英通用); reduced-motion 用户与已播会话跳过; 点击任意处跳过
  (function () {
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || sessionStorage.getItem('logoIntroShown') || typeof TangCatIntro === 'undefined') {
      return;
    }
    const ov = document.getElementById('logo-intro-overlay'),
      stage = document.getElementById('logo-intro-stage');
    if (!ov || !stage) {
      return;
    }
    sessionStorage.setItem('logoIntroShown', '1');
    ov.style.display = 'flex';
    let done = false;
    function close() {
      if (done) {
        return;
      }
      done = true;
      TangCatIntro.stop();
      ov.style.transition = 'opacity .5s';
      ov.style.opacity = '0';
      setTimeout(function () {
        ov.style.display = 'none';
      }, 520);
    }
    // 跳过加固(2026-11-02 压测发现遮罩可卡死): 捕获阶段接click+pointerdown(动画canvas吞事件也不怕),
    // 外加8秒硬兜底——动画进度走rAF累加, 合成/后台环境rAF极慢时onDone迟迟不来, 用户会被困在启动画面
    ov.addEventListener('click', close, true);
    ov.addEventListener('pointerdown', close, true);
    setTimeout(close, 8000);
    TangCatIntro.play(stage, {
      duration: 4200,
      onDone: function () {
        setTimeout(close, 900);
      },
    });
  })();
  // 区块切换兜底：切页后延迟补翻一次(部分 section 的动态渲染不触发 childList)
  if (typeof showSection === 'function' && typeof applyUiLangGuarded === 'function') {
    const _origShowSection = showSection;
    showSection = function () {
      const r = _origShowSection.apply(this, arguments);
      if (menuLang === 'en') {
        setTimeout(applyUiLangGuarded, 120);
      }
      return r;
    };
  }
  if (
    typeof MutationObserver === 'function' &&
    typeof applyUiLangGuarded === 'function' &&
    typeof menuLang !== 'undefined'
  ) {
    new MutationObserver(function () {
      if (menuLang === 'en') {
        applyUiLangGuarded();
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  // 暗黑模式：检测系统偏好 + 用户手动切换
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches;
  const savedDark = localStorage.getItem('darkMode');
  // 优先级：localStorage保存的偏好 > 系统偏好
  const shouldBeDark = savedDark !== null ? savedDark === 'true' : prefersDark;
  if (shouldBeDark) {
    document.documentElement.classList.add('dark-mode');
    const tb = document.getElementById('dark-mode-toggle');
    if (tb) {
      const ic = tb.querySelector('i');
      if (ic) {
        ic.className = 'bi bi-sun';
      }
    }
  }
  // 从API加载菜品数据（弱网兜底：先用本地缓存立即渲染菜单，成功后覆盖并更新缓存——断网/慢网下菜单仍可浏览）
  let hasCache = false;
  try {
    const cached = localStorage.getItem('dishDataCache');
    if (cached) {
      const arr = JSON.parse(cached);
      if (Array.isArray(arr) && arr.length) {
        dishData = filterVisibleDishes(arr);
        hasCache = true;
        renderMenuTable();
      }
    }
  } catch (e) {}
  Promise.race([safeFetch('/api/dishes'), new Promise((_, r) => setTimeout(() => r(new Error('超时')), 10000))])
    .then((r) => r.json())
    .then((d) => {
      if (d.success && d.dishes.length) {
        // 顾客端只显示上架菜(is_active !== false)；下架菜不进菜单/推荐池/购物车
        dishData = filterVisibleDishes(d.dishes);
        try {
          localStorage.setItem('dishDataCache', JSON.stringify(dishData));
        } catch (e) {}
        renderMenuTable(); // 数据就绪后立即渲染，避免竞态空表格
      }
    })
    .catch((e) => {
      console.warn('菜品数据加载超时/失败', e);
      if (hasCache) {
        console.warn('使用本地缓存菜单（弱网模式）');
        return;
      }
      const tb = document.getElementById('dataset-table-body');
      if (tb) {
        tb.innerHTML =
          '<tr><td colspan="8" style="text-align:center;padding:24px;color:#c0392b;">菜品数据加载失败，<a href="#" id="retry-load-dishes" style="color:#27ae60;font-weight:600;">点击重试</a></td></tr>';
      }
      const rb = document.getElementById('retry-load-dishes');
      if (rb) {
        rb.addEventListener('click', function (ev) {
          ev.preventDefault();
          location.reload();
        });
      }
    });
  setTimeout(
    () =>
      checkApiAvailability().then((a) => {
        // ML 状态仅用于开发调试,生产环境不输出到控制台
      }),
    100
  );
  const $ = (id) => document.getElementById(id);
  const click = (id, fn) => {
    const el = $(id);
    if (el) {
      el.addEventListener('click', fn);
    }
  };
  const submit = (id, fn) => {
    const el = $(id);
    if (el) {
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        fn();
      });
    }
  };
  // 桌号同步: 偏好页输入实时存localStorage
  const prefTable = $('pref-table-number');
  if (prefTable) {
    const saved = ssGet('tableNumber');
    if (saved) {
      prefTable.value = saved;
    }
    prefTable.addEventListener('input', () => syncTableNumber(prefTable));
  }
  // 购物车桌号自动填
  const cartTable = $('cart-table-number');
  if (cartTable) {
    const saved = ssGet('tableNumber');
    if (saved) {
      cartTable.value = saved;
    }
    cartTable.addEventListener('input', () => syncTableNumber(cartTable));
  }
  // 分类Tab切换
  // 分类快捷按钮（事件委托：按钮由 buildCategoryUI 动态生成）
  (function () {
    const wrap = document.getElementById('category-tabs');
    if (!wrap) {
      return;
    }
    wrap.addEventListener('click', (e) => {
      const tab = e.target.closest('.cat-tab');
      if (!tab) {
        return;
      }
      wrap.querySelectorAll('.cat-tab').forEach((t) => {
        const on = t === tab;
        t.classList.toggle('active', on);
        t.style.background = on ? 'var(--primary)' : 'transparent';
        t.style.color = on ? '#fff' : 'var(--text)';
        t.style.border = on ? 'none' : '1px solid var(--gold-light)';
      });
      const catSel = document.getElementById('menu-filter-cat');
      if (catSel) {
        catSel.value = tab.dataset.cat || '';
        catSel.dispatchEvent(new Event('change'));
      }
    });
  })();
  // 全部菜单页滚动时保存位置
  window.addEventListener('scroll', () => {
    if (document.getElementById('dataset-section')?.classList.contains('active')) {
      sessionStorage.setItem('datasetScrollY', window.scrollY);
    }
  });

  // ═══════════════ 页面切换与弹窗 ═══════════════
  click('nav-home', (e) => {
    e.preventDefault();
    showSection('home-section');
  });
  click('nav-about', (e) => {
    e.preventDefault();
    showSection('about-section');
  });
  click('nav-dataset', (e) => {
    e.preventDefault();
    showDataset();
  });
  click('nav-privacy', (e) => {
    e.preventDefault();
    showSection('privacy-section');
  });
  // 搜索和筛选事件绑定
  ['menu-search', 'menu-filter-cat', 'menu-filter-spice', 'menu-filter-price', 'menu-sort'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) {
      return;
    }
    el.addEventListener('change', renderMenuTable);
    if (id === 'menu-search') {
      el.addEventListener('input', renderMenuTable);
    }
  });
  const resetBtn = document.getElementById('menu-reset-filter');
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      // 重置所有筛选条件
      const ids = ['menu-search', 'menu-filter-cat', 'menu-filter-spice', 'menu-filter-price', 'menu-sort'];
      ids.forEach((id) => {
        const e = document.getElementById(id);
        if (e) {
          e.value = '';
        }
      });
      // 如果菜品数据为空，重新加载
      if (!dishData || !dishData.length) {
        safeFetch('/api/dishes')
          .then((r) => r.json())
          .then((d) => {
            if (d.success && d.dishes.length) {
              dishData = filterVisibleDishes(d.dishes);
              renderMenuTable();
              showToast(typeof L === 'function' ? L('筛选条件已重置', 'Filters reset') : '筛选条件已重置');
            }
          })
          .catch(() => showMessage('提示', '数据加载失败，请刷新页面'));
        return;
      }
      renderMenuTable();
      showToast(typeof L === 'function' ? L('筛选条件已重置', 'Filters reset') : '筛选条件已重置');
    });
  }
  click('nav-user', (e) => {
    e.preventDefault();
    showSection('login-section');
  });
  click('nav-profile', (e) => {
    e.preventDefault();
    showProfile();
  });
  click('login-btn', () => showSection('login-section'));
  click('register-btn', () => showSection('register-section'));
  click('goto-register', (e) => {
    e.preventDefault();
    showSection('register-section');
  });
  click('goto-login', (e) => {
    e.preventDefault();
    showSection('login-section');
  });
  click('guest-btn', () => {
    if (!currentUser) {
      currentUser = 'guest';
    }
    if (!ssGet('lockedTable')) {
      openTablePicker('menu');
      return;
    }
    showDataset();
  });
  click('ai-recommend-btn', () => {
    if (!ssGet('lockedTable')) {
      openTablePicker('ai');
      return;
    }
    openAIRecommend();
  });
  click('ai-table-btn', () => {
    if (!currentUser) {
      currentUser = 'guest';
    }
    // 席面补菜是"加菜语境"专属入口——普通入口进来要复位, 避免残留补菜标记
    ssRemove('supplementTable');
    const sb = document.getElementById('supplement-banner');
    if (sb) {
      sb.classList.add('d-none');
    }
    if (!ssGet('lockedTable')) {
      openTablePicker('table');
      return;
    }
    prefillTableBuilder();
    showSection('table-builder-section');
  });
  submit('table-builder-form', submitTableBuilder);
  click('table-builder-back-btn', () => showSection('home-section'));
  click('table-restart-btn', () => {
    prefillTableBuilder();
    showSection('table-builder-section');
  });
  click('table-result-home-btn', () => showSection('home-section'));
  // 一桌菜结果页按钮（事件委托，卡片由 renderTableSets 动态生成）
  document.addEventListener('click', function (e) {
    const swap = e.target.closest('.table-swap-btn');
    if (swap) {
      // 2026-11-18: 单击盲换 → 弹窗列同位置候选, 顾客自选(候选内含曾换出的菜, 可选回)
      openSwapModal(parseInt(swap.dataset.set), parseInt(swap.dataset.id), swap.dataset.pool);
      return;
    }
    const addone = e.target.closest('.table-addone-btn');
    if (addone) {
      addTableDishToCart(parseInt(addone.dataset.set), parseInt(addone.dataset.id));
      return;
    }
    const addall = e.target.closest('.table-addall-btn');
    if (addall) {
      addTableSetToCart(parseInt(addall.dataset.set));
      return;
    }
    const riceMinus = e.target.closest('.table-rice-minus');
    if (riceMinus) {
      const si = parseInt(riceMinus.dataset.set);
      const it = tableSets[si] && tableSets[si].autoItems && tableSets[si].autoItems[0];
      if (it) {
        setTableRiceQty(si, it.qty - 1);
      }
      return;
    }
    const ricePlus = e.target.closest('.table-rice-plus');
    if (ricePlus) {
      const si = parseInt(ricePlus.dataset.set);
      const it = tableSets[si] && tableSets[si].autoItems && tableSets[si].autoItems[0];
      if (it) {
        setTableRiceQty(si, it.qty + 1);
      }
      return;
    }
    // 席面「不要这道」(2026-11-26): 从方案移除, 可在其他菜的「换」里选回
    const tRemove = e.target.closest('.table-remove-btn');
    if (tRemove) {
      removeTableDish(parseInt(tRemove.dataset.set), parseInt(tRemove.dataset.id));
      return;
    }
    // 席面「加一道」(2026-11-26): 复用换菜弹窗的候选列表, 选中并入本套方案
    const tAddDish = e.target.closest('.table-adddish-btn');
    if (tAddDish) {
      openSwapModal(parseInt(tAddDish.dataset.set), null, 'hot', 'add');
      return;
    }
    // 席面菜品数量步进器：− 不低于最小起售量，＋ 自由加，总价/人均实时重算
    const qMinus = e.target.closest('.table-qty-minus');
    if (qMinus) {
      changeTableDishQty(parseInt(qMinus.dataset.set), parseInt(qMinus.dataset.id), -1);
      return;
    }
    const qPlus = e.target.closest('.table-qty-plus');
    if (qPlus) {
      changeTableDishQty(parseInt(qPlus.dataset.set), parseInt(qPlus.dataset.id), 1);
      return;
    }
    // 席面已选饮品步进：改购物车实时数量（减到 0 整项取消）
    const dMinus = e.target.closest('.table-drink-minus');
    if (dMinus) {
      changeTableDrinkQty(parseInt(dMinus.dataset.id), -1);
      return;
    }
    const dPlus = e.target.closest('.table-drink-plus');
    if (dPlus) {
      changeTableDrinkQty(parseInt(dPlus.dataset.id), 1);
      return;
    }
    const share = e.target.closest('.table-share-btn');
    if (share) {
      shareTableSetImage(parseInt(share.dataset.set), share);
      return;
    }
    const drinks = e.target.closest('.table-drinks-btn');
    if (drinks) {
      // 2026-11-19: 跳转菜单页改为弹窗直选(选完即回, 免页面往返)
      openDrinksModal(parseInt(drinks.dataset.set));
      return;
    }
  });
  const tanone = $('table-allergy-none'),
    taboxes = document.querySelectorAll('input[name="table-allergy"]');
  if (tanone) {
    tanone.addEventListener('change', function () {
      taboxes.forEach((cb) => {
        cb.checked = false;
        cb.disabled = this.checked;
      });
      if (!this.checked) {
        taboxes.forEach((cb) => (cb.disabled = false));
      }
    });
    taboxes.forEach((cb) =>
      cb.addEventListener('change', function () {
        if (this.checked) {
          tanone.checked = false;
          tanone.disabled = false;
        }
      })
    );
  }
  click('continue-btn', () => {
    if (currentUser && currentUser !== 'guest') {
      const u = getUserData(currentUser);
      if (u && u.preferences) {
        loadUserPreferences(u.preferences);
      }
    }
    showSection('preference-section');
  });
  // 登录页"先不登录": 有来路页(因收藏/个人中心等被送来登录)就回去, 否则回首页
  click('back-to-home', () => {
    if (typeof cancelPendingLogin === 'function') {
      cancelPendingLogin();
    } else {
      showSection('home-section');
    }
  });
  click('back-to-home-from-register', () => showSection('home-section'));
  click('back-from-about', () => showSection('home-section'));
  click('back-from-dataset', () => showSection('home-section'));
  click('back-from-privacy', () => showSection('home-section'));
  click('privacy-link', (e) => {
    e.preventDefault();
    showSection('privacy-section');
  });
  submit('login-form', login);
  submit('register-form', register);
  const an = $('allergy-none'),
    ac = document.querySelectorAll('input[name="allergy"]');
  if (an) {
    an.addEventListener('change', function () {
      ac.forEach((cb) => {
        cb.checked = false;
        cb.disabled = this.checked;
      });
      if (!this.checked) {
        ac.forEach((cb) => (cb.disabled = false));
      }
    });
    ac.forEach((cb) =>
      cb.addEventListener('change', function () {
        if (this.checked) {
          an.checked = false;
          an.disabled = false;
        }
      })
    );
    // 初始化时同步禁用状态（allergy-none 默认 checked 时应禁用其他选项）
    if (an.checked) {
      ac.forEach((cb) => {
        cb.disabled = true;
      });
    }
  }
  submit('preference-form', submitPreference);
  // 2026-09-17: 过敏源联动——勾「无」清空并禁用其他;勾任一具体项自动取消「无」(互斥多选)
  (function () {
    const an = $('allergy-none');
    if (!an) {
      return;
    }
    const others = ['allergy-seafood', 'allergy-peanut', 'allergy-egg', 'allergy-soy', 'allergy-gluten'];
    const sync = () => {
      const off = an.checked;
      others.forEach((id) => {
        const el = $(id);
        if (el) {
          el.disabled = off;
          if (off) {
            el.checked = false;
          }
        }
      });
    };
    an.addEventListener('change', sync);
    others.forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener('change', () => {
          if (el.checked && an.checked) {
            an.checked = false;
            sync();
          }
        });
      }
    });
    sync();
  })();
  // 2026-09-17: 偏好完整度仪表盘——5 维 select 变化时实时重算
  (function () {
    ['spiciness', 'saltiness', 'sweetness', 'price', 'calorie'].forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener('change', () => {
          if (typeof renderPrefCompleteness === 'function') {
            renderPrefCompleteness();
          }
        });
      }
    });
  })();
  click('view-profile-btn', showProfile);
  click('back-from-profile', () => showSection('preference-section'));
  click('cancel-favorite-btn', cancelFavorite);
  click('cancel-blacklist-btn', cancelBlacklist);
  click('delete-account-btn', deleteAccount);
  click('profile-logout-btn', logout);
  // 服务呼叫(2026-11-12): 锁桌后显示呼叫行; 点击通知服务员(60s 冷却由服务端+前端 disabled 双保险)
  const svcBtn = document.getElementById('service-call-btn');
  const svcType = document.getElementById('service-call-type');
  const svcNote = document.getElementById('service-call-note');
  // 补充说明(2026-11-26): 仅"其他服务"显示输入框, 让服务员知道具体要做什么(选填)
  if (svcType && svcNote) {
    const syncNoteVis = function () {
      svcNote.style.display = svcType.value === 'other' ? 'block' : 'none';
    };
    svcType.addEventListener('change', syncNoteVis);
    syncNoteVis();
  }
  if (svcBtn) {
    svcBtn.addEventListener('click', function () {
      if (svcBtn.disabled) return;
      const lt = sessionStorage.getItem('lockedTable');
      if (!lt) { showToast('请先选择桌号'); return; }
      const callType = svcType ? svcType.value : 'other';
      const note = callType === 'other' && svcNote ? svcNote.value.trim().slice(0, 30) : '';
      svcBtn.disabled = true;
      safeFetch('/api/service-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableNumber: lt, callType: callType, note: note }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.success) {
            svcBtn.textContent = d.duplicate ? '✓ 已通知，稍候' : '✓ 已通知服务员' + (note ? '：' + note : '');
            if (svcNote) svcNote.value = '';
            // 按钮文案已反馈结果, 再弹模态是重复打断 → 改 toast
            showToast(d.duplicate ? '该桌已呼叫过，服务员稍后到' : '已通知服务员，会尽快到 ' + lt + ' 号桌');
          } else {
            svcBtn.disabled = false;
            showMessage('呼叫失败', d.error || '请稍后重试');
          }
        })
        .catch(() => { svcBtn.disabled = false; showMessage('网络错误', '请稍后重试'); });
    });
  }
  // 呼叫行显隐随锁桌变化(轻量 2s 轮询, 仅读 sessionStorage 无网络)
  setInterval(function () {
    const row = document.getElementById('service-call-row');
    if (!row) return;
    row.style.display = sessionStorage.getItem('lockedTable') ? 'block' : 'none';
  }, 2000);
  // 呼叫状态回显(2026-11-19 C): 30s 轮询本桌最近呼叫进度——已通知→服务员已收到→已处理;
  // 仅在用户点过呼叫(按钮禁用态)后才查询, 避免无谓请求; 已处理时行内提示更新
  setInterval(function () {
    const row = document.getElementById('service-call-row');
    const btn = document.getElementById('service-call-btn');
    const lt = sessionStorage.getItem('lockedTable');
    if (!row || !btn || row.style.display === 'none' || !lt) return;
    // 只在用户已呼叫过(按钮禁用)时轮询
    if (!btn.disabled) return;
    if (typeof safeFetch !== 'function') return;
    safeFetch('/api/service-call/status?table=' + encodeURIComponent(lt))
      .then((r) => r.json())
      .then((d) => {
        if (!d.success) return;
        if (d.status === 'handled') {
          // 服务员已处理 → 恢复可呼叫(2026-11-26 修复: 此前按钮禁用后永不恢复, 先叫"加水"的桌
          // 之后想叫"结账"在本页面点不动, 只能刷新页面)。文案保留"已处理"作为回显, 同时提示可再次呼叫
          btn.disabled = false;
          btn.textContent = '✓ 服务员已处理 · 可再次呼叫';
        } else if (d.status === 'none') {
          btn.disabled = false;
          btn.textContent = '🔔 呼叫服务员';
        } else if (d.status === 'open') {
          if (!/已通知|已处理/.test(btn.textContent)) {
            btn.textContent = '⏳ 服务员已收到';
          }
        }
      })
      .catch(function () {});
  }, 30000);
  click('logout-home-btn', logout); // 首页退出登录按钮(2026-11-11 认证态双向化新增)
  click('back-to-preference', () => showSection('preference-section'));
  // 模态框隐藏前移出焦点：焦点留在弹窗内时隐藏会触发 aria-hidden 无障碍警告(Blocked aria-hidden)
  // Bootstrap 5 的 hide.bs.modal 事件会冒泡,document 级监听一次覆盖全站所有弹窗(提示框/选桌号/账单等)
  document.addEventListener('hide.bs.modal', (e) => {
    const modal = e.target;
    if (modal && modal.classList && modal.classList.contains('modal')) {
      const ae = document.activeElement;
      if (ae && modal.contains(ae)) {
        ae.blur();
      }
    }
  });
  // 注:#goto-drinks-btn 在 recommendation-result 内,由 displayRecommendations 事件委托处理(js/recommendation.js)
  click('logout-btn', logout);
  click('back-to-recommendations', () => showSection(ratingReturnTo || 'recommendation-section'));
  click('new-recommendation', () => {
    resetRecommendation();
    [
      'lastOrderId',
      'lastOrderTable',
      'lastOrderItems',
      'lastOrderRounds',
      'lockedTable',
      'lastOrderAI',
      'lastOrderStats',
      'supplementTable',
      'tableNumber',
      'sideOrder',
      'orderBackup',
    ].forEach((k) => ssRemove(k));
    ssRemovePrefix('giftReceipt_');
    updateTableStatusCard();
    showSection('preference-section');
  });
  click('end-logout', () => {
    resetRecommendation();
    [
      'lastOrderId',
      'lastOrderTable',
      'lastOrderItems',
      'lastOrderRounds',
      'lockedTable',
      'lastOrderAI',
      'lastOrderStats',
      'tableNumber',
      'sideOrder',
      'orderBackup',
    ].forEach((k) => ssRemove(k));
    ssRemovePrefix('giftReceipt_');
    updateTableStatusCard();
    showSection('home-section');
  });
  // ─── 加菜面板（桌号锁定，全面板内操作，无原生弹窗依赖）───
  function showAddonView(v) {
    ['main', 'move', 'other', 'pick'].forEach((x) => {
      const el = document.getElementById(x === 'main' ? 'addon-main' : 'addon-view-' + x);
      if (el) {
        el.style.display = x === v ? (x === 'main' ? '' : 'block') : 'none';
      }
    });
    const pending = ssGet('sidePendingTable');
    const curTable = ssGet('lockedTable') || ssGet('lastOrderTable') || '-';
    const pt = document.getElementById('addon-pick-table');
    if (pt) {
      pt.textContent = v === 'pick' && pending ? pending : curTable;
    }
    // 表头实时同步（给别桌切换/挪桌后返回主视图不再显示旧订单）
    const at = document.getElementById('addon-table');
    if (at) {
      at.textContent = curTable;
    }
    const ao = document.getElementById('addon-order');
    if (ao) {
      ao.textContent = '#' + (ssGet('lastOrderId') || '-');
    }
  }
  // 给别桌：确认时只暂存待切桌号，等用户真正开始点菜（AI推荐/浏览菜单）才切换状态——返回即取消
  function applySideOrderSwitch() {
    const pending = ssGet('sidePendingTable');
    if (!pending) {
      return;
    }
    ssRemove('sidePendingTable');
    ['lastOrderId', 'lastOrderItems', 'lastOrderRounds', 'lastOrderAI', 'lastOrderStats'].forEach((k) => ssRemove(k));
    ssSet('lastOrderTable', pending);
    ssSet('lockedTable', pending);
  }
  function openAddonPanel() {
    const m = document.getElementById('addon-modal');
    if (!m) {
      return;
    }
    // 清理未完成的「给别桌」暂存（关弹窗后重开 = 取消该操作）
    if (ssGet('sidePendingTable')) {
      ssRemove('sidePendingTable');
      if (ssGet('orderBackup')) {
        ssRemove('orderBackup');
        ssRemove('sideOrder');
      }
    }
    const t = ssGet('lockedTable') || ssGet('lastOrderTable') || '-';
    const at = document.getElementById('addon-table');
    if (at) {
      at.textContent = t;
    }
    const ao = document.getElementById('addon-order');
    if (ao) {
      ao.textContent = '#' + (ssGet('lastOrderId') || '-');
    }
    showAddonView('main');
    m.inert = false;
    m.removeAttribute('aria-hidden');
    bootstrap.Modal.getOrCreateInstance(m).show();
  }
  function closeAddonPanel() {
    const m = document.getElementById('addon-modal');
    if (!m) {
      return;
    }
    const inst = bootstrap.Modal.getInstance(m);
    if (inst) {
      try {
        inst.hide();
      } catch (e) {}
    }
    // 兜底：fade 过渡卡 _isTransitioning 时 hide 被静默忽略（同 message-modal 的坑）
    setTimeout(() => {
      if (m.classList.contains('show')) {
        const mm = bootstrap.Modal.getInstance(m);
        if (mm) {
          mm._isTransitioning = false;
          try {
            mm.hide();
          } catch (e) {}
        }
      }
    }, 400);
  }
  click('end-add-more', () => openAddonPanel());
  // 本桌加菜 → 选菜方式（桌号已锁定）
  click('addon-do-add', () => showAddonView('pick'));
  // 席面补菜(2026-11-23): 按本桌已点生成加菜方案——避开已点可切换; 进入补菜模式的席面生成页
  click('addon-do-feast', () => {
    const lt = ssGet('lockedTable') || ssGet('lastOrderTable');
    if (!lt) {
      showToast('请先选择桌号');
      return;
    }
    ssSet('supplementTable', lt);
    closeAddonPanel();
    showSection('table-builder-section');
    const sb = document.getElementById('supplement-banner');
    if (sb) {
      document.getElementById('supplement-table-no').textContent = lt;
      sb.classList.remove('d-none');
    }
    const cb = document.getElementById('supplement-avoid');
    if (cb) cb.checked = true;
    if (typeof prefillTableBuilder === 'function') prefillTableBuilder();
  });
  // 挪桌（面板内输入，无 prompt）
  // 挪桌 → 复用选桌器（有进行中订单自动改单，无订单只改锁定）
  click('addon-do-move', () => {
    closeAddonPanel();
    openTablePicker();
  });
  // 给别桌加菜（面板内输入，无 prompt）→ 切换新桌新订单 → 选菜方式
  click('addon-do-other', () => showAddonView('other'));
  click('addon-other-confirm', () => {
    const inp = document.getElementById('addon-other-input');
    const to = normTableNo(inp ? inp.value : '');
    if (!to) {
      showToast('桌号格式不对（请输入 1-2 位数字）');
      return;
    }
    const cur = ssGet('lockedTable') || ssGet('lastOrderTable') || '';
    if (to === cur) {
      showToast('这就是当前桌号——本桌加菜请选「本桌加菜」');
      return;
    }
    // 备份本桌订单状态（给别桌=临时离开，该桌订单提交后自动恢复本桌）
    if (ssGet('lastOrderId')) {
      const backup = {
        lastOrderId: ssGet('lastOrderId'),
        lastOrderTable: ssGet('lastOrderTable'),
        lastOrderItems: ssGet('lastOrderItems'),
        lastOrderRounds: ssGet('lastOrderRounds'),
        lastOrderAI: ssGet('lastOrderAI'),
        lastOrderStats: ssGet('lastOrderStats'),
        lockedTable: ssGet('lockedTable'),
      };
      ssSet('orderBackup', JSON.stringify(backup));
      ssSet('sideOrder', '1');
    }
    // 只暂存待切桌号，真正开始点菜（AI推荐/浏览菜单）时才切换——点「返回」= 取消给别桌
    ssSet('sidePendingTable', to);
    showAddonView('pick');
  });
  click('addon-ai', () => {
    applySideOrderSwitch();
    closeAddonPanel();
    resetRecommendation();
    showSection('preference-section');
  });
  click('addon-menu', () => {
    applySideOrderSwitch();
    closeAddonPanel();
    showDataset();
  });
  click('addon-back-1', () => showAddonView('main'));
  click('addon-back-2', () => showAddonView('main'));
  click('addon-back-3', () => {
    // 从「给别桌」的选菜视图返回 = 取消给别桌，恢复本桌
    if (ssGet('sidePendingTable')) {
      ssRemove('sidePendingTable');
      if (ssGet('orderBackup')) {
        ssRemove('orderBackup');
        ssRemove('sideOrder');
      }
    }
    showAddonView('main');
  });
  // 「查看订单」：从 localStorage 重建点餐完成界面（跳走/刷新后随时可回）
  click('banner-view-order', () => rebuildEndView());
  // rebuildEndView 已提升为顶层函数（checkoutCart 的别桌恢复也需调用）
  // 购物车事件绑定
  click('nav-cart', (e) => {
    e.preventDefault();
    showCart();
  });
  click('cart-close-btn', () => {
    const prev = window._prevSection || 'home-section';
    // 在 showSection 之前保存滚动位置（showSection 会重置）
    const scrollY = window.scrollY;
    showSection(prev, true);
    // 全部菜单页: 恢复滚动位置 + 重新渲染卡片(清空后按钮回归"加入")
    if (prev === 'dataset-section') {
      renderMenuTable();
      const sy = parseInt(sessionStorage.getItem('datasetScrollY') || '0');
      window.scrollTo(0, sy);
    }
    // 推荐页: 整体刷新加购按钮（与购物车同步，清空后恢复"加入"）
    if (prev === 'recommendation-section') {
      const ids = [...document.querySelectorAll('#recommendation-result [data-recipe-cart]')].map((el) =>
        parseInt(el.dataset.recipeCart)
      );
      ids.forEach((id) => refreshRecipeCartBtn(id));
      const riceBtn = document.getElementById('add-rice-btn');
      if (riceBtn) {
        const rc = getCart().find((c) => c.id === parseInt(riceBtn.dataset.id));
        if (!rc) {
          riceBtn.innerHTML = '<i class="bi bi-plus-circle me-1"></i>加一碗米饭';
        }
      }
    }
  });
  click('cart-clear-btn', () => {
    clearCart();
    showCart();
  });
  click('cart-checkout-btn', () => {
    checkoutCart();
  });
  // 购物车数量修改事件委托
  document.addEventListener('click', function (e) {
    const target = e.target.closest('.cart-qty-plus,.cart-qty-minus,.cart-remove-btn,.add-to-cart-btn');
    if (!target) {
      return;
    }
    const id = parseInt(target.dataset.id);
    if (target.classList.contains('add-to-cart-btn')) {
      const dish = dishData.find((d) => d.id === id);
      if (dish) {
        // 点餐时备注(2026-11-12): 详情层备注框随加购带入(菜卡直接加购无备注框, 取值为空串)
        const detailNote = target.closest('#dish-detail-modal')?.querySelector('.dish-detail-note');
        const noteVal = detailNote ? String(detailNote.value || '').trim().slice(0, 30) : '';
        addToCart(dish, 1, noteVal);
        if (document.getElementById('dataset-section')?.classList.contains('active') && !refreshMenuCardCtrl(id)) {
          renderMenuTable();
        }
      } else {
        showToast('菜品数据未加载');
      }
      if (target.closest('#recommendation-result')) {
        refreshRecipeCartBtn(id);
      }
      return;
    }
    if (target.classList.contains('cart-qty-plus')) {
      const cart = getCart();
      const x = cart.find((c) => c.id === id);
      if (x) {
        updateCartQty(id, (x.qty || 1) + 1);
      }
      if (document.getElementById('dataset-section')?.classList.contains('active') && !refreshMenuCardCtrl(id)) {
        renderMenuTable();
      } else if (document.getElementById('cart-section')?.classList.contains('active')) {
        showCart();
      }
      refreshRecipeCartBtn(id);
    } else if (target.classList.contains('cart-qty-minus')) {
      const cart = getCart();
      const x = cart.find((c) => c.id === id);
      if (x) {
        const nq = (x.qty || 1) - 1;
        const dish = dishData.find((d) => d.id === id);
        const min = minQtyOf(dish || {});
        if (nq >= min) {
          updateCartQty(id, nq);
        } else {
          removeFromCart(id);
          showMessage('已移除', '「' + (x.name || '菜品') + '」已从购物车移除', null, 2000);
        }
      }
      if (document.getElementById('dataset-section')?.classList.contains('active') && !refreshMenuCardCtrl(id)) {
        renderMenuTable();
      } else if (document.getElementById('cart-section')?.classList.contains('active')) {
        showCart();
      }
      refreshRecipeCartBtn(id);
    } else if (target.classList.contains('cart-remove-btn')) {
      removeFromCart(id);
      showCart();
    }
  });
  // 购物车数量输入变更
  document.addEventListener('change', function (e) {
    if (!e.target.classList.contains('cart-qty-input')) {
      return;
    }
    const id = parseInt(e.target.dataset.id);
    const val = parseInt(e.target.value);
    if (!isNaN(val) && val > 0) {
      updateCartQty(id, val);
    } else {
      updateCartQty(id, 1);
    }
    showCart();
  });
  // 菜品要求备注：input+change 双事件实时写车（change 是失焦兜底，input 保住移动端逐字输入/自动填充）
  document.addEventListener('input', function (e) {
    if (!e.target.classList || !e.target.classList.contains('cart-note-input')) {
      return;
    }
    const id = parseInt(e.target.dataset.id);
    const cart = getCart();
    const it = cart.find((c) => c.id === id);
    if (it) {
      it.note = e.target.value.trim().slice(0, 30);
      saveCart(cart);
    }
  });
  const me = $('message-modal'),
    cb = $('modal-close-btn'),
    cf = $('modal-confirm-btn');
  const closeModal = () => {
    if (!me) {
      return;
    }
    const m = bootstrap.Modal.getInstance(me);
    if (m) {
      try {
        m.hide();
      } catch (e) {}
    }
    // 兜底：fade 过渡卡在 transitioning 态时 BS 会静默忽略 hide（fresh 首点必现）——400ms 后仍显示则强制解卡重试
    setTimeout(() => {
      if (me.classList.contains('show')) {
        const mm = bootstrap.Modal.getInstance(me);
        if (mm) {
          mm._isTransitioning = false;
          try {
            mm.hide();
          } catch (e) {}
        }
      }
    }, 400);
  };
  if (cb) {
    cb.addEventListener('click', (e) => {
      e.preventDefault();
      closeModal();
    });
  }
  if (cf) {
    cf.addEventListener('click', (e) => {
      e.preventDefault();
      closeModal();
    });
  }
  if (me) {
    me.addEventListener('hidden.bs.modal', () => {
      me.inert = true;
      me.setAttribute('aria-hidden', 'true');
      if (me.contains(document.activeElement)) {
        document.activeElement && document.activeElement.blur();
      }
    });
  }
  // 星级评分（使用全局变量）
  const sc = document.getElementById('star-rating');
  if (sc) {
    sc.addEventListener('click', function (e) {
      const st = e.target.closest('.star');
      if (!st) {
        return;
      }
      starRatingValue = parseInt(st.dataset.value);
      document.querySelectorAll('.star').forEach((s, i) => {
        s.textContent = i < starRatingValue ? '★' : '☆';
        s.style.color = i < starRatingValue ? '#f1c40f' : '#ddd';
      });
      document.getElementById('star-hint').textContent = '您给了 ' + starRatingValue + ' 星';
      document.getElementById('star-submit-btn').disabled = false;
    });
  }
  const sb = document.getElementById('star-submit-btn');
  if (sb) {
    sb.addEventListener('click', submitStarFeedback);
  }
  // 完成页整体满意度
  const satEl = document.getElementById('end-satisfaction');
  if (satEl) {
    let satVal = 0;
    satEl.addEventListener('click', function (e) {
      const st = e.target.closest('.sat-star');
      if (!st) {
        return;
      }
      satVal = parseInt(st.dataset.val);
      document.querySelectorAll('.sat-star').forEach((s, i) => {
        s.style.opacity = i < satVal ? '1' : '0.4';
        s.style.transform = i < satVal ? 'scale(1.2)' : 'scale(1)';
        s.style.transition = 'all 0.2s';
      });
      document.getElementById('end-sat-hint').textContent = ['', '不满意', '一般', '满意', '很满意', '非常满意'][
        satVal
      ];
      document.getElementById('end-sat-submit').disabled = false;
    });
    document.getElementById('end-sat-submit').addEventListener('click', function () {
      safeFetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          dishId: 0,
          score: satVal,
          userPreferences: {},
          userId: currentUser || 'guest',
          type: 'overall_satisfaction',
        }),
      }).catch((e) => console.warn('满意度评价提交失败:', e));
      this.textContent = '已提交 ✓';
      this.disabled = true;
      this.style.background = '#27ae60';
      document.getElementById('end-sat-hint').textContent = '感谢您的评价！';
    });
  }
  // 页面加载时清理被刷新打断的「给别桌」中间态（暂存/备份跨刷新无意义）
  ['sidePendingTable', 'sideOrder', 'orderBackup'].forEach((k) => ssRemove(k));
  // 首页两个"上次"按钮的显隐（init/登录/退出统一走此函数，避免只在加载时判一次）
  function updateHomeButtons() {
    try {
      const savedPrefs = localStorage.getItem('savedPrefs');
      const cb2 = document.getElementById('continue-btn');
      if (cb2) {
        if (
          currentUser &&
          currentUser !== 'guest' &&
          (savedPrefs || getUserData(currentUser)?.preferences?.spiciness)
        ) {
          cb2.classList.remove('d-none');
        } else {
          cb2.classList.add('d-none');
        }
      }
      const vcb = document.getElementById('view-cached-btn');
      if (vcb) {
        if (currentUser && currentUser !== 'guest') {
          const cached = localStorage.getItem('cachedRecommendations_' + currentUser);
          const parsed = cached ? JSON.parse(cached) : null;
          if (Array.isArray(parsed) && parsed.length > 0) {
            vcb.classList.remove('d-none');
          } else {
            vcb.classList.add('d-none');
          }
        } else {
          vcb.classList.add('d-none');
        }
      }
    } catch (e) {}
  }
  window.updateHomeButtons = updateHomeButtons;
  updateHomeButtons();
  // ─── 桌码：?t=<桌号>.<签名>（扫桌上的二维码）→ 显示「本桌账单」入口 + 预填桌号 ───
  (function initTableToken() {
    try {
      const sp = new URLSearchParams(__initialSearch);
      const t = sp.get('t') || '';
      if (!/^\d{1,4}\.[0-9a-f]{8,}$/i.test(t)) {
        return;
      }
      ssSet('tableToken', t);
      const num = normTableNo(t.split('.')[0]);
      if (!num) {
        return;
      }
      ssSet('tableNumber', num); // 桌码即当前桌，同步到会话桌号
      ssSet('lockedTable', num);
      const btn = document.getElementById('table-bill-btn');
      if (btn) {
        btn.classList.remove('d-none');
        const txt = document.getElementById('table-bill-btn-txt');
        if (txt) {
          txt.textContent = '本桌账单（' + num + '号桌）';
        }
      }
    } catch (e) {}
  })();
  click('table-bill-btn', showTableBill);
  // ─── 选桌交互 ───
  click('table-change-btn', () => openTablePicker());
  click('table-input-confirm', () => {
    const inp = document.getElementById('table-input');
    const n = normTableNo(inp ? inp.value : '');
    if (!n) {
      const h = document.getElementById('table-picker-hint');
      if (h) {
        h.textContent = '不符合桌号格式（请输入 1-2 位数字，如 1 或 01）';
        h.style.color = '#e74c3c';
      }
      return;
    }
    applyTableChoice(n);
  });
  click('table-takeaway', () => applyTableChoice('打包'));
  (function () {
    const ti = document.getElementById('table-input');
    if (ti) {
      ti.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('table-input-confirm').click();
        }
      });
    }
    const ct = document.getElementById('cart-table-number');
    if (ct) {
      ct.addEventListener('click', () => openTablePicker());
    }
    const ptb = document.getElementById('pref-table-number');
    if (ptb) {
      ptb.addEventListener('click', () => openTablePicker());
    }
  })();
  // 桌号即时校验(2026-11-26): 输入过程中就判定——空/非法时「确认」灰置不可点, 非法输入即时红色提示;
  // 改前要点了确认才知道格式不对。合法时恢复打开选择器时的基础提示(含"有进行中订单"挪单警示, 由 openTablePicker 记录)
  (function () {
    const ti = document.getElementById('table-input');
    const btn = document.getElementById('table-input-confirm');
    if (!ti || !btn) return;
    window.syncTableConfirmState = function () {
      const ok = !!normTableNo(ti.value);
      btn.disabled = !ok;
      btn.style.opacity = ok ? '1' : '0.45';
      const h = document.getElementById('table-picker-hint');
      if (!h || h.dataset.baseHtml === undefined) return;
      if (ok || !ti.value.trim()) {
        h.innerHTML = h.dataset.baseHtml;
        h.style.color = h.dataset.baseColor || '';
      } else {
        h.textContent = '不符合桌号格式（请输入 1-2 位数字，如 1 或 01）';
        h.style.color = '#e74c3c';
      }
    };
    ti.addEventListener('input', window.syncTableConfirmState);
    window.syncTableConfirmState();
  })();
  updateTableStatusCard();
  function viewCachedRecommendations() {
    try {
      const cached = localStorage.getItem('cachedRecommendations_' + currentUser);
      const mode = localStorage.getItem('cachedRecMode_' + currentUser) || '本地推荐';
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          currentRecommendations = parsed;
          currentRecommendationMode = mode;
          showSection('recommendation-section');
          displayRecommendations();
          return;
        }
      }
      showToast('没有找到上次的推荐记录');
    } catch (e) {
      showMessage('提示', '读取推荐记录失败');
    }
  }
  click('view-cached-btn', () => {
    // 游客: 带原因送到登录页, 登录成功自动续上(2026-11-30, 此前只弹提示就断头)
    if (!requireLogin(L('登录后可查看上次的推荐', 'Sign in to see your last recommendations'), viewCachedRecommendations)) {
      return;
    }
    viewCachedRecommendations();
  });
  // 初始化已点过列表
  if (!localStorage.getItem('orderedDishes')) {
    localStorage.setItem('orderedDishes', '[]');
  }
  // 触控滑动支持（左滑拉黑，右滑收藏）
  let touchStartX = 0,
    touchStartY = 0,
    touchEl = null;
  // storage 事件派发到 window，挂在 document 上收不到——跨标签页购物车同步必须挂 window
  window.addEventListener('storage', function (e) {
    if (e.key === 'cart') {
      updateCartBadge();
      const cs = document.getElementById('cart-section');
      if (cs && cs.classList.contains('active')) {
        showCart();
      }
    }
  });
  document.addEventListener(
    'touchstart',
    function (e) {
      const item = e.target.closest('.list-group-item');
      if (!item || !item.closest('#dish-list')) {
        return;
      }
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchEl = item;
    },
    { passive: true }
  );
  document.addEventListener(
    'touchmove',
    function (e) {
      if (!touchEl || !touchStartX) {
        return;
      }
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;
      if (Math.abs(dx) > Math.abs(dy) * 1.5) {
        // 水平滑动
        e.preventDefault();
        touchEl.style.transform = 'translateX(' + dx + 'px)';
        touchEl.style.transition = 'transform 0.05s';
        touchEl.style.opacity = 1 - Math.abs(dx) / 300;
      }
    },
    { passive: false }
  );
  document.addEventListener(
    'touchend',
    function (e) {
      if (!touchEl || !touchStartX) {
        return;
      }
      const dx = e.changedTouches[0].clientX - touchStartX;
      const threshold = 80;
      if (dx < -threshold) {
        // 左滑 - 拉黑
        const btn = touchEl.querySelector('button[onclick*="addToBlacklist"]');
        if (btn) {
          const match = btn.getAttribute('onclick').match(/addToBlacklist\((\d+)\)/);
          if (match) {
            addToBlacklist(parseInt(match[1]));
          }
        }
      } else if (dx > threshold) {
        // 右滑 - 收藏
        const btn = touchEl.querySelector('button[onclick*="addToFavorites"]');
        if (btn) {
          const match = btn.getAttribute('onclick').match(/addToFavorites\((\d+)\)/);
          if (match) {
            addToFavorites(parseInt(match[1]));
          }
        }
      }
      touchEl.style.transform = '';
      touchEl.style.opacity = '';
      touchStartX = 0;
      touchStartY = 0;
      touchEl = null;
    },
    { passive: true }
  );
  // 添加 touchcancel 处理，防止触摸中断时状态残留
  document.addEventListener(
    'touchcancel',
    function () {
      if (touchEl) {
        touchEl.style.transform = '';
        touchEl.style.opacity = '';
      }
      touchStartX = 0;
      touchStartY = 0;
      touchEl = null;
    },
    { passive: true }
  );
  // 窄屏汉堡菜单: 点任一导航项后自动收起,不收起会遮挡下方内容(2026-10-19 真点测试发现)
  document.addEventListener('click', function (e) {
    const link = e.target.closest('.navbar-nav .nav-link, .navbar-nav a');
    if (!link) {
      return;
    }
    const collapseEl = document.querySelector('.navbar-collapse.show');
    if (collapseEl && typeof bootstrap !== 'undefined' && bootstrap.Collapse) {
      bootstrap.Collapse.getOrCreateInstance(collapseEl).hide();
    }
  });
  // 浏览器前进/后退按钮导航
  window.addEventListener('popstate', function (e) {
    const section = e.state && e.state.section ? e.state.section : 'home-section';
    const el = document.getElementById(section);
    if (el) {
      showSection(section, false, true);
    } // skipPush: popstate 恢复不得再入栈,否则清掉前进栈(2026-10-19 修复)
  });
  // 回到顶部按钮：滚动超过200px时显示
  const backToTopBtn = document.getElementById('back-to-top');
  if (backToTopBtn) {
    window.addEventListener(
      'scroll',
      function () {
        backToTopBtn.classList.toggle('visible', window.scrollY > 200);
      },
      { passive: true }
    );
  }
});
