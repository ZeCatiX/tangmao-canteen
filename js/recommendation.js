// 推荐逻辑模块
async function fetchRecommendations(isRefresh) {
  console.group(isRefresh ? '🔍刷新' : '🔍推荐');
  const start = Date.now();
  const $ = (id) => document.getElementById(id);
  const rl = $('recommendation-loading'),
    rr = $('recommendation-result');
  if (!rl || !rr) {
    console.warn('推荐元素未找到');
    showMessage('提示', '页面加载中，请稍后重试');
    return;
  }
  rl.classList.remove('d-none');
  rr.classList.add('d-none');
  if (window.TangCatIntro) {
    const _la = document.getElementById('rec-logo-anim');
    if (_la) {
      TangCatIntro.play(_la, { duration: 4200, loop: true });
    }
  }

  // 等待菜品数据加载完成（最多等5秒）
  if (!dishData.length) {
    for (let w = 0; w < 50; w++) {
      await new Promise((r) => setTimeout(r, 100));
      if (dishData.length) {
        break;
      }
    }
    if (!dishData.length) {
      showMessage('提示', '菜品数据加载中，请稍后重试');
      rl.classList.add('d-none');
      return;
    }
  }

  const up = userProfile || {};
  const prefs = {
    辣度: up.spiciness || '无',
    咸淡: up.saltiness || '无',
    甜酸: up.sweetness || '无',
    价格区间: up.price || '无',
    饮食_宗教: up.religion === '无' ? '无特殊要求' : up.religion || '无',
    allergies: up.allergies || [],
    calorie: up.calorie || '无',
    blindBoxMode: up.blindBoxMode || 'smart',
  };
  let blk = [];
  if (currentUser && currentUser !== 'guest') {
    const u = getUserData(currentUser);
    if (u) {
      blk = u.blacklist || [];
    }
  }

  const dishes = dishData.filter((d) => {
    if (d.is_active === false) {
      return false;
    }
    if (d.is_sold_out === true) {
      return false;
    } // 售罄菜不进推荐池(菜单灰化/冷启动/结算拦截之外的推荐侧防线)
    if (d.category === '飲品与酒水' || d.category === '主食') {
      return false;
    }
    // 价格改为软打分(computeDishMatch),不再硬过滤
    // 饮食要求筛选
    const r = prefs['饮食_宗教'];
    if (r !== '无特殊要求') {
      if (r === '清真' && !d.isHalal) {
        return false;
      }
      if (r === '素食' && !d.isVegetarian) {
        return false;
      }
    }
    // 已推荐排除仅在换一批时生效(2026-10-28 负责人语义): 正常获取推荐必须确定(同口味同结果),
    // "换一批"才排除已推荐过的菜
    if (isRefresh && recommendedIds.includes(d.id)) {
      return false;
    }
    if (blk.includes(d.id)) {
      return false;
    }
    const a = prefs['allergies'] || [];
    if (a.includes('海鲜') && d.allergies?.seafood) {
      return false;
    }
    if (a.includes('花生') && d.allergies?.peanut) {
      return false;
    }
    if (a.includes('鸡蛋') && d.allergies?.egg) {
      return false;
    }
    if (a.includes('大豆') && d.allergies?.soy) {
      return false;
    }
    if (a.includes('麸质') && d.allergies?.gluten) {
      return false;
    }
    return true;
  });
  if (dishes.length < 5) {
    showMessage('提示', '没有更多菜品啦！');
    if ($('recommendation-loading')) {
      $('recommendation-loading').classList.add('d-none');
    }
    return;
  }

  const processML = (preds) => {
    const mlScores = dishes.map((d) => {
      const p = preds.find((p2) => p2.id == d.id);
      return p ? p.score : 0;
    });
    const mlMin = Math.min(...mlScores),
      mlMax = Math.max(...mlScores);
    dishes.forEach((d) => {
      const { matchDetails, totalMatch } = computeDishMatch(prefs, d);
      d.matchDetails = matchDetails;
      const pred = preds.find((p) => p.id == d.id);
      const ml = pred ? pred.score : 0;
      const rule = Math.min(totalMatch / 14, 1);
      // 评分全为默认3.5时归一化会放大ML噪声, 用绝对分ml/5让规则主导
      const mlNorm = Math.max(0, Math.min(1, ml / 5));
      // 2026-10-27 语义(负责人拍板): '无所谓'/'无' = 哪种口味都接受, 算有效信号(全匹配),
      // 照常显示匹配度; 不再因此降级'本店推荐'徽标
      const declaredN = ['辣度', '咸淡', '甜酸', '热量', '价格'].filter(function (k) {
        return !!prefs[k];
      }).length;
      d.hasTasteSignal = declaredN >= 1;
      const rawRate = rule * 0.6 + mlNorm * 0.4;
      // 量尺校准: 线性映射[0,1]→[40%,95%]——中性偏好不该显示刺眼的50%,排序不变
      d.matchRateDisplay = 0.4 + rawRate * 0.55;
      d.matchIndex = Math.round(d.matchRateDisplay * 100) / 100;
      d.mlScore = ml;
      d.matchRate = rawRate;
    });
    dishes.sort((a, b) => b.matchIndex - a.matchIndex);
    // 换一批: isRefresh 时排除历史已推荐(recommendedIds),让"换一批"真的换——参数曾被架空,
    // 冷启动(无偏好)用户点换一批菜单纹丝不动;候选不足 5 道时回填高分菜兜底
    let pool = dishes;
    if (isRefresh) {
      const fresh = dishes.filter((d) => !recommendedIds.includes(d.id));
      if (fresh.length >= 5) {
        pool = fresh;
      }
    }
    const top = pool.slice(0, 5);
    top.forEach((d) => {
      d.reason = generateDishReason(prefs, d);
      d.type = '偏好推荐';
    });
    const blind = selectBlindBoxDish(prefs, top, blk, isRefresh);
    if (blind) {
      top.push(blind);
      blindBoxEmptyFlag = false;
    } else {
      blindBoxEmptyFlag = true; // 枯竭(2026-11-05): 推荐页标注盲盒位空缺, 不默默消失
    }
    currentRecommendations = top;
    top.forEach((d) => {
      if (!recommendedIds.includes(d.id)) {
        recommendedIds.push(d.id);
      }
    });
    currentRecommendationMode = '机器学习(梯度提升)';
    console.groupEnd();
    displayRecommendations();
  };
  const callAPI = (dlist) => {
    const TIMEOUT = 15000,
      ft = (url, opt, ms) =>
        Promise.race([safeFetch(url, opt), new Promise((_, r) => setTimeout(() => r(new Error('超时')), ms))]);
    const od = dlist.slice(0, 100).map((d) => ({
      id: d.id,
      spiciness: d.spiciness,
      saltiness: d.saltiness,
      sweetness: d.sweetness,
      vegetable: '适量',
      rating: d.rating,
      price: d.price,
      isHalal: d.isHalal || false,
      isVegetarian: d.isVegetarian || false,
      allergies: d.allergies,
      religion: d.religion || '无特殊要求',
      calorie: d.calorie || '0',
      protein: d.protein || '0',
      tags: d.tags || [],
    }));
    ft(
      '/api/predict-rf',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userPrefs: prefs, dishes: od }),
      },
      TIMEOUT
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(Error('HTTP' + r.status))))
      .then((d) => {
        if (d.success) {
          processML(d.predictions || []);
        } else {
          fallback(prefs, blk, dishes, isRefresh);
        }
      })
      .catch(() => fallback(prefs, blk, dishes));
  };
  const rawMode = String((userProfile && userProfile.recommendationMode) || 'auto');
  const mode =
    rawMode === 'local' || rawMode.indexOf('本地') >= 0
      ? 'local'
      : rawMode === 'api' || rawMode.indexOf('API') >= 0
        ? 'api'
        : 'auto';
  if (mode === 'local') {
    fallback(prefs, blk, dishes, isRefresh);
    return;
  }
  checkApiAvailability(function () {
    // ML 未就绪进入等待: 首次访问提示模型加载较慢(每会话提示一次,避免重复打扰)
    const rlWait = $('recommendation-loading');
    if (rlWait && !sessionStorage.getItem('mlWarmHintShown')) {
      sessionStorage.setItem('mlWarmHintShown', '1');
      const tip = rlWait.querySelector('.ml-warm-tip');
      if (!tip) {
        const p = document.createElement('p');
        p.className = 'ml-warm-tip mt-2 mb-0';
        p.style.cssText = 'font-size:0.85rem;color:var(--text-light);';
        p.textContent = '首次加载 AI 模型会稍慢，猫掌柜正在热身…';
        rlWait.appendChild(p);
      }
    }
  }).then((a) => {
    if (a) {
      callAPI(dishes);
    } else if (mode === 'api') {
      showMessage('提示', 'API不可用，已自动切换为本地推荐模式');
      fallback(prefs, blk, dishes, isRefresh);
    } else {
      fallback(prefs, blk, dishes, isRefresh);
    }
  });
}

async function fallback(prefs, blk, dishes, isRefresh) {
  const start = Date.now();
  await loadDecisionTreeModel();
  dishes.forEach((d) => {
    const ps = predictWithDecisionTree(prefs, d);
    const md = { taste: 0, cuisine: 0, calorie: 0, rating: 0, price: 0 };
    if (prefs['辣度'] !== '无') {
      md.taste += gradeScore(SPICE_ORDER, prefs['辣度'], d.spiciness);
    } else {
      md.taste += 2;
    }
    if (prefs['咸淡'] !== '无') {
      md.taste += gradeScoreSoft(SALT_ORDER, prefs['咸淡'], d.saltiness);
    } else {
      md.taste += 2;
    }
    if (prefs['甜酸'] !== '无') {
      if (d.sweetness === prefs['甜酸']) {
        md.taste += 2;
      } else {
        md.taste -= 1;
      }
    } else {
      md.taste += 2;
    }
    if (d.tags && d.tags.includes('招牌')) {
      md.cuisine += 1.0;
    } // 与 computeDishMatch 保持一致
    if (prefs['calorie'] !== '无') {
      md.calorie = gradeScoreSoft(CAL_ORDER, prefs['calorie'], d.calorie);
    } else {
      md.calorie = 1;
    }
    const pv = parseFloat(d.price);
    if (!isNaN(pv) && prefs['价格区间'] !== '无' && prefs['价格区间'] !== '不限') {
      if (prefs['价格区间'] === '经济') {
        md.price = pv < 20 ? 2 : pv < 30 ? -1 : -2;
      } else if (prefs['价格区间'] === '适中') {
        md.price = pv >= 20 && pv <= 50 ? 2 : pv < 20 || pv > 50 ? -1 : 0;
      } else if (prefs['价格区间'] === '品质') {
        md.price = pv > 50 ? 2 : pv > 40 ? -1 : -2;
      }
    } else {
      md.price = 1;
    }
    // 本地决策树模型(decision_tree_model.json)特征维度与 encodeDishFeaturesForTree 不匹配，预测值不可靠；rating 改用实际评分，与 computeDishMatch 一致
    const rs = parseFloat(d.rating);
    md.rating = !isNaN(rs) ? Math.round((rs / 5) * 2.5 * 10) / 10 : 2.0;
    const total = md.taste + md.cuisine + md.calorie + md.price + md.rating;
    d.matchRateDisplay = 0.35 + (total / 14) * 0.6;
    d.matchIndex = Math.round(d.matchRateDisplay * 100) / 100;
    d.matchDetails = md;
    d.predictedScore = ps;
    d.matchRate = total / 14;
    /* 无个性化信号(未声明口味)时排序退化为原序——按评分/招牌标记, 前端显"本店推荐"而非假匹配度 */
    const hasSig = Object.keys(prefs).some(function (k) {
      return !!prefs[k];
    });
    d.hasTasteSignal = hasSig;
    d.reason = hasSig
      ? d.reason
      : (d.order_count || 0) >= 30
        ? '本店人气招牌，最近大家都在点'
        : '本店招牌推荐，不知道吃什么就从这里选';
    d.type = hasSig ? '偏好推荐' : '热门推荐';
  });
  dishes.sort((a, b) => b.matchIndex - a.matchIndex);
  const top = dishes.slice(0, 5);
  const blind = selectBlindBoxDish(prefs, top, blk, isRefresh);
  if (blind) {
    top.push(blind);
    blindBoxEmptyFlag = false;
  } else {
    blindBoxEmptyFlag = true; // 枯竭(2026-11-05): 推荐页标注盲盒位空缺, 不默默消失
  }
  currentRecommendations = top;
  top.forEach((d) => {
    if (!recommendedIds.includes(d.id)) {
      recommendedIds.push(d.id);
    }
  });
  currentRecommendationMode = '决策树模型';
  console.groupEnd();
  displayRecommendations();
}

// ═══════════════ 推荐结果渲染 ═══════════════
function renderRecipeCartBtn(d, cart) {
  const ci = cart ? cart.find((c) => c.id === d.id) : null;
  if (ci) {
    return (
      '<div data-recipe-cart="' +
      d.id +
      '" class="d-inline-flex align-items-center" style="gap:4px;margin-right:4px;"><button class="btn btn-sm btn-outline-success cart-qty-minus" data-id="' +
      d.id +
      '" style="border-color:#27ae60;color:#27ae60;padding:2px 8px;line-height:1;">−</button><span class="cart-qty-val" data-id="' +
      d.id +
      '" style="font-weight:700;color:#27ae60;min-width:22px;text-align:center;">' +
      (ci.qty || 1) +
      '</span><button class="btn btn-sm btn-outline-success cart-qty-plus" data-id="' +
      d.id +
      '" style="border-color:#27ae60;color:#27ae60;padding:2px 8px;line-height:1;">+</button></div>'
    );
  }
  return (
    '<button data-recipe-cart="' +
    d.id +
    '" class="btn btn-sm btn-outline-success me-1 add-to-cart-btn" data-id="' +
    d.id +
    '" data-name="' +
    esc(d.name) +
    '" data-price="' +
    (d.price !== null && d.price !== undefined ? d.price : '') +
    '" data-image="' +
    esc(d.image_url || '') +
    '" style="border-color:#27ae60;color:#27ae60;"><i class="bi bi-cart-plus"></i> 加入</button>'
  );
}
function refreshRecipeCartBtn(id) {
  const rec = document.getElementById('recommendation-result');
  if (!rec) {
    return;
  }
  const d = currentRecommendations.find((x) => x.id === id) || dishData.find((x) => x.id === id);
  if (!d) {
    return;
  }
  const old = rec.querySelector('[data-recipe-cart="' + id + '"]');
  if (old) {
    old.outerHTML = renderRecipeCartBtn(d, getCart());
  }
}
// 跳转到饮料酒水分类（菜单页筛选+标签高亮），AI推荐与一席成宴共用（顶层函数）
// 传入席面下标时进入"为该席选饮品"模式：菜单页顶部横幅+返回席面，此模式加的饮品挂到席面
function gotoDrinksCategory(si) {
  if (si !== undefined && si !== null && window.tableSets && window.tableSets[si]) {
    tableDrinksMode = si;
  } else {
    tableDrinksMode = null;
  }
  showSection('dataset-section');
  const sel = document.getElementById('menu-filter-cat');
  if (sel) {
    sel.value = '飲品与酒水';
    sel.dispatchEvent(new Event('change'));
  }
  const tab = [...document.querySelectorAll('.cat-tab')].find((t) => t.dataset.cat === '飲品与酒水');
  if (tab) {
    document.querySelectorAll('.cat-tab').forEach((t) => {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.style.background = on ? 'var(--primary)' : 'transparent';
      t.style.color = on ? '#fff' : 'var(--text)';
      t.style.border = on ? 'none' : '1px solid var(--gold-light)';
    });
  }
  if (tableDrinksMode !== null) {
    renderDrinksModeBanner();
  }
  if (typeof updateFloatBar === 'function') {
    updateFloatBar();
    setTimeout(function () {
      updateFloatBar();
    }, 80);
  }
}
// 选饮品模式横幅：显示正在为哪套席面配饮品、已选几件，一键返回席面
function backToTableResult() {
  showSection('table-result-section');
  if (typeof updateFloatBar === 'function') {
    updateFloatBar();
    setTimeout(function () {
      updateFloatBar();
    }, 80);
  }
}
function renderDrinksModeBanner() {
  const ds = document.getElementById('dataset-section');
  if (!ds) {
    return;
  }
  let ban = document.getElementById('drinks-mode-banner');
  if (ban) {
    ban.remove();
  }
  if (tableDrinksMode === null || !window.tableSets || !window.tableSets[tableDrinksMode]) {
    tableDrinksMode = null;
    return;
  }
  const s = window.tableSets[tableDrinksMode];
  const chosen = (s.chosenDrinkIds || [])
    .map(function (id) {
      return getCart().find(function (x) {
        return x.id === id;
      });
    })
    .filter(Boolean);
  ban = document.createElement('div');
  ban.id = 'drinks-mode-banner';
  ban.style.cssText =
    'margin:10px 0;padding:10px 16px;border-radius:12px;background:linear-gradient(135deg,rgba(201,169,110,0.15),rgba(201,169,110,0.05));border:1px solid rgba(201,169,110,0.5);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;';
  const styleDisp =
    menuLang === 'en' ? { 家常版: 'Home-style', 宴请版: 'Banquet', 打卡版: 'Check-in' }[s.style] || s.style : s.style;
  ban.innerHTML =
    '<span style="color:var(--text);font-size:0.9rem;">🍹 ' +
    (menuLang === 'en'
      ? 'Picking drinks for "' +
        esc(styleDisp) +
        '" · <strong style="color:var(--primary-accent);">' +
        chosen.length +
        '</strong> selected' +
        (chosen.length
          ? ' (' +
            esc(
              chosen
                .map(function (c) {
                  return c.name + '×' + (c.qty || 1);
                })
                .join(', ')
            ) +
            ')'
          : '')
      : '正在为「' +
        esc(s.style) +
        '」选饮品 · 已选 <strong style="color:var(--primary-accent);">' +
        chosen.length +
        '</strong> 件' +
        (chosen.length
          ? '（' +
            esc(
              chosen
                .map(function (c) {
                  return c.name + '×' + (c.qty || 1);
                })
                .join('、')
            ) +
            '）'
          : '')) +
    '</span>' +
    '<button class="btn btn-sm" id="drinks-back-btn" style="background:var(--primary-accent);color:#fff;border:none;border-radius:20px;padding:4px 18px;font-size:0.85rem;letter-spacing:1px;">' +
    (menuLang === 'en' ? 'Back to feast' : '返回席面') +
    '</button>';
  ds.insertBefore(ban, ds.firstChild);
  document.getElementById('drinks-back-btn').addEventListener('click', function () {
    showSection('table-result-section');
  });
}
function displayRecommendations() {
  // 推荐完成，记录推荐次数
  safeFetch('/api/recommendation-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userType: currentUser === 'guest' ? 'guest' : currentUser ? 'user' : 'guest',
      userId: currentUser || 'guest',
    }),
  }).catch(() => {});
  // 缓存推荐结果到 localStorage（仅登录用户，键按用户隔离；游客不缓存）
  try {
    if (currentUser && currentUser !== 'guest') {
      localStorage.setItem('cachedRecommendations_' + currentUser, JSON.stringify(currentRecommendations));
      localStorage.setItem('cachedRecMode_' + currentUser, currentRecommendationMode);
    }
  } catch (e) {}
  const $ = (id) => document.getElementById(id),
    loading = $('recommendation-loading'),
    result = $('recommendation-result');
  if (!loading || !result) {
    return;
  }
  const desc =
    currentRecommendationMode === '机器学习'
      ? '(基于ML)'
      : currentRecommendationMode === '决策树模型'
        ? '(基于决策树)'
        : '';
  const MODE_EN = {
    '机器学习(梯度提升)': 'ML (gradient boosting)',
    机器学习: 'Machine learning',
    决策树模型: 'Decision tree',
    热门推荐: 'Hot picks',
    本地计算: 'Local rules',
  };
  const modeShow =
    menuLang === 'en' ? MODE_EN[currentRecommendationMode] || currentRecommendationMode : currentRecommendationMode;
  const _rice = dishData.find((d) => d.name === '五常大米饭');
  result.innerHTML =
    '<div style="background-color:#fdf2e9;border:2px solid #f5cba7;border-radius:8px;padding:15px;margin-bottom:20px;text-align:center"><p style="margin:0;color:#c0392b"><strong>' +
    (menuLang === 'en' ? 'Currently using: ' : '当前使用：') +
    '</strong>' +
    modeShow +
    (menuLang === 'en' ? '' : ' ' + desc) +
    '</p></div><div class="mb-4"><h3 class="text-danger" style="font-size:calc(1.275rem + 0.3vw);">为您推荐</h3><div class="list-group" id="dish-list"></div></div><div class="mt-3 p-3 rounded-3" style="background:linear-gradient(135deg,#fdf6f0,#f5ebe0);border:1px solid rgba(201,169,110,0.2);"><div class="row g-2 align-items-center"><div class="col-md-6"><div class="d-flex align-items-center justify-content-between"><div><span style="font-size:1.5rem;">🍚</span> <strong>' +
    (menuLang === 'en' ? 'Wuchang Steamed Rice' : '五常大米饭') +
    '</strong> <small style="color:var(--text-light);">' +
    (menuLang === 'en' ? '¥3/bowl' : '3元/碗') +
    '</small></div><button class="btn btn-sm btn-outline-success add-to-cart-btn" id="add-rice-btn" data-id="' +
    (_rice ? _rice.id : '') +
    '"><i class="bi bi-plus-circle me-1"></i>加一碗米饭</button></div></div><div class="col-md-6"><div class="d-flex align-items-center justify-content-between"><div><span style="font-size:1.5rem;">🍹</span> <strong>饮料酒水</strong> <small style="color:var(--text-light);">搭配更尽兴</small></div><button class="btn btn-sm btn-outline-primary" id="goto-drinks-btn"><i class="bi bi-cup-straw me-1"></i>去选饮品</button></div></div></div></div></div><div class="mt-5"><h4 class="text-danger">操作</h4><div class="row g-3 mt-3"><div class="col-md-4"><button class="btn btn-outline-primary w-100 py-2" id="refresh-recommendations"><i class="bi bi-arrow-repeat me-2"></i>换一批</button></div><div class="col-md-4"><button class="btn btn-outline-success w-100 py-2" id="end-recommendation"><i class="bi bi-check-circle me-2"></i>选好了</button></div><div class="col-md-4"><button class="btn btn-outline-danger w-100 py-2" id="end-logout-btn"><i class="bi bi-box-arrow-right me-2"></i>退出</button></div></div></div>';
  const old = result._delegateHandler;
  if (old) {
    result.removeEventListener('click', old);
  }
  const handler = (e) => {
    const t = e.target.closest('button');
    if (!t) {
      return;
    }
    ({
      'refresh-recommendations': () => fetchRecommendations(true),
      'end-recommendation': () => endRecommendation(),
      'end-logout-btn': () => {
        resetRecommendation();
        showSection('home-section');
      },
      'goto-drinks-btn': () => gotoDrinksCategory(),
    })[t.id]?.();
  };
  result.addEventListener('click', handler);
  result._delegateHandler = handler;
  const cart = getCart();
  let fav = [],
    blk = [];
  if (currentUser && currentUser !== 'guest') {
    const u = getUserData(currentUser);
    if (u) {
      fav = u.favorites || [];
      blk = u.blacklist || [];
    }
  }
  const dl = $('dish-list');
  if (!dl) {
    console.warn('dish-list 元素未找到');
    if (window.TangCatIntro) {
      TangCatIntro.stop();
    }
    loading.classList.add('d-none');
    return;
  }
  dl.innerHTML = '';
  currentRecommendations.forEach((d, i) => {
    const isFav = fav.includes(d.id),
      isBlk = blk.includes(d.id);
    const tags = d.tags
      ? d.tags
          .filter(
            (t) => t !== '招牌' && t !== '中辣' && t !== '重辣' && t !== '微辣' && t !== '清爽' && t !== '夏季限定'
          )
          .join(' ')
      : '';
    const tagBadges =
      d.tags && d.tags.includes('招牌')
        ? '<span class="badge bg-warning me-1">⭐' + (menuLang === 'en' ? 'Signature' : '招牌') + '</span>'
        : '';
    const blindBoxClass = d.type === '盲盒尝鲜' ? 'blind-box-card' : '';
    const defaultImg =
      'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22%3E%3Crect width=%22100%22 height=%22100%22 fill=%22%23fdf6f0%22/%3E%3Ctext x=%2250%22 y=%2260%22 text-anchor=%22middle%22 font-size=%2236%22%3E🍜%3C/text%3E%3C/svg%3E';
    const matchRatePct = isFinite(d.matchRateDisplay !== undefined ? d.matchRateDisplay : d.matchRate)
      ? ((d.matchRateDisplay !== undefined ? d.matchRateDisplay : d.matchRate) * 100).toFixed(1)
      : '0';
    const img =
      d.image_url && (d.image_url.startsWith('/') || d.image_url.startsWith('http'))
        ? (function () {
            const src = esc(d.image_url);
            const thumb =
              d.image_url.startsWith('/uploads/') && !d.image_url.includes('thumbs/')
                ? '/uploads/thumbs/' +
                  d.image_url
                    .split('/')
                    .pop()
                    .replace(/\.[^.]+$/, '') +
                  '.webp'
                : src;
            return (
              '<img src="' +
              thumb +
              '" onclick="showDishDetail(' +
              d.id +
              ', true)" style="width:160px;height:160px;border-radius:12px;object-fit:cover;margin-left:12px;vertical-align:middle;cursor:pointer;" title="' +
              (menuLang === 'en' ? 'View photo' : '查看大图') +
              '" alt="' +
              esc(d.name) +
              '" loading="lazy" onerror="if(this.src.indexOf(\'/thumbs/\')>-1){this.src=\'' +
              src +
              "';}else{this.onerror=null;this.src='" +
              defaultImg +
              '\';}">'
            );
          })()
        : d.image_url
          ? '<span class="dish-emoji" onclick="showDishDetail(' +
            d.id +
            ', true)" style="font-size:3.5rem;vertical-align:middle;margin-left:12px;cursor:pointer;" title="' +
            (menuLang === 'en' ? 'View details' : '查看详情') +
            '">' +
            esc(d.image_url) +
            '</span>'
          : '';
    dl.innerHTML +=
      '<div class="list-group-item ' +
      blindBoxClass +
      '"><div class="dish-info"><div class="dish-details flex-grow-1"><h4>' +
      (i + 1) +
      '. ' +
      tagBadges +
      (d.type === '盲盒尝鲜'
        ? '<span class="badge bg-info me-1">' + (menuLang === 'en' ? 'Blind box ' : '盲盒 ') + '</span>'
        : '') +
      esc(dishNameOf(d)) +
      img +
      '</h5>' +
      '<p class="mb-1">' +
      esc(catNameOf(d.category)) +
      ' · ' +
      esc(menuLang === 'en' ? SPICE_EN[d.spiciness] || d.spiciness : d.spiciness) +
      ' · ' +
      esc(formatPrice(d)) +
      (tags ? ' · ' + esc(tags) : '') +
      '</p><p class="dish-reason">' +
      esc(menuLang === 'en' && d.reason ? reasonZhToEn(d.reason) : d.reason) +
      '</p>' +
      (menuLang === 'en' && isFinite(d.matchIndex)
        ? '<p class="text-muted small">Match: ' +
          d.matchIndex.toFixed(2) +
          ' (taste ' +
          (d.matchDetails?.taste || 0) +
          ' + signature ' +
          (d.matchDetails?.cuisine || 0) +
          ' + calories ' +
          (d.matchDetails?.calorie || 0) +
          ' + price ' +
          (d.matchDetails?.price || 0) +
          ' + rating ' +
          (d.matchDetails?.rating || 0) +
          ')</p>'
        : (d.type !== '盲盒尝鲜' || (d.type === '盲盒尝鲜' && d.blindMode === 'smart')) && isFinite(d.matchIndex)
          ? '<p class="text-muted small">匹配指数：' +
            d.matchIndex.toFixed(2) +
            '（口味' +
            (d.matchDetails?.taste || 0) +
            '+招牌' +
            (d.matchDetails?.cuisine || 0) +
            '+热量' +
            (d.matchDetails?.calorie || 0) +
            '+价格' +
            (d.matchDetails?.price || 0) +
            '+评分' +
            (d.matchDetails?.rating || 0) +
            '）</p>'
          : '<p class="text-muted small">匹配指数：— —</p>') +
      '<div class="dish-actions mt-2">' +
      renderRecipeCartBtn(d, cart) +
      (currentUser && currentUser !== 'guest'
        ? '<button class="btn btn-sm ' +
          (isFav ? 'btn-success' : 'btn-outline-success') +
          ' me-2" onclick="addToFavorites(' +
          d.id +
          ')"' +
          (isFav ? ' disabled' : '') +
          '><i class="bi bi-heart' +
          (isFav ? '-fill' : '') +
          '"></i> ' +
          (isFav ? (menuLang === 'en' ? 'Favorited' : '已收藏') : menuLang === 'en' ? 'Favorite' : '收藏') +
          '</button><button class="btn btn-sm ' +
          (isBlk ? 'btn-dark' : 'btn-outline-dark') +
          '" onclick="addToBlacklist(' +
          d.id +
          ')"' +
          (isBlk ? ' disabled' : '') +
          '><i class="bi bi-x-circle' +
          (isBlk ? '-fill' : '') +
          '"></i> ' +
          (isBlk ? (menuLang === 'en' ? 'Blocked' : '已拉黑') : menuLang === 'en' ? 'Block' : '拉黑') +
          '</button>'
        : '') +
      '<button class="btn btn-sm btn-outline-warning ms-2" onclick="openStarFeedback(currentRecommendations[' +
      i +
      '])" style="border-color:#f1c40f;color:#f39c12;"><i class="bi bi-star"></i> ' +
      (menuLang === 'en' ? 'Rate' : '评分') +
      '</button></div></div><div class="dish-score text-center ms-3">' +
      (d.type === '盲盒尝鲜' && d.blindMode === 'random'
        ? '<div class="badge badge-blind rounded-pill mb-2">🎁</div><div class="text-muted small" style="font-size:0.7rem;">' +
          (menuLang === 'en' ? 'Try your luck' : '试试手气') +
          '</div>'
        : d.hasTasteSignal === false
          ? '<div class="badge rounded-pill mb-2" style="background:#c9a96e;color:#2c1810;">⭐ ' +
            (menuLang === 'en' ? 'House pick' : '本店推荐') +
            '</div><div class="text-muted small">' +
            (menuLang === 'en' ? 'House signature' : '本店招牌') +
            '</div>'
          : '<div class="badge bg-danger rounded-pill mb-2">' +
            matchRatePct +
            '%</div><div class="text-muted small">' +
            (menuLang === 'en' ? 'Match' : '匹配度') +
            '</div>') +
      '</div></div></div>';
  });
  if (window.TangCatIntro) {
    TangCatIntro.stop();
  }
  // 盲盒枯竭标注(2026-11-05): 候选全被忌口/拉黑/top占满排除时盲盒位空缺, 明示顾客而非默默消失
  if (blindBoxEmptyFlag) {
    const blindNote =
      menuLang === 'en'
        ? '<div class="text-center text-muted small py-2">🔮 Blind-box slot empty — candidates exhausted by your taste settings, allergies or blocklist</div>'
        : '<div class="text-center text-muted small py-2">🔮 盲盒位空缺——候选已被您的口味设置、忌口或拉黑排尽，可换个口味再试</div>';
    result.insertAdjacentHTML('beforeend', blindNote);
    blindBoxEmptyFlag = false; // 防重复渲染叠加
  }
  loading.classList.add('d-none');
  result.classList.remove('d-none');
}

// ═══════════════ 评分反馈 ═══════════════

// ═══════════════ 一席成宴（组合推荐，路线图 8.4） ═══════════════
var tableSets = []; // 当前三套方案
var lastTableParams = null; // 生成时的入参，换单道时复用
var tableDrinksMode = null; // 一席成宴"去选饮品"模式：当前正在配饮品的席面下标
var lastTableMeta = null; // 服务端返回的元信息（已点排除数/是否用了口味档案）
var blindBoxEmptyFlag = false; // 盲盒候选枯竭标记(2026-11-05): 枯竭时推荐页标注"盲盒位空缺"，不默默消失
// 席面口径默认数量: "X个起"的按个卖菜至少给到用餐人数(4人桌核桃包×4而非起售的×3,不够分不如不排);
// 非起售菜与束缚型规格(4个/笼、3碗、6块——"份"不可拆)不按人数补齐,仍为 1 份
function tableDefaultQtyOf(dish) {
  const min = minQtyOf(dish) || 1;
  if (min <= 1) {
    return 1;
  }
  const ps = (lastTableParams && lastTableParams.partySize) || 0;
  return Math.min(99, Math.max(min, ps));
}
function prefillTableBuilder() {
  // 登录用户从口味档案带出辣度/忌口
  let prefs = null;
  if (currentUser && currentUser !== 'guest') {
    const u = getUserData(currentUser);
    if (u && u.preferences) {
      prefs = u.preferences;
    }
  }
  const spicy = $('table-spicy');
  if (spicy) {
    spicy.value = prefs && ['不辣', '微辣', '中辣', '重辣'].includes(prefs.spiciness) ? prefs.spiciness : '无';
  }
  // 咸淡/甜酸/热量/饮食要求同样从档案带出（值不在选项里则保持默认）
  [
    ['table-saltiness', 'saltiness'],
    ['table-sweetness', 'sweetness'],
    ['table-calorie', 'calorie'],
    ['table-religion', 'religion'],
  ].forEach(function (pair) {
    const el = $(pair[0]);
    if (!el || !prefs) {
      return;
    }
    for (let i = 0; i < el.options.length; i++) {
      if (el.options[i].value === prefs[pair[1]]) {
        el.value = prefs[pair[1]];
        break;
      }
    }
  });
  const none = $('table-allergy-none');
  const boxes = document.querySelectorAll('input[name="table-allergy"]');
  let has = false;
  boxes.forEach(function (cb) {
    cb.checked = !!(prefs && Array.isArray(prefs.allergies) && prefs.allergies.includes(cb.value));
    if (cb.checked) {
      has = true;
    }
  });
  if (none) {
    none.checked = !has;
    boxes.forEach(function (cb) {
      cb.disabled = none.checked;
    });
  }
  // 近期避开（会所版防重复）仅登录用户可见
  const wrap = $('table-avoid-recent-wrap');
  if (wrap) {
    wrap.style.display = currentUser && currentUser !== 'guest' ? '' : 'none';
  }
}
var tableSwappedOut = []; // 本次生成内被换掉的菜：换出去就不再换回来
function collectTableExclusions() {
  // 换菜状态：本次换出去的不应再换回（与身份无关，始终排除）
  const ids = tableSwappedOut.slice();
  // 已点排除（本会话各轮+购物车）：仅登录用户提供——游客无身份，不做已点排除（换桌/新客不继承他人记录）
  if (currentUser && currentUser !== 'guest') {
    try {
      JSON.parse(sessionStorage.getItem('lastOrderRounds') || '[]').forEach(function (r) {
        (r.items || []).forEach(function (it) {
          if (it && it.id) {
            ids.push(it.id);
          }
        });
      });
    } catch (e) {}
    getCart().forEach(function (c) {
      ids.push(c.id);
    });
  }
  return ids;
}
function collectTableParams() {
  const ps = parseInt($('table-party-size') ? $('table-party-size').value : '4', 10);
  const budget = parseFloat($('table-budget') ? $('table-budget').value : '80');
  const allergies = [];
  document.querySelectorAll('input[name="table-allergy"]:checked').forEach(function (cb) {
    allergies.push(cb.value);
  });
  const params = {
    partySize: ps,
    budgetPerPerson: isNaN(budget) ? 80 : budget,
    spiciness: $('table-spicy') ? $('table-spicy').value : '无',
    saltiness: $('table-saltiness') ? $('table-saltiness').value : '无',
    sweetness: $('table-sweetness') ? $('table-sweetness').value : '无',
    calorie: $('table-calorie') ? $('table-calorie').value : '无',
    religion: $('table-religion') ? $('table-religion').value : '无特殊要求',
    allergies: allergies,
  };
  const lt = ssGet('lockedTable');
  if (lt) {
    params.tableNumber = lt;
  }
  // 席面补菜模式(2026-11-23): 加菜面板进入时带补菜标记; avoidOrdered 由「避开已点的菜」开关控制(默认避开)
  const suppTable = ssGet('supplementTable');
  if (suppTable) {
    params.supplement = true;
    const avoidEl = document.getElementById('supplement-avoid');
    params.avoidOrdered = !(avoidEl && avoidEl.checked === false);
  }
  const excl = collectTableExclusions();
  if (excl.length) {
    params.excludeIds = excl;
  }
  const avoid = $('table-avoid-recent');
  if (avoid && avoid.checked && currentUser && currentUser !== 'guest') {
    params.avoidRecentDays = 7;
  }
  return params;
}
async function submitTableBuilder() {
  if (!currentUser) {
    currentUser = 'guest';
  }
  const params = collectTableParams();
  lastTableParams = params;
  const form = $('table-builder-form'),
    loading = $('table-builder-loading'),
    btn = $('table-generate-btn');
  if (form) {
    form.style.display = 'none';
  }
  if (loading) {
    loading.style.display = 'block';
  }
  if (btn) {
    btn.disabled = true;
  }
  try {
    const r = await safeFetch('/api/recommend/table', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(params),
    });
    const d = await r.json();
    if (d.success && Array.isArray(d.sets) && d.sets.length) {
      tableSets = d.sets;
      tableDrinksMode = null;
      // 起售+人数归一化: X个起 的按个卖菜按 max(起售量,人数) 计入席面总价(4人桌核桃包×4), 行上标 ×数量;
      // 束缚型规格(笼/碗/块)仍按 1 份, 与纸质菜单/加购口径一致
      const ps = (lastTableParams && lastTableParams.partySize) || 1;
      tableSets.forEach(function (s) {
        const adjusted = [];
        s.totalPrice = 0;
        s.dishes.forEach(function (d) {
          const min = minQtyOf(d);
          if (min > 1) {
            d._qty = tableDefaultQtyOf(d);
            adjusted.push(d.name + '×' + d._qty);
          }
          s.totalPrice = Math.round(((s.totalPrice || 0) + d.price * (d._qty || 1)) * 100) / 100;
        });
        (s.autoItems || []).forEach(function (d) {
          s.totalPrice = Math.round(((s.totalPrice || 0) + d.price * d.qty) * 100) / 100;
        });
        s.perPerson = ps ? Math.round((s.totalPrice / ps) * 100) / 100 : s.totalPrice;
        s._adjusted = adjusted;
      });
      tableSwappedOut = [];
      // 席面数据飞轮(2026-11-05): 响应带的 logId+nonce 供采纳上报回链服务端 table_set_log
      lastTableMeta = {
        excludedOrdered: d.excludedOrdered || 0,
        excludedBlack: d.excludedBlack || 0, // 拉黑排除数(2026-11-05): 席面页标注让顾客可见
        usedProfile: !!d.usedProfile,
        logId: d.tableLogId || null,
        nonce: d.tableNonce || '',
      };
      renderTableSets();
      showSection('table-result-section');
    } else {
      showMessage('生成失败', esc(d.error || '请稍后再试'));
    }
  } catch (e) {
    showMessage('网络错误', '生成一桌菜失败，请检查网络后重试');
  } finally {
    if (form) {
      form.style.display = '';
    }
    if (loading) {
      loading.style.display = 'none';
    }
    if (btn) {
      btn.disabled = false;
    }
  }
}
function renderTableSets() {
  const box = $('table-result-container');
  if (!box) {
    return;
  }
  if (!tableSets.length) {
    box.innerHTML =
      '<p class="py-4 text-center" style="color:var(--text-light);letter-spacing:2px;">尚未设席，先去配置一下吧。</p>';
    return;
  }
  let notesHtml = '';
  if (lastTableMeta) {
    const notes = [];
    if (lastTableMeta.excludedOrdered > 0) {
      notes.push('已自动避开本桌已点/购物车中的 ' + lastTableMeta.excludedOrdered + ' 道菜');
    }
    if (lastTableMeta.excludedBlack > 0) {
      notes.push('已按您的拉黑排除 ' + lastTableMeta.excludedBlack + ' 道菜'); // 拉黑排除标注(2026-11-05)
    }
    if (lastTableMeta.usedProfile) {
      notes.push('已结合你的口味档案');
    }
    if (notes.length) {
      notesHtml =
        '<div class="mb-2 text-center" style="font-size:0.82rem;color:var(--text-light);letter-spacing:1px;"><span class="tang-orn">◈</span>' +
        esc(notes.join(' · ')) +
        '<span class="tang-orn">◈</span></div>';
    }
  }
  const styleColors = { 家常版: 'var(--gold)', 宴请版: 'var(--primary-accent)', 打卡版: '#8e44ad' };
  box.innerHTML =
    notesHtml +
    tableSets
      .map(function (s, si) {
        const color = styleColors[s.style] || 'var(--gold)';
        const rows = s.dishes
          .map(function (d) {
            const q = d._qty || 1;
            const stepper =
              '<div class="d-flex align-items-center justify-content-end gap-1" style="width:96px;">' +
              '<button class="btn btn-sm table-qty-minus" data-set="' +
              si +
              '" data-id="' +
              d.id +
              '" title="减少" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:transparent;border:1px solid var(--gold);color:var(--gold);font-size:0.95rem;' +
              (q <= 1 ? 'opacity:0.35;' : '') +
              '">−</button>' +
              '<span style="min-width:34px;text-align:center;font-size:0.95rem;font-weight:600;">' +
              q +
              '</span>' +
              '<button class="btn btn-sm table-qty-plus" data-set="' +
              si +
              '" data-id="' +
              d.id +
              '" title="增加" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:var(--gold);border:none;color:#fff;font-size:0.95rem;">＋</button>' +
              '</div>';
            return (
              '<div class="d-flex align-items-center gap-2 py-2 tsc-row" style="border-bottom:1px solid rgba(201,169,110,0.14);">' +
              '<span style="cursor:pointer;flex:0 0 auto;" title="查看详情" onclick="showDishDetail(' +
              d.id +
              ', true)">' +
              dishImg(d.image_url, 52, d.name) +
              '</span>' +
              '<div class="flex-grow-1 tsc-name" style="min-width:0;">' +
              '<div class="dish-name-serif" onclick="showDishDetail(' +
              d.id +
              ', true)" style="cursor:pointer;" title="查看详情">' +
              esc(dishNameOf(d)) +
              '<span class="ms-2" style="font-size:0.73rem;color:var(--text-light);">' +
              esc(catNameOf(d.category)) +
              ' · ' +
              esc(d.spiciness) +
              (d.serving ? ' · ' + esc(d.serving) : '') +
              '</span></div>' +
              '<div style="font-size:0.78rem;color:var(--text-light);letter-spacing:0.3px;">' +
              esc(d.reason) +
              '</div>' +
              '</div>' +
              '<div class="tsc-controls d-flex align-items-center gap-2" style="margin-left:auto;">' +
              '<div class="text-nowrap dish-name-serif" style="font-size:0.95rem;color:var(--primary-accent);">' +
              esc(formatPrice(d)) +
              '</div>' +
              stepper +
              // 换/加/✕ 包成一个不可拆的动作组(2026-11-30): 窄屏下控件组折行时按「价格+步进」「换 加 ✕」
              // 两组整齐换行, 而不是把"换"留在上一行、"加/✕"孤零零掉下去
              '<span class="tsc-actions" style="display:inline-flex;align-items:center;gap:8px;flex:0 0 auto;">' +
              '<button class="btn btn-sm table-swap-btn" data-set="' +
              si +
              '" data-id="' +
              d.id +
              '" data-pool="' +
              esc(d.pool) +
              '" title="换一道" style="background:transparent;border:1px solid var(--gold);color:var(--gold);border-radius:14px;padding:2px 10px;font-size:0.78rem;white-space:nowrap;"><i class="bi bi-arrow-repeat"></i> 换</button>' +
              '<button class="btn btn-sm table-addone-btn" data-set="' +
              si +
              '" data-id="' +
              d.id +
              '" title="单点加购" style="background:transparent;border:1px solid rgba(201,169,110,0.5);color:var(--text);border-radius:14px;padding:2px 10px;font-size:0.78rem;white-space:nowrap;"><i class="bi bi-plus-lg"></i> 加</button>' +
              // 不要这道(2026-11-26): 从方案移除, 可在其他菜的「换」里选回(悬停变红见 styles.css .table-remove-btn)
              '<button class="btn btn-sm table-remove-btn" data-set="' +
              si +
              '" data-id="' +
              d.id +
              '" title="不要这道" aria-label="不要这道" style="background:transparent;border:none;color:var(--text-light);border-radius:50%;width:26px;height:26px;padding:0;font-size:0.85rem;line-height:1;flex:0 0 auto;">✕</button>' +
              '</span>' +
              '</div>' +
              '</div>'
            );
          })
          .join('');
        const overTag = s.overBudget
          ? '<span class="badge rounded-pill ms-1" style="background:rgba(192,57,43,0.12);color:var(--primary-accent);font-size:0.7rem;">略超预算</span>'
          : '';
        const autoRows = (s.autoItems || [])
          .map(function (d) {
            return (
              '<div class="d-flex align-items-center gap-2 py-2 tsc-row" style="border-bottom:1px solid rgba(201,169,110,0.14);">' +
              '<span style="cursor:pointer;flex:0 0 auto;" title="查看详情" onclick="showDishDetail(' +
              d.id +
              ', true)">' +
              dishImg(d.image_url, 52, d.name) +
              '</span>' +
              '<div class="flex-grow-1 tsc-name" style="min-width:0;">' +
              '<div class="dish-name-serif" onclick="showDishDetail(' +
              d.id +
              ', true)" style="cursor:pointer;" title="查看详情">' +
              esc(dishNameOf(d)) +
              '<span class="ms-2" style="font-size:0.72rem;color:var(--gold);border:1px solid rgba(201,169,110,0.5);border-radius:10px;padding:1px 8px;">默认按人数 · 可自由加减</span></div>' +
              '<div style="font-size:0.78rem;color:var(--text-light);letter-spacing:0.3px;">' +
              (d.qty === 0 ? '本套不加米饭' : '配饭不参与推荐，已计入总价') +
              '，加购后仍可在购物车增减</div>' +
              '</div>' +
              '<div class="tsc-controls d-flex align-items-center gap-2" style="margin-left:auto;">' +
              '<div class="text-nowrap dish-name-serif" style="font-size:0.95rem;color:var(--primary-accent);">' +
              esc(formatPrice(d)) +
              '×' +
              d.qty +
              '</div>' +
              '<div class="d-flex align-items-center justify-content-end gap-1" style="width:126px;">' +
              '<button class="btn btn-sm table-rice-minus" data-set="' +
              si +
              '"' +
              (d.qty <= 0 ? ' disabled' : '') +
              ' style="width:30px;height:30px;line-height:1;padding:0;border-radius:50%;background:transparent;border:1px solid var(--gold);color:var(--gold);font-size:1rem;">−</button>' +
              '<span style="min-width:26px;text-align:center;font-size:0.95rem;">' +
              d.qty +
              '</span>' +
              '<button class="btn btn-sm table-rice-plus" data-set="' +
              si +
              '" style="width:30px;height:30px;line-height:1;padding:0;border-radius:50%;background:linear-gradient(135deg,var(--primary-accent),var(--primary-dark));border:none;color:#fff;font-size:1rem;">＋</button>' +
              '</div>' +
              '</div>' +
              '</div>'
            );
          })
          .join('');
        // 已选饮品行（"去选饮品"入口加入的，数量以购物车实时为准，含在席面总计中，可在席面上步进调整）
        const drinkRows = (s.chosenDrinkIds || [])
          .map(function (id) {
            const c = getCart().find(function (x) {
              return x.id === id;
            });
            if (!c) {
              return '';
            }
            const q = c.qty || 1;
            let _cd = null;
            for (let _ci = 0; _ci < dishData.length; _ci++) {
              if (dishData[_ci].id === c.id) {
                _cd = dishData[_ci];
                break;
              }
            }
            const _cn = _cd ? dishNameOf(_cd) : c.name;
            return (
              '<div class="d-flex align-items-center gap-2 py-2 tsc-row" style="border-bottom:1px solid rgba(201,169,110,0.14);">' +
              dishImg(c.image, 52, c.name) +
              '<div class="flex-grow-1 tsc-name" style="min-width:0;">' +
              '<div class="dish-name-serif">🍹 ' +
              esc(_cn) +
              '<span class="ms-2" style="font-size:0.73rem;color:var(--text-light);">已选饮品</span></div>' +
              '</div>' +
              '<div class="tsc-controls d-flex align-items-center gap-2" style="margin-left:auto;">' +
              '<div class="text-nowrap dish-name-serif" style="font-size:0.95rem;color:var(--primary-accent);">' +
              esc(formatPrice(c.price)) +
              '</div>' +
              '<div class="d-flex align-items-center justify-content-end gap-1" style="width:96px;">' +
              '<button class="btn btn-sm table-drink-minus" data-id="' +
              c.id +
              '" title="减少" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:transparent;border:1px solid var(--gold);color:var(--gold);font-size:0.95rem;">−</button>' +
              '<span style="min-width:34px;text-align:center;font-size:0.95rem;font-weight:600;">' +
              q +
              '</span>' +
              '<button class="btn btn-sm table-drink-plus" data-id="' +
              c.id +
              '" title="增加" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:var(--gold);border:none;color:#fff;font-size:0.95rem;">＋</button>' +
              '</div>' +
              '</div>' +
              '</div>'
            );
          })
          .join('');
        return (
          '<div class="card mb-4 shadow-sm table-set-card" style="border:1px solid rgba(201,169,110,0.35);background:var(--cream);">' +
          '<div class="card-header d-flex justify-content-between align-items-center flex-wrap gap-2" style="border:none;">' +
          '<div class="d-flex align-items-center flex-wrap gap-2">' +
          // 徽章字色(2026-11-30 a11y): 金色底(家常版)配浅色字对比度不足(Lighthouse color-contrast)。
          // 必须用类而不是内联 color: 深色模式有一条规则把内联深色字翻成浅色([style*="color:#1a0f0a"] !important),
          // 内联写深色在深色主题下必然失效。字色定义见 styles.css .tang-tag-dark
          '<span class="badge tang-tag' +
          (s.style === '家常版' ? ' tang-tag-dark' : '') +
          '" style="background:' +
          color +
          ';font-size:0.85rem;">' +
          (menuLang === 'en'
            ? { 家常版: 'Home-style', 宴请版: 'Banquet', 打卡版: 'Check-in' }[s.style] || s.style
            : esc(s.style)) +
          '</span>' +
          overTag +
          '<span style="font-size:0.85rem;letter-spacing:0.5px;">' +
          (menuLang === 'en'
            ? s.dishes.length +
              ' dishes · Feast total <strong class="table-total">' +
              esc(formatPrice(s.totalPrice)) +
              '</strong> · ' +
              esc(formatPrice(s.perPerson)) +
              ' per person'
            : '共 ' +
              s.dishes.length +
              ' 道 · 席面总计 <strong class="table-total">' +
              esc(formatPrice(s.totalPrice)) +
              '</strong> · 人均 ' +
              esc(formatPrice(s.perPerson))) +
          '</span></div>' +
          '<div class="d-flex gap-2">' +
          '<button class="btn btn-sm table-drinks-btn" data-set="' +
          si +
          '" title="跳转到饮料酒水分类" style="background:transparent;border:1px solid var(--gold);color:var(--gold);border-radius:20px;padding:4px 14px;font-size:0.82rem;letter-spacing:2px;"><i class="bi bi-cup-straw me-1"></i>去选饮品</button>' +
          '<button class="btn btn-sm table-share-btn" data-set="' +
          si +
          '" title="生成分享图" style="background:transparent;border:1px solid var(--gold);color:var(--gold);border-radius:20px;padding:4px 14px;font-size:0.82rem;letter-spacing:2px;"><i class="bi bi-image me-1"></i>分享图</button>' +
          '<button class="btn btn-sm table-addall-btn" data-set="' +
          si +
          '" style="background:linear-gradient(135deg,var(--primary-accent),var(--primary-dark));color:#fff;border:1px solid rgba(201,169,110,0.55);border-radius:20px;padding:4px 18px;font-size:0.85rem;letter-spacing:2px;font-family:\'Noto Serif SC\',serif;"><i class="bi bi-cart-plus me-1"></i>整体加购</button>' +
          '</div>' +
          '</div>' +
          '<div class="card-body py-2">' +
          rows +
          autoRows +
          drinkRows +
          // 加一道菜(2026-11-26 用户需求: 能减就能加): 复用换菜候选弹窗(候选按剩余预算标注"超档位"), 选中即并入本套方案
          '<button class="btn btn-sm table-adddish-btn" data-set="' +
          si +
          '" style="width:100%;margin-top:8px;background:transparent;border:1px dashed rgba(201,169,110,0.55);color:var(--gold);border-radius:10px;padding:7px 0;font-size:0.82rem;letter-spacing:2px;font-weight:600;">＋ ' +
          L('加一道菜', 'Add a dish') +
          '</button>' +
          '</div>' +
          '</div>'
        );
      })
      .join('');
}
async function swapTableDish(si, dishId, pool, btn, inId) {
  const s = tableSets[si];
  if (!s) {
    return;
  }
  // 排除集=桌上现有菜+本会话已点/购物车（tableNumber 由 lastTableParams 带给服务端再查进行中订单）
  // 换出历史(tableSwappedOut)不进排除集——2026-11-18 弹窗选菜后, 顾客点名换回是明确意愿, 服务端按 inId 放行
  const excl = s.dishes
    .map(function (d) {
      return d.id;
    })
    .concat(
      collectTableExclusions().filter(function (id) {
        return tableSwappedOut.indexOf(id) < 0;
      })
    );
  const outDish = s.dishes.find(function (x) {
    return x.id === dishId;
  });
  const params = Object.assign({}, lastTableParams || collectTableParams(), {
    pool: pool,
    excludeIds: excl,
    outId: dishId,
    style: s.key,
    planTotal: s.totalPrice,
    outPrice: outDish ? outDish.price || 0 : 0,
  });
  if (inId) {
    params.inId = inId;
  }
  const ps = (lastTableParams && lastTableParams.partySize) || 1;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="bi bi-hourglass-split"></i>';
  }
  try {
    const r = await safeFetch('/api/recommend/table/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(params),
    });
    const d = await r.json();
    if (d.success && d.dish) {
      const idx = s.dishes.findIndex(function (x) {
        return x.id === dishId;
      });
      if (idx > -1) {
        const old = s.dishes[idx];
        if (tableSwappedOut.indexOf(old.id) < 0) {
          tableSwappedOut.push(old.id);
        }
        const newMin = tableDefaultQtyOf(d.dish);
        d.dish._qty = newMin;
        s.dishes[idx] = d.dish;
        const oldQty = old._qty || 1;
        s.totalPrice =
          Math.round((s.totalPrice - (old.price || 0) * oldQty + (d.dish.price || 0) * newMin) * 100) / 100;
        s.perPerson = Math.round((s.totalPrice / ps) * 100) / 100;
        s.overBudget = s.totalPrice > (lastTableParams ? lastTableParams.budgetPerPerson * ps : s.totalPrice);
      }
      renderTableSets();
    } else {
      showMessage(L('换菜失败', 'Swap failed'), esc(d.error || '请稍后再试'));
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-arrow-repeat"></i> ' + L('换', 'Swap');
      }
    }
  } catch (e) {
    showMessage(L('换菜失败', 'Swap failed'), L('请重试', 'Please retry'));
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="bi bi-arrow-repeat"></i> ' + L('换', 'Swap');
    }
  }
}
// 席面「加一道」(2026-11-26 用户需求: 既然能减一道, 也要能加一道)。
// 复用换菜候选接口: 不传 outId(没有换出菜), outPrice=0 → 服务端 maxSwapIn=剩余预算, 候选按"超档位"标注;
// 选中后并入本套方案(不换出任何菜), 总价/人均/预算角标实时重算, 与移除/换菜同一条重算链路。
async function addTableDishFromCandidate(si, inId, pool) {
  const s = tableSets[si];
  if (!s) return;
  const excl = s.dishes
    .map(function (d) {
      return d.id;
    })
    .concat(
      collectTableExclusions().filter(function (id) {
        return tableSwappedOut.indexOf(id) < 0;
      })
    );
  const params = Object.assign({}, lastTableParams || collectTableParams(), {
    pool: pool,
    excludeIds: excl,
    inId: inId,
    style: s.key,
    planTotal: s.totalPrice,
    outPrice: 0,
  });
  const ps = (lastTableParams && lastTableParams.partySize) || 1;
  try {
    const r = await safeFetch('/api/recommend/table/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(params),
    });
    const d = await r.json();
    if (d.success && d.dish) {
      d.dish._qty = tableDefaultQtyOf(d.dish);
      s.dishes.push(d.dish);
      recalcTableSetTotals(s);
      s.overBudget = lastTableParams ? s.totalPrice > lastTableParams.budgetPerPerson * ps : s.overBudget;
      renderTableSets();
      showToast(
        L(
          '已加「' + dishNameOf(d.dish) + '」，席面共 ' + s.dishes.length + ' 道',
          'Added "' + (d.dish.name_en || d.dish.name) + '" — ' + s.dishes.length + ' dishes now'
        )
      );
    } else {
      showMessage(L('加菜失败', 'Add failed'), esc(d.error || L('请稍后再试', 'Please retry')));
    }
  } catch (e) {
    showMessage(L('网络错误', 'Network error'), L('请稍后再试', 'Please retry'));
  }
}
// 换菜弹窗(2026-11-18): 单击盲换 → 弹窗列同位置候选, 顾客自选; 曾换出的菜可再选回
// 2026-11-18 跨池标签(用户需求: 同位置都不满意时换别的类): 顶部池标签 本位置/热菜/凉菜/小吃 可切换,
// 换入他池菜后该行归新池, 行上"换"按钮后续自动按新池出候选
// 2026-11-26 加一道(mode='add'): 同一弹窗/同一候选接口复用——无换出菜、候选按剩余预算标"超档位", 确认按钮=加入
const SWAP_POOL_TABS = [
  ['signature', '招牌'],
  ['hot', '热菜'],
  ['cold', '凉菜'],
  ['staple', '小吃'],
];
const swapScrollByPool = {}; // 各池候选列表的滚动位置记忆(切标签往返不丢)
function openSwapModal(si, dishId, pool, mode) {
  const s = tableSets[si];
  if (!s) return;
  const isAdd = mode === 'add';
  const outDish = isAdd
    ? null
    : s.dishes.find(function (x) {
        return x.id === dishId;
      });
  const swapped = tableSwappedOut.slice();
  // 候选列表的排除集不含换出历史——曾换出的菜要在列表里出现(标记后可选回)
  const excl = s.dishes
    .map(function (d) {
      return d.id;
    })
    .concat(
      collectTableExclusions().filter(function (id) {
        return swapped.indexOf(id) < 0;
      })
    );
  const baseParams = Object.assign({}, lastTableParams || collectTableParams(), {
    excludeIds: excl,
    style: s.key,
    planTotal: s.totalPrice,
    outPrice: isAdd ? 0 : outDish ? outDish.price || 0 : 0,
    swappedOutIds: swapped,
  });
  if (!isAdd) {
    baseParams.outId = dishId;
  }
  let curPool = pool;
  // 加菜语境的剩余预算(候选"超档位"角标 = 价格 > 剩余预算)
  const ps = (lastTableParams && lastTableParams.partySize) || 1;
  const remainBudget = lastTableParams ? Math.round((lastTableParams.budgetPerPerson * ps - s.totalPrice) * 100) / 100 : null;
  openSwapModalRender(outDish, {
    add: isAdd,
    styleName: { home: '家常版', banquet: '宴请版', checkin: '打卡版' }[s.key] || s.style || '',
    remainBudget: remainBudget,
  });
  const listBox = document.getElementById('swap-modal-list');
  const tabsBox = document.getElementById('swap-modal-tabs');
  function renderTabs() {
    tabsBox.innerHTML = SWAP_POOL_TABS.map(function (t) {
      const active = t[0] === curPool;
      return (
        '<button class="swap-pool-tab" data-pool="' +
        t[0] +
        '" style="background:' +
        (active ? 'var(--primary-accent)' : 'transparent') +
        ';color:' +
        (active ? '#fff' : 'var(--text-light)') +
        ';border:1px solid ' +
        (active ? 'var(--primary-accent)' : 'rgba(201,169,110,0.5)') +
        ';border-radius:16px;padding:2px 14px;font-size:0.76rem;cursor:pointer;white-space:nowrap;">' +
        (t[0] === pool && !isAdd ? t[1] + '·本位置' : t[1]) +
        '</button>'
      );
    }).join('');
    tabsBox.querySelectorAll('.swap-pool-tab').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.pool === curPool) return;
        // 离开当前池前先记住它的浏览位置(再切回来时还原)
        swapScrollByPool[curPool] = listBox.scrollTop;
        curPool = b.dataset.pool;
        renderTabs();
        load();
      });
    });
  }
  function load() {
    listBox.innerHTML =
      '<div style="text-align:center;padding:24px 0;color:var(--text-light);font-size:0.85rem;"><i class="bi bi-hourglass-split"></i> ' +
      L('正在挑选候选…', 'Loading candidates…') +
      '</div>';
    safeFetch('/api/recommend/table/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(Object.assign({}, baseParams, { pool: curPool, list: true })),
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (d) {
        if (!d.success || !Array.isArray(d.candidates) || !d.candidates.length) {
          listBox.innerHTML =
            '<div style="text-align:center;padding:24px 0;color:var(--text-light);font-size:0.85rem;">' +
            esc(d.error || L('这个位置已经没有可换的菜了', 'No more dishes for this slot')) +
            '</div>';
          return;
        }
        // 单行渲染器(分组循环会引用, 须先定义)
        const rowHtml = function (c) {
        // image_url 有三种形态: 图片路径(/或http) / emoji占位(🧆🥥等, 数据库自建菜常见) / 空——
        // emoji 与空都渲染成占位瓷砖, 不可塞进 <img src>(加载失败被 onerror 隐藏后会整块空白, 2026-11-18 用户反馈)
        const isPath = c.image_url && (c.image_url.indexOf('/') === 0 || c.image_url.indexOf('http') === 0);
        const emojiTile = function (e) {
          return (
            '<span style="width:46px;height:46px;border-radius:8px;background:rgba(201,169,110,0.15);display:inline-flex;align-items:center;justify-content:center;font-size:1.5rem;flex:0 0 auto;">' +
            e +
            '</span>'
          );
        };
        const img = isPath
          ? '<img src="' +
            esc(c.image_url) +
            '" alt="' +
            esc(c.name) +
            '" loading="lazy" style="width:46px;height:46px;border-radius:8px;object-fit:cover;flex:0 0 auto;">'
          : emojiTile(esc(c.image_url || '🍽️'));
            const badges =
              (c.swappedOut
                ? '<span style="font-size:0.68rem;background:rgba(201,169,110,0.18);color:var(--gold);border-radius:10px;padding:1px 8px;">' +
                  L('曾换出·可选回', 'Swapped out') +
                  '</span>'
                : '') +
              (c.inBudget
                ? ''
                : '<span style="font-size:0.68rem;background:rgba(192,57,43,0.12);color:var(--primary-accent);border-radius:10px;padding:1px 8px;">' +
                  L('超档位', 'Over budget') +
                  '</span>') +
              ((typeof getCart === 'function' ? getCart() : []).some(function (x) { return x.id === c.id; })
                ? '<span style="font-size:0.68rem;background:rgba(39,174,96,0.14);color:#27ae60;border-radius:10px;padding:1px 8px;">' +
                  L('已在购物车', 'In cart') +
                  '</span>'
                : '') +
              (c.matchPct > 0
                ? '<span style="font-size:0.68rem;color:var(--text-light);">AI ' + c.matchPct + '%</span>'
                : '');
        // 2026-11-18 交互细化: 整行点击不再直接换——图/名/详情按钮看详情卡(叠在候选列表上层),
        // 右侧"换入"按钮才执行换; 顾客先了解后决定, 两步分离不误触
        return (
          '<div class="swap-candidate-row" data-set="' +
          si +
          '" data-id="' +
          c.id +
          '" data-pool="' +
          esc(curPool) +
          '"' +
          ' style="display:flex;align-items:center;gap:10px;padding:9px 10px;border-bottom:1px dashed rgba(201,169,110,0.3);">' +
          '<span class="swap-detail-open" data-dish="' +
          c.id +
          '" role="button" tabindex="0" title="' +
          L('查看详情', 'View details') +
          '" style="display:flex;align-items:center;gap:10px;flex:0 1 auto;min-width:0;cursor:pointer;">' +
          img +
          '<span style="min-width:0;">' +
          '<span style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="swap-detail-open-name" style="font-weight:600;font-size:0.9rem;">' +
          esc(c.name) +
          '</span>' +
          '<span style="font-size:0.72rem;color:var(--text-light);">' +
          esc(c.category || '') +
          (c.spiciness && c.spiciness !== '不辣' ? ' · ' + esc(c.spiciness) : '') +
          '</span>' +
          badges +
          '</span>' +
          '<span style="display:block;font-size:0.75rem;color:var(--text-light);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
          esc(c.reason || '') +
          '</span>' +
          '</span>' +
          '</span>' +
          '<div style="flex:0 0 auto;margin-left:auto;display:flex;flex-direction:column;align-items:center;gap:5px;">' +
          '<div class="dish-name-serif" style="color:var(--primary-accent);font-size:0.92rem;">' +
          esc(formatPrice(c)) +
          '</div>' +
          '<div style="display:flex;gap:6px;">' +
          '<button class="btn btn-sm swap-detail-open" data-dish="' +
          c.id +
          '" title="' +
          L('查看详情', 'View details') +
          '" style="width:52px;height:24px;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:1px solid rgba(201,169,110,0.5);color:var(--text-light);border-radius:14px;padding:0;font-size:0.72rem;white-space:nowrap;">' +
          L('详情', 'Info') +
          '</button>' +
          '<button class="btn btn-sm swap-confirm-btn" title="' +
          (isAdd ? L('加入这道', 'Add this dish') : L('换入这道', 'Swap in this dish')) +
          '" style="width:52px;height:24px;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(135deg,var(--primary-accent),var(--primary-dark));color:#fff;border:none;border-radius:14px;padding:0;font-size:0.72rem;font-weight:600;white-space:nowrap;">' +
          (isAdd ? L('加入', 'Add') : L('换入', 'Swap in')) +
          '</button>' +
          '</div>' +
          '</div>' +
          '</div>'
        );
        };
        // 分类分段(2026-11-18 用户需求): 热菜标签含传承陕菜/热销/海鲜/时蔬多子类, 按子类插分割线分组;
        // 组间顺序=各组最高分位次(强类在前), 组内保持 AI 分降序; 单一分类的标签(招牌/凉菜/小吃)只有一段不渲染分割线
        const groups = [];
        d.candidates.forEach(function (c) {
          const cat = c.category || L('其他', 'Others');
          let g = null;
          for (const gg of groups) {
            if (gg.cat === cat) {
              g = gg;
              break;
            }
          }
          if (!g) {
            g = { cat, items: [] };
            groups.push(g);
          }
          g.items.push(c);
        });
        const dividerHtml = function (cat, n) {
          return (
            '<div style="display:flex;align-items:center;gap:8px;padding:12px 2px 6px;">' +
            '<span style="font-size:0.74rem;color:var(--gold);letter-spacing:2px;font-weight:600;white-space:nowrap;">' +
            esc(cat) +
            ' · ' +
            n +
            L(' 道', ' dishes') +
            '</span>' +
            '<span style="flex:1;border-top:1px dashed rgba(201,169,110,0.35);"></span>' +
            '</div>'
          );
        };
        let html = '';
        groups.forEach(function (g) {
          if (groups.length > 1) {
            html += dividerHtml(g.cat, g.items.length);
          }
          html += g.items.map(rowHtml).join('');
        });
        // 滚动位置还原: 该池上次浏览到的位置(首次进入该池=顶部)
        const keepScroll = swapScrollByPool[curPool] || 0;
        listBox.innerHTML = html;
        listBox.scrollTop = keepScroll;
        // 图片加载失败(路径失效)的兜底: 换成 emoji 占位瓷砖
        listBox.querySelectorAll('.swap-candidate-row img').forEach(function (im) {
          im.addEventListener('error', function () {
            const tile = document.createElement('span');
            tile.style.cssText = 'width:46px;height:46px;border-radius:8px;background:rgba(201,169,110,0.15);display:inline-flex;align-items:center;justify-content:center;font-size:1.5rem;flex:0 0 auto;';
            tile.textContent = '🍽️';
            im.replaceWith(tile);
          });
        });
        // 详情入口: 图/名/详情按钮 → 菜品详情卡(Bootstrap z 层高于换菜弹窗, 关闭后回到候选列表); 席面语境按钮=单独添加
        listBox.querySelectorAll('.swap-detail-open').forEach(function (el) {
          el.addEventListener('click', function () {
            if (typeof showDishDetail === 'function') showDishDetail(parseInt(el.dataset.dish, 10), true);
          });
        });
        // 换入/加入: 仅右侧按钮触发; pool=当前标签池——跨池换入后该行归新池, 后续换菜自动按新池出候选
        listBox.querySelectorAll('.swap-confirm-btn').forEach(function (btnEl) {
          btnEl.addEventListener('click', function () {
            const row = btnEl.closest('.swap-candidate-row');
            const inId = parseInt(row.dataset.id, 10);
            const siNow = parseInt(row.dataset.set, 10);
            closeSwapModal();
            if (isAdd) {
              addTableDishFromCandidate(siNow, inId, curPool);
            } else {
              swapTableDish(siNow, dishId, curPool, null, inId);
            }
          });
        });
      })
      .catch(function () {
        listBox.innerHTML =
          '<div style="text-align:center;padding:24px 0;color:var(--text-light);font-size:0.85rem;">' +
          L('网络错误，请重试', 'Network error, please retry') +
          '</div>';
      });
  }
  renderTabs();
  load();
}
function openSwapModalRender(outDish, ctx) {
  ctx = ctx || {};
  const isAdd = !!ctx.add;
  let modal = document.getElementById('swap-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'swap-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.style.cssText =
      'position:fixed;inset:0;z-index:1040;display:none;align-items:center;justify-content:center;background:rgba(20,10,5,0.62);';
    modal.innerHTML =
      '<div id="swap-modal-box" style="background:var(--cream,#fdf6f0);border:1.5px solid var(--gold,#c9a96e);border-radius:14px;width:min(560px,92vw);max-height:82vh;display:flex;flex-direction:column;box-shadow:0 12px 40px rgba(0,0,0,0.4);">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px 10px;border-bottom:1px solid rgba(201,169,110,0.35);gap:10px;">' +
      '<div><div id="swap-modal-title" style="font-family:\'Noto Serif SC\',serif;font-weight:600;font-size:1.02rem;color:var(--primary);"></div>' +
      '<div id="swap-modal-sub" style="font-size:0.78rem;color:var(--text-light);"></div></div>' +
      '<button id="swap-modal-close" aria-label="关闭" style="background:transparent;border:1px solid rgba(201,169,110,0.5);border-radius:50%;width:30px;height:30px;color:var(--text);font-size:1rem;cursor:pointer;flex:0 0 auto;">×</button>' +
      '</div>' +
      '<div id="swap-modal-tabs" style="display:flex;gap:6px;padding:10px 14px 0;flex-wrap:wrap;"></div>' +
      '<div id="swap-modal-list" style="overflow-y:auto;padding:6px 14px 12px;"></div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeSwapModal();
    });
    document.getElementById('swap-modal-close').addEventListener('click', closeSwapModal);
  }
  // 标题/副标题每次打开都按当前语境与语言重设(弹窗 DOM 只建一次, 不能把文案冻在首次打开的语种上)
  document.getElementById('swap-modal-title').textContent = isAdd ? L('加一道', 'Add a dish') : L('换一道', 'Swap a dish');
  const sub = document.getElementById('swap-modal-sub');
  if (isAdd) {
    const remain = ctx.remainBudget;
    const remainTxt =
      typeof remain === 'number'
        ? remain > 0
          ? L('预算还剩约 ' + formatPrice(remain), 'budget left ~ ¥' + remain)
          : L('已超出预算，加菜会再超一些', 'over budget already')
        : '';
    sub.innerHTML =
      L('给「', 'Add one dish to "') +
      esc(ctx.styleName || '') +
      L('」再加一道菜', '"') +
      (remainTxt ? ' · ' + esc(remainTxt) : '') +
      ' · ' +
      L('可切下方分类标签浏览', 'switch the category tabs to browse');
  } else {
    sub.innerHTML =
      L('把', 'Replace') +
      ' <strong id="swap-modal-dish"></strong> ' +
      L('换成另一道菜 · 不满意本位置可切下方分类标签跨类选', 'with another dish · switch the category tabs to browse other pools');
    const nm = outDish ? (typeof dishNameOf === 'function' ? dishNameOf(outDish) : outDish.name) || '' : '';
    document.getElementById('swap-modal-dish').textContent = nm;
  }
  modal.style.display = 'flex';
  focusCustomModal(modal, 'swap-modal-close');
}
function closeSwapModal() {
  const modal = document.getElementById('swap-modal');
  if (!modal) return;
  modal.style.display = 'none';
  restoreCustomModalFocus(modal);
}
// 自定义弹窗焦点规范(2026-11-26): 打开时把焦点移入弹窗(键盘/读屏用户落在关闭钮上), 关闭时还给触发元素。
// Esc 关闭统一由 core.js 的全局仲裁器处理——旧的 bindModalEsc 是 document 级监听, 会与详情卡的原生 Esc
// 叠加(详情卡叠在换菜弹窗上时, 一次 Esc 把两层一起关掉, 实测), 已移除。
function focusCustomModal(modal, closeBtnId) {
  if (!modal) return;
  modal._prevFocus = document.activeElement;
  const xb = document.getElementById(closeBtnId);
  if (xb) {
    try {
      xb.focus({ preventScroll: true });
    } catch (e) {}
  }
}
function restoreCustomModalFocus(modal) {
  if (!modal) return;
  const prev = modal._prevFocus;
  modal._prevFocus = null;
  if (prev && prev !== document.body && document.contains(prev) && !prev.closest('[inert]')) {
    try {
      prev.focus({ preventScroll: true });
    } catch (e) {}
  }
}
// ═══ 席面配饮弹窗(2026-11-19): 去选饮品从跳转菜单页改为弹窗直选(用户反馈跳转体验差) ═══
// 候选=全部在售饮品, 数据源 window.dishData 本地零请求; 按子系列 tags(特调/花酒/茶饮/一醉千年/葡萄酒/液体面包/缤纷)分段;
// 加入前设 tableDrinksMode=si → addToCart 自动登记 chosenDrinkIds(globals.js 既有链路), 席面卡已选饮品行/总计实时联动;
// 已选行在弹窗内显示 −/数量/＋ 步进(购物车为真相源), 数量到 0 移除并撤登记; 关闭弹窗时 tableDrinksMode 复位,
// 之后在菜单页手动加购饮品不再被挂到席面(保持既有行为)。
const DRINK_SUB_EMOJI = {
  特调饮品: '🍸',
  花酒天地: '🥂',
  茶饮: '🍵',
  一醉千年: '🏺',
  葡萄酒: '🍷',
  液体面包: '🍺',
  缤纷饮品: '🍹',
};
const DRINK_SUBS_LIST = Object.keys(DRINK_SUB_EMOJI);
function openDrinksModal(si) {
  const s = window.tableSets && window.tableSets[si];
  if (!s) return;
  // 弹窗打开即进入配饮模式: 期间任何饮品加购自动挂到本席
  tableDrinksMode = si;
  let modal = document.getElementById('drinks-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'drinks-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.style.cssText =
      'position:fixed;inset:0;z-index:1040;display:none;align-items:center;justify-content:center;background:rgba(20,10,5,0.62);';
    modal.innerHTML =
      '<div style="background:var(--cream,#fdf6f0);border:1.5px solid var(--gold,#c9a96e);border-radius:14px;width:min(560px,92vw);max-height:82vh;display:flex;flex-direction:column;box-shadow:0 12px 40px rgba(0,0,0,0.4);">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px 10px;border-bottom:1px solid rgba(201,169,110,0.35);gap:10px;">' +
      '<div><div style="font-family:\'Noto Serif SC\',serif;font-weight:600;font-size:1.02rem;color:var(--primary);">🍹 ' +
      L('配饮品', 'Pick drinks') +
      '</div>' +
      '<div style="font-size:0.78rem;color:var(--text-light);">' +
      L('为', 'For') +
      ' <strong id="drinks-modal-set"></strong> ' +
      L('选饮品 · 已选件数实时计入席面总计', '· picks count into the feast total live') +
      '</div></div>' +
      '<button id="drinks-modal-close" aria-label="关闭" style="background:transparent;border:1px solid rgba(201,169,110,0.5);border-radius:50%;width:30px;height:30px;color:var(--text);font-size:1rem;cursor:pointer;flex:0 0 auto;">×</button>' +
      '</div>' +
      '<div id="drinks-modal-list" style="overflow-y:auto;padding:6px 14px 12px;"></div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeDrinksModal();
    });
    document.getElementById('drinks-modal-close').addEventListener('click', closeDrinksModal);
  }
  document.getElementById('drinks-modal-set').textContent = '「' + s.style + '」';
  modal.style.display = 'flex';
  focusCustomModal(modal, 'drinks-modal-close');
  const listBox = document.getElementById('drinks-modal-list');
  const tileOf = function (d) {
    const url = d.image_url || '';
    if (url && (url.indexOf('/') === 0 || url.indexOf('http') === 0)) {
      return (
        '<img src="' +
        esc(url) +
        '" alt="' +
        esc(dishNameOf(d)) +
        '" loading="lazy" style="width:42px;height:42px;border-radius:8px;object-fit:cover;flex:0 0 auto;">'
      );
    }
    return (
      '<span style="width:42px;height:42px;border-radius:8px;background:rgba(201,169,110,0.15);display:inline-flex;align-items:center;justify-content:center;font-size:1.4rem;flex:0 0 auto;">' +
      esc(url || '🍹') +
      '</span>'
    );
  };
  const renderRows = function () {
    const cart = getCart();
    const qtyOf = function (id) {
      const hit = cart.find(function (x) {
        return x.id === id;
      });
      return hit ? hit.qty || 1 : 0;
    };
    // 分段: 按 SUBS 系列标签, 无标签归"其他饮品"
    const groups = {};
    const order = [];
    (typeof dishData !== 'undefined' ? dishData : []).forEach(function (d) {
      if (d.category !== '飲品与酒水' || d.is_active === false || d.is_sold_out === true) return;
      const sub = (d.tags && d.tags.find(function (t) { return DRINK_SUB_EMOJI[t]; })) || L('其他饮品', 'Other drinks');
      if (!groups[sub]) {
        groups[sub] = [];
        order.push(sub);
      }
      groups[sub].push(d);
    });
    order.sort(function (a, b) {
      const ia = DRINK_SUB_EMOJI[a] ? DRINK_SUBS_LIST.indexOf(a) : 99;
      const ib = DRINK_SUB_EMOJI[b] ? DRINK_SUBS_LIST.indexOf(b) : 99;
      return ia - ib;
    });    let html = '';
    order.forEach(function (sub) {
      const g = groups[sub];
      if (!g.length) return;
      html +=
        '<div style="display:flex;align-items:center;gap:8px;padding:12px 2px 6px;">' +
        '<span style="font-size:0.74rem;color:var(--gold);letter-spacing:2px;font-weight:600;white-space:nowrap;">' +
        (DRINK_SUB_EMOJI[sub] || '🍹') +
        ' ' +
        esc(sub) +
        '</span>' +
        '<span style="flex:1;border-top:1px dashed rgba(201,169,110,0.35);"></span>' +
        '</div>';
      g.forEach(function (d) {
        const q = qtyOf(d.id);
        const chosen = q > 0;
        html +=
          '<div class="drinks-candidate-row" data-id="' +
          d.id +
          '" style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px dashed rgba(201,169,110,0.3);">' +
          // 图/名点击 → 详情卡(2026-11-19 D: 与换菜弹窗同款详情入口, fromTable 语境按钮=单独添加)
          '<span class="drink-detail-open" data-dish="' +
          d.id +
          '" role="button" tabindex="0" title="' +
          L('查看详情', 'View details') +
          '" style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer;">' +
          tileOf(d) +
          '<span style="flex:1;min-width:0;">' +
          '<span style="display:block;font-weight:600;font-size:0.9rem;text-decoration:none;">' +
          esc(dishNameOf(d)) +
          '</span>' +
          (d.serving ? '<span style="display:block;font-size:0.72rem;color:var(--text-light);">' + esc(d.serving) + '</span>' : '') +
          '</span>' +
          '</span>' +
          '<div class="dish-name-serif" style="color:var(--primary-accent);font-size:0.92rem;flex:0 0 auto;margin-left:auto;">' +
          esc(formatPrice(d)) +
          '</div>' +
          '<div style="flex:0 0 auto;width:96px;display:flex;align-items:center;justify-content:flex-end;gap:4px;">' +
          (chosen
            ? '<button class="btn btn-sm drinks-step-btn" data-id="' +
              d.id +
              '" data-d="-1" title="减少" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:transparent;border:1px solid var(--gold);color:var(--gold);font-size:0.95rem;">−</button>' +
              '<span style="min-width:30px;text-align:center;font-size:0.95rem;font-weight:600;">' +
              q +
              '</span>' +
              '<button class="btn btn-sm drinks-step-btn" data-id="' +
              d.id +
              '" data-d="1" title="增加" style="width:28px;height:28px;line-height:1;padding:0;border-radius:50%;background:var(--gold);border:none;color:#fff;font-size:0.95rem;">＋</button>'
            : '<button class="btn btn-sm drinks-add-btn" data-id="' +
              d.id +
              '" style="background:linear-gradient(135deg,var(--primary-accent),var(--primary-dark));color:#fff;border:none;border-radius:14px;padding:2px 14px;font-size:0.75rem;font-weight:600;white-space:nowrap;">' +
              L('加入', 'Add') +
              '</button>') +
          '</div>' +
          '</div>';
      });
    });
    // 滚动位置保留: 加入/步进重渲染后不打断浏览位置
    const keepScroll = listBox.scrollTop;
    listBox.innerHTML = html;
    listBox.scrollTop = keepScroll;
    // 行内动作: 加入/步进复用既有链路(addToCart 登记 chosenDrinkIds / changeTableDrinkQty 含总价重算),
    // 再 recalc + renderTableSets 让席面行与总计联动
    listBox.querySelectorAll('.drinks-add-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        const d = (typeof dishData !== 'undefined' ? dishData : []).find(function (x) { return x.id === parseInt(b.dataset.id, 10); });
        if (!d) return;
        addToCart(d, 1);
        recalcTableSetTotalsAll();
        renderRows();
        if (typeof renderTableSets === 'function') renderTableSets();
      });
    });
    // 详情入口: 图/名点击 → 菜品详情卡(席面语境按钮=单独添加)
    listBox.querySelectorAll('.drink-detail-open').forEach(function (el) {
      el.addEventListener('click', function () {
        if (typeof showDishDetail === 'function') showDishDetail(parseInt(el.dataset.dish, 10), true);
      });
    });
    listBox.querySelectorAll('.drinks-step-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        const id = parseInt(b.dataset.id, 10);
        const delta = parseInt(b.dataset.d, 10);
        changeTableDrinkQty(id, delta);
        // 数量减到 0 时 changeTableDrinkQty 走 removeFromCart(不含 chosenDrinkIds 清理)——补撤登记
        const still = getCart().find(function (x) { return x.id === id; });
        if (!still && window.tableSets && window.tableSets[si]) {
          const ss = window.tableSets[si];
          ss.chosenDrinkIds = (ss.chosenDrinkIds || []).filter(function (x) { return x !== id; });
        }
        renderRows();
        if (typeof renderTableSets === 'function') renderTableSets();
      });
    });
  };
  renderRows();
}
function closeDrinksModal() {
  const modal = document.getElementById('drinks-modal');
  if (modal) {
    modal.style.display = 'none';
    restoreCustomModalFocus(modal);
  }
  // 复位配饮模式: 之后在菜单页手动加购饮品不再挂到席面(保持既有行为)
  tableDrinksMode = null;
}
function setTableRiceQty(si, qty) {
  // 米饭步进：人数只是默认值，加减自由；下限 0（不加），上限 30 仅防误触。
  // 总价/人均按 菜品合计+米饭 重算（换单道的价差已含在菜品价里），人均仍按人数均摊。
  const s = tableSets[si];
  if (!s || !s.autoItems || !s.autoItems.length) {
    return;
  }
  const rice = s.autoItems[0];
  const ps = (lastTableParams && lastTableParams.partySize) || rice.qty;
  rice.qty = Math.max(0, Math.min(qty, 30));
  const dishSum = s.dishes.reduce(function (sum, x) {
    return sum + (x.price || 0);
  }, 0);
  s.totalPrice = Math.round((dishSum + rice.price * rice.qty) * 100) / 100;
  s.perPerson = ps ? Math.round((s.totalPrice / ps) * 100) / 100 : 0;
  renderTableSets();
}
// 席面采纳上报(2026-11-05 数据飞轮): 整桌加购/逐菜加购时回链 table_set_log——fire-and-forget 静默失败, 不影响主流程
function reportTableAdopt(payload) {
  const meta = typeof lastTableMeta !== 'undefined' ? lastTableMeta : null;
  if (!meta || !meta.logId || !meta.nonce) {
    return; // 无席面埋点上下文(直接搜索/单菜推荐路径)不上报
  }
  safeFetch('/api/recommend/table/adopt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(
      Object.assign({ logId: meta.logId, nonce: meta.nonce }, payload)
    ),
  }).catch(function (e) {
    console.warn('席面采纳上报失败:', e);
  });
}
function addTableDishToCart(si, dishId) {
  const s = tableSets[si];
  if (!s) {
    return;
  }
  const d = s.dishes.find(function (x) {
    return x.id === dishId;
  });
  if (!d) {
    return;
  }
  // 按步进器调好的数量加购（未动过的起售菜默认 max(起售量,人数)，其余默认 1）
  const q = d._qty || minQtyOf(d) || 1;
  addToCart({ id: d.id, name: d.name, price: d.price, image_url: d.image_url, serving: d.serving }, q);
  reportTableAdopt({ setKey: s.key, dishId: dishId }); // 逐菜采纳信号
}
function addTableSetToCart(si) {
  const s = tableSets[si];
  if (!s || !s.dishes.length) {
    return;
  }
  // AI 席面加购标记(2026-10-28 修复): 完成页凭 lastOrderAI 区分 AI 单/自主单——
  // 席面是 AI 核心产出,不加标记会被完成页错标为'未经过 AI 推荐'
  ssSet('lastOrderAI', '1');
  // 直接写购物车避免 addToCart 逐菜弹 toast，整桌只提示一次；米饭等自动搭配项按份数一并进车
  // 起售数量：X个起 的菜品整桌加购按席面默认数量(max(起售量,人数))入车（如4人桌核桃包→×4），并在提示中说明
  // 已选饮品（chosenDrinkIds）已在购物车中，不重复加
  const cart = getCart();
  const adjusted = [];
  const chosen = s.chosenDrinkIds || [];
  s.dishes.forEach(function (d) {
    const min = d._qty || minQtyOf(d);
    const i = cart.findIndex(function (x) {
      return x.id === d.id;
    });
    if (i >= 0) {
      cart[i].qty = (cart[i].qty || 1) + min;
    } else {
      const q = Math.max(1, min);
      cart.push({ id: d.id, name: d.name, price: d.price, qty: q, image: d.image_url || '' });
      if (q > 1) {
        adjusted.push(d.name + '×' + q);
      }
    }
  });
  (s.autoItems || []).forEach(function (d) {
    if (d.qty <= 0) {
      return;
    }
    const i = cart.findIndex(function (x) {
      return x.id === d.id;
    });
    if (i >= 0) {
      cart[i].qty = (cart[i].qty || 1) + d.qty;
    } else {
      cart.push({ id: d.id, name: d.name, price: d.price, qty: d.qty, image: d.image_url || '' });
    }
  });
  saveCart(cart);
  updateCartBadge();
  const riceQty = (s.autoItems && s.autoItems[0] && s.autoItems[0].qty) || 0;
  const riceNote = riceQty > 0 ? '（含米饭×' + riceQty + '）' : '（未加米饭）';
  const drinkNote = chosen.length ? '（含已选饮品×' + chosen.length + '）' : '';
  const adjNote = adjusted.length ? '；起售调整：' + adjusted.join('、') : '';
  showMessage(
    '已加入购物车',
    '「' +
      esc(s.style) +
      '」整桌 ' +
      s.dishes.length +
      ' 道菜' +
      riceNote +
      drinkNote +
      '已加购' +
      adjNote +
      '，可去购物车结算',
    null,
    4000
  );
  reportTableAdopt({ setKey: s.key }); // 整桌采纳信号(2026-11-05 数据飞轮)
}
// ═══════════════ 一桌菜分享图（canvas 手绘，固定浅色品牌配色，不受暗色模式影响） ═══════════════
function loadCanvasImg(src) {
  return new Promise(function (res, rej) {
    const im = new Image();
    im.onload = function () {
      res(im);
    };
    im.onerror = rej;
    im.src = src;
  });
}
// 按当前各菜数量重算席面总价与人均（步进器/换菜/起售调整后统一走这里）
function recalcTableSetTotals(s) {
  let t = 0;
  s.dishes.forEach(function (d) {
    t += d.price * (d._qty || 1);
  });
  (s.autoItems || []).forEach(function (d) {
    if (d.qty > 0) {
      t += d.price * d.qty;
    }
  });
  // 已选饮品（从"去选饮品"入口加入，数量以购物车实时为准）
  (s.chosenDrinkIds || []).forEach(function (id) {
    const c = getCart().find(function (x) {
      return x.id === id;
    });
    if (c) {
      t += c.price * (c.qty || 1);
    }
  });
  s.totalPrice = Math.round(t * 100) / 100;
  const ps = (lastTableParams && lastTableParams.partySize) || 1;
  s.perPerson = ps ? Math.round((s.totalPrice / ps) * 100) / 100 : 0;
}
// 席面菜品数量步进：−/＋ 调整某道菜数量（下限=最小起售量），实时重算席面总价
function changeTableDishQty(si, id, delta) {
  const s = tableSets[si];
  if (!s) {
    return;
  }
  const d = s.dishes.find(function (x) {
    return x.id === id;
  });
  if (!d) {
    return;
  }
  const min = Math.max(1, minQtyOf(d));
  const cur = d._qty || 1;
  const nv = cur + delta;
  if (nv < min) {
    showMessage('起售数量', '「' + d.name + '」' + min + '个起售，数量不能低于 ' + min);
    return;
  }
  if (nv > 99) {
    showMessage('提示', '数量最多 99');
    return;
  }
  d._qty = nv;
  recalcTableSetTotals(s);
  renderTableSets();
}
// 席面「不要这道」(2026-11-26): 从方案里移除一道菜, 总价/道数实时下调。
// 移除的菜进入"曾换出"名单 → 出现在其他菜的「换」候选里(带"曾换出·可选回"标记), 可随时选回, 所以不做二次确认。
// 至少保留一道: 空方案没有意义, 想换整套用「重新配置」。
function removeTableDish(si, dishId) {
  const s = tableSets[si];
  if (!s) {
    return;
  }
  const idx = s.dishes.findIndex(function (x) {
    return x.id === dishId;
  });
  if (idx < 0) {
    return;
  }
  if (s.dishes.length <= 1) {
    showToast(L('席面至少保留一道菜；想换整套请用「重新配置」', 'Keep at least one dish — use Reconfigure for a new set'));
    return;
  }
  const old = s.dishes[idx];
  const nm = dishNameOf(old);
  if (tableSwappedOut.indexOf(old.id) < 0) {
    tableSwappedOut.push(old.id);
  }
  s.dishes.splice(idx, 1);
  recalcTableSetTotals(s);
  const ps = (lastTableParams && lastTableParams.partySize) || 1;
  s.overBudget = lastTableParams ? s.totalPrice > lastTableParams.budgetPerPerson * ps : s.overBudget;
  renderTableSets();
  showToast(L('已移除「' + nm + '」，可在其他菜的「换」里选回', 'Removed "' + nm + '" — get it back via Swap'));
}
// 席面已选饮品步进：−/＋ 改购物车实时数量（减到 0 整项取消，与购物车语义一致）
function changeTableDrinkQty(id, delta) {
  const c = getCart().find(function (x) {
    return x.id === id;
  });
  if (!c) {
    return;
  }
  const nq = (c.qty || 1) + delta;
  if (nq <= 0) {
    removeFromCart(id);
  } else {
    updateCartQty(id, nq);
  }
  recalcTableSetTotalsAll();
  renderTableSets();
}
// 三套席面全部重算（饮品数量改动会影响所属席面总价）
function recalcTableSetTotalsAll() {
  tableSets.forEach(recalcTableSetTotals);
}
function canvasRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function canvasClipText(ctx, text, maxW) {
  if (text === undefined || text === null) {
    return '';
  }
  text = String(text);
  if (ctx.measureText(text).width <= maxW) {
    return text;
  }
  while (text.length > 1 && ctx.measureText(text + '…').width > maxW) {
    text = text.slice(0, -1);
  }
  return text + '…';
}
function canvasDishImg(ctx, img, x, y, d) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, x, y, d, d);
  ctx.restore();
  ctx.strokeStyle = '#c9a96e';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
  ctx.stroke();
}
function shareTableSetImage(si, btn) {
  const s = tableSets[si];
  if (!s || !s.dishes.length) {
    return;
  }
  if (btn) {
    btn.disabled = true;
  }
  const W = 750,
    pad = 44,
    rowH = 100,
    headerH = 170,
    totalsH = 140,
    footerH = 96;
  // 行列表 = 推荐菜 + 自动搭配（米饭按人数），分享图完整反映一桌
  const rows = s.dishes
    .map(function (d) {
      return {
        name: d.name,
        sub: (d.category || '') + ' · ' + (d.spiciness || '') + '，' + (d.reason || ''),
        price: d.price,
        img: d.image_url,
        __imgEl: null,
      };
    })
    .concat(
      (s.autoItems || [])
        .filter(function (d) {
          return d.qty > 0;
        })
        .map(function (d) {
          return {
            name: d.name + ' × ' + d.qty,
            sub: '按人数自动配齐（配饭，已计入总价）',
            price: d.price * d.qty,
            img: d.image_url,
            __imgEl: null,
          };
        })
    );
  const H = headerH + rows.length * rowH + totalsH + footerH;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  const ps = (lastTableParams && lastTableParams.partySize) || 4;
  function draw(brandImg) {
    // 底色与品牌头
    ctx.fillStyle = '#fdf6f0';
    ctx.fillRect(0, 0, W, H);
    const grad = ctx.createLinearGradient(0, 0, W, 120);
    grad.addColorStop(0, '#8f2a1e');
    grad.addColorStop(1, '#b83a2a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 120);
    ctx.fillStyle = '#c9a96e';
    ctx.fillRect(0, 120, W, 4);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 42px "Noto Serif SC",serif';
    ctx.fillText('唐猫庭院 · 一席成宴', W / 2 - 30, 48);
    ctx.fillStyle = '#f3e3c3';
    ctx.font = '22px "Noto Serif SC",serif';
    ctx.fillText('千年陕菜 · 唐风雅韵', W / 2 - 30, 90);
    if (brandImg) {
      canvasDishImg(ctx, brandImg, W - 72, 32, 80);
    }
    // 套名行
    ctx.fillStyle = '#8f2a1e';
    ctx.font = 'bold 34px "Noto Serif SC",serif';
    ctx.fillText('「' + s.style + '」席面 · ' + ps + ' 人 · 共 ' + s.dishes.length + ' 道', W / 2, headerH - 23);
    // 菜品行
    const textW = W - pad * 2 - 84 - 90;
    rows.forEach(function (d, i) {
      const ry = headerH + i * rowH;
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(201,169,110,0.10)';
        ctx.fillRect(pad - 16, ry, W - 2 * (pad - 16), rowH);
      }
      const x = pad;
      if (d.__imgEl) {
        canvasDishImg(ctx, d.__imgEl, x, ry + 18, 64);
      } else if (d.img && !/^(https?:|\/)/.test(d.img)) {
        ctx.font = '40px serif';
        ctx.textAlign = 'center';
        ctx.fillText(d.img, x + 32, ry + 50);
        ctx.textAlign = 'left';
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#3a2a20';
      ctx.font = 'bold 26px "Noto Serif SC",serif';
      ctx.fillText(canvasClipText(ctx, d.name, textW), x + 84, ry + 44);
      ctx.fillStyle = '#8a7a6a';
      ctx.font = '19px "Noto Serif SC",serif';
      ctx.fillText(canvasClipText(ctx, d.sub, textW), x + 84, ry + 76);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#b83a2a';
      ctx.font = 'bold 28px "Noto Serif SC",serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('¥' + d.price, W - pad, ry + rowH / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    });
    // 汇总卡
    const ty = headerH + rows.length * rowH + 16;
    ctx.fillStyle = '#fff';
    canvasRoundRect(ctx, pad - 10, ty, W - 2 * (pad - 10), totalsH - 40, 14);
    ctx.fill();
    ctx.strokeStyle = '#c9a96e';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#3a2a20';
    ctx.font = 'bold 30px "Noto Serif SC",serif';
    ctx.fillText('席面总计', pad + 22, ty + 48);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#b83a2a';
    ctx.font = 'bold 36px "Noto Serif SC",serif';
    ctx.fillText('¥' + s.totalPrice, W - pad - 22, ty + 48);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8a7a6a';
    ctx.font = '22px "Noto Serif SC",serif';
    ctx.fillText(
      '人均 ¥' + Math.round(s.perPerson) + (s.overBudget ? ' · 为保席面结构略超预算' : ''),
      pad + 22,
      ty + 84
    );
    // 页脚
    ctx.textAlign = 'center';
    ctx.fillStyle = '#b83a2a';
    ctx.font = 'bold 22px "Noto Serif SC",serif';
    ctx.fillText('唐猫庭院 · 千年陕菜', W / 2, H - 56);
    ctx.fillStyle = '#8a7a6a';
    ctx.font = '17px serif';
    ctx.fillText(new Date().toLocaleDateString('zh-CN'), W / 2, H - 26);
  }
  // 预载图片：品牌猫图 + 同源菜品图（emoji/外链图直接跳过用文字兜底）
  const jobs = [];
  const brandJob = loadCanvasImg('/assets/brand/tangcat-official.png').catch(function () {
    return null;
  });
  rows.forEach(function (d) {
    if (d.img && d.img.indexOf('/') === 0 && d.img.indexOf('//') !== 0) {
      jobs.push(
        loadCanvasImg(d.img)
          .then(function (im) {
            d.__imgEl = im;
          })
          .catch(function () {})
      );
    }
  });
  const timeout = new Promise(function (res) {
    setTimeout(res, 4000);
  });
  Promise.race([
    Promise.all(jobs).then(function () {
      return brandJob;
    }),
    timeout,
  ]).then(function (r) {
    try {
      draw(r || null);
      const url = c.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = '唐猫庭院一席成宴-' + s.style + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      showMessage('分享图已生成', '图片已开始下载，可以发给同桌的人', null, 2500);
    } catch (e) {
      showMessage('生成失败', '分享图生成失败，请重试');
    }
    if (btn) {
      btn.disabled = false;
    }
  });
}
