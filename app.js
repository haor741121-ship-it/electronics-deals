const STORAGE_GH_KEY = 'edeals_gh_config_v1';
const STORAGE_LOCAL_WL_KEY = 'edeals_local_watchlist_v1';
const STORAGE_LOCAL_PLAT_KEY = 'edeals_local_platforms_v1';
const STORAGE_FAV_KEY = 'edeals_favorites_v1';
const STORAGE_HIDDEN_KEY = 'edeals_hidden_v1';
const STORAGE_PURCHASED_KEY = 'edeals_purchased_v1';
const STORAGE_THEME_KEY = 'edeals_theme_v1';

function applyTheme(theme) {
  const isLight = theme === 'light';
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
  const btn = document.getElementById('btnThemeToggle');
  if (btn) btn.textContent = isLight ? '🌙' : '☀️';
}
applyTheme(localStorage.getItem(STORAGE_THEME_KEY) || 'dark');

function loadSet(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { return new Set(); }
}
function saveSet(key, set) {
  localStorage.setItem(key, JSON.stringify(Array.from(set)));
}
function loadJsonArr(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
}

const state = {
  models: [],
  deals: [],
  platforms: [],
  platformStats: null,
  history: {},
  lastUpdated: null,
  selectedModelId: 'all',
  ghConfig: loadGhConfig(),
  watchlistSha: null,
  platformsSha: null,
  prefsSha: null,
  favorites: loadSet(STORAGE_FAV_KEY),
  hiddenDeals: loadSet(STORAGE_HIDDEN_KEY),
  purchased: loadJsonArr(STORAGE_PURCHASED_KEY),
};

const MARKET_LABELS = {
  tw_ecom: { text: '🇹🇼 台灣電商', cls: 'tag-tw' },
  secondhand: { text: '♻️ 二手 / 福利', cls: 'tag-used' },
  overseas: { text: '🌏 海外電商', cls: 'tag-overseas' },
};

const COND_LABELS = { new: '全新', used: '二手', refurbished: '福利品' };

const TRUST_META = {
  high: { text: '🟢 高保障直營', cls: 'tag-trust-high', score: 3 },
  medium: { text: '🟡 二手 / 比價', cls: 'tag-trust-med', score: 2 },
  caution: { text: '⚠️ 異常低價留意', cls: 'tag-trust-caution', score: 1 },
};

function detectGhFromUrl() {
  const host = window.location.hostname || '';
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (host.endsWith('.github.io')) {
    return { owner: host.replace('.github.io', ''), repo: pathParts[0] || '' };
  }
  return { owner: '', repo: '' };
}

function loadGhConfig() {
  // Support 1-tap mobile sync link (#sync=base64)
  if (window.location.hash && window.location.hash.startsWith('#sync=')) {
    try {
      const encoded = window.location.hash.slice('#sync='.length);
      const bin = atob(decodeURIComponent(encoded));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (parsed && parsed.owner && parsed.repo && parsed.token) {
        localStorage.setItem(STORAGE_GH_KEY, JSON.stringify({
          owner: parsed.owner,
          repo: parsed.repo,
          token: parsed.token,
        }));
        history.replaceState(null, '', window.location.pathname + window.location.search);
        setTimeout(() => showToast('📱 已自動完成手機 GitHub 雲端同步設定！'), 300);
      }
    } catch {}
  }

  const detected = detectGhFromUrl();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_GH_KEY) || '{}');
    return {
      owner: saved.owner || detected.owner || '',
      repo: saved.repo || detected.repo || '',
      token: saved.token || '',
    };
  } catch {
    return { owner: detected.owner, repo: detected.repo, token: '' };
  }
}

function isGhSynced() {
  return Boolean(state.ghConfig.owner && state.ghConfig.repo && state.ghConfig.token);
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function fmtPrice(n) {
  if (n == null || isNaN(n)) return '前往比價';
  return 'NT$' + Number(n).toLocaleString('zh-TW');
}

function fmtTime(iso) {
  if (!iso) return '尚未更新';
  try {
    return new Date(iso).toLocaleString('zh-TW', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch {
    return iso;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function normalizeSearchQuery(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[™®©()\[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolvePlatformUrl(template, encodedQuery) {
  let tpl = String(template || '').trim();
  if (!tpl) return '#';
  if (!tpl.includes('{q}')) {
    if (/shopee\.tw/i.test(tpl)) tpl = 'https://shopee.tw/search?keyword={q}&order=asc&sortBy=price';
    else if (/carousell\.com/i.test(tpl)) tpl = 'https://tw.carousell.com/search/{q}';
    else if (/ruten\.com\.tw/i.test(tpl)) tpl = 'https://www.ruten.com.tw/find/?q={q}&sort=prc%2Fac';
    else if (/momoshop\.com\.tw/i.test(tpl)) tpl = 'https://www.momoshop.com.tw/search/searchShop.jsp?keyword={q}&searchType=2';
    else if (/books\.com\.tw/i.test(tpl)) tpl = 'https://search.books.com.tw/search/query/key/{q}/sort/5';
    else if (/buy\.yahoo\.com/i.test(tpl)) tpl = 'https://tw.buy.yahoo.com/search/product?p={q}&sort=price_asc';
    else if (/rakuten\.com\.tw/i.test(tpl)) tpl = 'https://www.rakuten.com.tw/search/{q}/?s=2';
    else if (/biggo\.com\.tw/i.test(tpl)) tpl = 'https://biggo.com.tw/s/{q}/?sort=lp';
    else if (/taobao\.com/i.test(tpl)) tpl = 'https://s.taobao.com/search?q={q}&sort=price-asc';
  }
  return tpl.includes('{q}') ? tpl.replace(/\{q\}/g, encodedQuery) : tpl;
}

function buildQuickSearchLinks(modelName) {
  const cleanName = normalizeSearchQuery(modelName);
  const q = encodeURIComponent(cleanName);
  const base = [
    { label: 'PChome', url: `https://24h.pchome.com.tw/search/?q=${q}`, qText: cleanName },
    { label: 'PTT', url: `https://www.ptt.cc/bbs/HardwareSale/search?q=${q}`, qText: cleanName },
  ];
  const dynamic = state.platforms
    .filter((p) => p.enabled !== false && p.url_template)
    .map((p) => ({
      label: p.name.replace('全網比價', '').replace(' 購物網', '').replace(' Carousell', '').trim(),
      url: resolvePlatformUrl(p.url_template, q),
      qText: cleanName,
    }));
  return [...base, ...dynamic];
}

function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function b64DecodeUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function fetchFileFromGitHub(filePath) {
  const { owner, repo, token } = state.ghConfig;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}?t=${Date.now()}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`讀取 GitHub ${filePath} 失敗`);
  const data = await res.json();
  return { sha: data.sha, json: JSON.parse(b64DecodeUtf8(data.content)) };
}

async function saveFileToGitHub(filePath, obj, sha, commitMsg) {
  const { owner, repo, token } = state.ghConfig;
  const content = JSON.stringify(obj, null, 2) + '\n';
  const body = { message: commitMsg, content: b64EncodeUtf8(content) };
  if (sha) body.sha = sha;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub 寫入失敗 (${res.status})`);
  }
  const result = await res.json();
  return result.content.sha;
}

async function fetchWatchlistFromGitHub() {
  const { sha, json } = await fetchFileFromGitHub('data/watchlist.json');
  state.watchlistSha = sha;
  return json;
}

async function saveWatchlistToGitHub(models, commitMsg) {
  if (!state.watchlistSha) await fetchWatchlistFromGitHub();
  state.watchlistSha = await saveFileToGitHub('data/watchlist.json', { models }, state.watchlistSha, commitMsg);
}

async function fetchPlatformsFromGitHub() {
  const { sha, json } = await fetchFileFromGitHub('data/platforms.json');
  state.platformsSha = sha;
  return json;
}

async function fetchPrefsFromGitHub() {
  const { sha, json } = await fetchFileFromGitHub('data/prefs.json');
  state.prefsSha = sha;
  return json;
}

async function persistPrefs(commitMsg) {
  const payload = {
    favorites: Array.from(state.favorites),
    hidden: Array.from(state.hiddenDeals),
    purchased: state.purchased,
  };
  saveSet(STORAGE_FAV_KEY, state.favorites);
  saveSet(STORAGE_HIDDEN_KEY, state.hiddenDeals);
  localStorage.setItem(STORAGE_PURCHASED_KEY, JSON.stringify(state.purchased));

  if (isGhSynced()) {
    try {
      if (!state.prefsSha) {
        try { await fetchPrefsFromGitHub(); } catch {}
      }
      state.prefsSha = await saveFileToGitHub('data/prefs.json', payload, state.prefsSha, commitMsg || 'Update prefs');
    } catch (e) {
      showToast('雲端同步偏好失敗：' + e.message);
    }
  }
}

async function persistPlatforms(newPlatforms, commitMsg) {
  state.platforms = newPlatforms;
  if (isGhSynced()) {
    try {
      if (!state.platformsSha) {
        try { await fetchPlatformsFromGitHub(); } catch {}
      }
      state.platformsSha = await saveFileToGitHub('data/platforms.json', { platforms: newPlatforms }, state.platformsSha, commitMsg);
      showToast('✅ 電商清單已同步到 GitHub！點「立即雲端更新」即可套用');
    } catch (e) {
      showToast('GitHub 同步失敗：' + e.message);
    }
  } else {
    localStorage.setItem(STORAGE_LOCAL_PLAT_KEY, JSON.stringify(newPlatforms));
    showToast('已更新本機電商清單（設定 Token 可同步雲端）');
  }
  renderPlatformsList();
  renderWatchlist();
}

async function triggerCloudRefresh() {
  if (!isGhSynced()) {
    openGhModal();
    showToast('請先設定 GitHub Token 即可一鍵觸發雲端抓價');
    return;
  }
  const btn = document.getElementById('btnCloudRefresh');
  btn.disabled = true;
  btn.textContent = '⏳ 觸發中...';

  const { owner, repo, token } = state.ghConfig;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/actions/workflows/update-deals.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main' }),
      }
    );
    if (res.status === 204) {
      let left = 60;
      btn.textContent = `⏳ 抓價中 (${left}s)`;
      showToast('✅ 已觸發雲端抓價！60 秒後將自動刷新畫面');
      clearInterval(triggerCloudRefresh._timer);
      triggerCloudRefresh._timer = setInterval(async () => {
        left -= 1;
        if (left > 0) {
          btn.textContent = `⏳ 抓價中 (${left}s)`;
        } else {
          clearInterval(triggerCloudRefresh._timer);
          btn.textContent = '⏳ 載入中...';
          await loadData();
          btn.disabled = false;
          btn.textContent = '☁️ 雲端抓價';
          showToast('🎉 雲端抓價完成，已自動刷新最新資料！');
        }
      }, 1000);
    } else {
      const err = await res.json().catch(() => ({}));
      showToast('觸發失敗：' + (err.message || res.status));
      btn.disabled = false;
      btn.textContent = '☁️ 雲端抓價';
    }
  } catch (e) {
    showToast('連線失敗：' + e.message);
    btn.disabled = false;
    btn.textContent = '☁️ 雲端抓價';
  }
}

async function loadData() {
  const bust = `?t=${Date.now()}`;
  const statusEl = document.getElementById('syncStatus');

  try {
    if (isGhSynced()) {
      const wl = await fetchWatchlistFromGitHub();
      state.models = Array.isArray(wl.models) ? wl.models : [];
      statusEl.textContent = '☁️ 已連線 GitHub（自動同步）';
      statusEl.classList.add('synced');
    } else {
      const res = await fetch(`./data/watchlist.json${bust}`);
      const wl = await res.json();
      const localOverride = localStorage.getItem(STORAGE_LOCAL_WL_KEY);
      state.models = localOverride ? JSON.parse(localOverride) : (wl.models || []);
      statusEl.textContent = '本機預覽（設定 Token 可雲端同步）';
      statusEl.classList.remove('synced');
    }
  } catch {
    const localOverride = localStorage.getItem(STORAGE_LOCAL_WL_KEY);
    if (localOverride) state.models = JSON.parse(localOverride);
  }

  try {
    if (isGhSynced()) {
      const { json: dealsData } = await fetchFileFromGitHub('data/deals.json');
      state.deals = Array.isArray(dealsData.deals) ? dealsData.deals : [];
      state.platformStats = dealsData.platform_stats || null;
      state.lastUpdated = dealsData.last_updated || null;
    } else {
      const dealsRes = await fetch(`./data/deals.json${bust}`);
      const dealsData = await dealsRes.json();
      state.deals = Array.isArray(dealsData.deals) ? dealsData.deals : [];
      state.platformStats = dealsData.platform_stats || null;
      state.lastUpdated = dealsData.last_updated || null;
    }
  } catch {}

  try {
    if (isGhSynced()) {
      const prefs = await fetchPrefsFromGitHub();
      state.favorites = new Set(Array.isArray(prefs.favorites) ? prefs.favorites : []);
      state.hiddenDeals = new Set(Array.isArray(prefs.hidden) ? prefs.hidden : []);
      state.purchased = Array.isArray(prefs.purchased) ? prefs.purchased : [];
      saveSet(STORAGE_FAV_KEY, state.favorites);
      saveSet(STORAGE_HIDDEN_KEY, state.hiddenDeals);
      localStorage.setItem(STORAGE_PURCHASED_KEY, JSON.stringify(state.purchased));
    } else {
      const pRes = await fetch(`./data/prefs.json${bust}`);
      if (pRes.ok) {
        const prefs = await pRes.json();
        if (!localStorage.getItem(STORAGE_FAV_KEY)) state.favorites = new Set(prefs.favorites || []);
        if (!localStorage.getItem(STORAGE_HIDDEN_KEY)) state.hiddenDeals = new Set(prefs.hidden || []);
        if (!localStorage.getItem(STORAGE_PURCHASED_KEY)) state.purchased = prefs.purchased || [];
      }
    }
  } catch {}

  try {
    if (isGhSynced()) {
      const pData = await fetchPlatformsFromGitHub();
      state.platforms = Array.isArray(pData.platforms) ? pData.platforms : [];
    } else {
      const pRes = await fetch(`./data/platforms.json${bust}`);
      if (pRes.ok) {
        const pData = await pRes.json();
        const localPlat = localStorage.getItem(STORAGE_LOCAL_PLAT_KEY);
        state.platforms = localPlat ? JSON.parse(localPlat) : (pData.platforms || []);
      }
    }
  } catch {
    const localPlat = localStorage.getItem(STORAGE_LOCAL_PLAT_KEY);
    if (localPlat) state.platforms = JSON.parse(localPlat);
  }

  try {
    if (isGhSynced()) {
      const { json: histData } = await fetchFileFromGitHub('data/history.json');
      state.history = histData.models || {};
    } else {
      const histRes = await fetch(`./data/history.json${bust}`);
      if (histRes.ok) {
        const histData = await histRes.json();
        state.history = histData.models || {};
      }
    }
  } catch {}

  renderAll();
}

async function persistModels(newModels, commitMsg) {
  state.models = newModels;
  if (isGhSynced()) {
    try {
      await saveWatchlistToGitHub(newModels, commitMsg);
      showToast('✅ 已同步到 GitHub！點「立即雲端更新」即可套用新條件');
    } catch (e) {
      showToast('GitHub 同步失敗：' + e.message);
    }
  } else {
    localStorage.setItem(STORAGE_LOCAL_WL_KEY, JSON.stringify(newModels));
    showToast('已更新本機清單（點右上角「GitHub 同步」可同步雲端）');
  }
  renderAll();
}

function parseExcludeKeywords(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw || '').split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
}

function openEditModal(modelId) {
  const m = state.models.find((item) => item.id === modelId);
  if (!m) return;
  document.getElementById('editModelId').value = m.id;
  document.getElementById('editModelName').value = m.name || '';
  document.getElementById('editTargetPrice').value = m.target_price_twd ?? '';
  document.getElementById('editMinPrice').value = m.min_price_twd ?? '';
  document.getElementById('editOfficialPrice').value = m.official_price_twd ?? '';
  document.getElementById('editExcludeKeywords').value = parseExcludeKeywords(m.exclude_keywords).join(', ');
  document.getElementById('editModelCategory').value = m.category || '其他電子產品';

  const cond = m.condition || 'any';
  document.querySelectorAll('input[name="editCondition"]').forEach((r) => {
    r.checked = r.value === cond;
  });

  const markets = m.markets || ['tw_ecom', 'secondhand', 'overseas'];
  document.querySelectorAll('input[name="editMarkets"]').forEach((c) => {
    c.checked = markets.includes(c.value);
  });

  document.getElementById('editModal').classList.remove('hidden');
}

function renderWatchlist() {
  const container = document.getElementById('watchlistContainer');
  document.getElementById('tabModelsCount').textContent = state.models.length;

  if (state.models.length === 0) {
    container.innerHTML = `<div class="empty-state" style="padding:24px 8px;">尚未加入任何型號，請在上方輸入想買的電子產品！</div>`;
    return;
  }

  container.innerHTML = state.models.map((m) => {
    const links = buildQuickSearchLinks(m.name)
      .map((l) => `<a class="quick-link" href="${l.url}" target="_blank" rel="noopener" data-copy-q="${escapeHtml(l.qText)}">${l.label}</a>`)
      .join('');
    const targetStr = m.target_price_twd ? `預算 ≤ ${fmtPrice(m.target_price_twd)}` : '不限預算';
    const minStr = m.min_price_twd ? ` • 最低 ≥ ${fmtPrice(m.min_price_twd)}` : '';
    const condStr = m.condition === 'new' ? '僅全新' : m.condition === 'used' ? '二手/福利' : '新舊不限';
    const exList = parseExcludeKeywords(m.exclude_keywords);
    const exStr = exList.length ? ` • 排除：${escapeHtml(exList.join('/'))}` : '';
    const hist = state.history[m.id];
    const hasChart = hist?.snapshots && hist.snapshots.length > 0;
    const pchomeNew = state.deals
      .filter((d) => d.model_id === m.id && d.platform === 'PChome 24h' && d.condition === 'new' && d.price_twd != null)
      .map((d) => d.price_twd);
    const inferredOfficial = pchomeNew.length ? Math.min(...pchomeNew) : null;
    const officialPrice = m.official_price_twd || hist?.official_price_twd || inferredOfficial || null;
    const officialHtml = officialPrice
      ? `<div class="model-official">🏷️ 官方／直營價：${fmtPrice(officialPrice)}</div>`
      : '';
    const histHtml = hist?.all_time_low_twd
      ? `<div class="model-history">🏆 歷史最低：${fmtPrice(hist.all_time_low_twd)}${hist.previous_low_twd && hist.last_low_twd && hist.last_low_twd < hist.previous_low_twd ? `（降 ${fmtPrice(hist.previous_low_twd - hist.last_low_twd)}）` : ''}</div>`
      : '';
    const badgesBlock = (officialHtml || histHtml) ? `<div class="model-price-badges">${officialHtml}${histHtml}</div>` : '';

    return `
      <div class="model-card ${m.enabled === false ? 'disabled' : ''}">
        <div class="model-card-top">
          <div>
            <div class="model-name" data-filter-model="${escapeHtml(m.id)}">${escapeHtml(m.name)}</div>
            <div class="model-meta">
              <span>${escapeHtml(m.category || '電子產品')}</span>
              <span>•</span><span>${targetStr}${minStr}</span>
              <span>•</span><span>${condStr}${exStr}</span>
            </div>
            ${badgesBlock}
          </div>
          <div class="model-actions">
            ${hasChart ? `<button class="btn btn-sm btn-ghost" data-chart-model="${escapeHtml(m.id)}">📈 走勢</button>` : ''}
            <button class="btn btn-sm btn-ghost" data-bought-model="${escapeHtml(m.id)}">✅ 已買到</button>
            <button class="btn btn-sm btn-ghost" data-edit-model="${escapeHtml(m.id)}">✏️ 編輯</button>
            <button class="btn btn-sm btn-ghost" data-toggle-model="${escapeHtml(m.id)}">${m.enabled !== false ? '暫停' : '啟用'}</button>
            <button class="btn btn-sm btn-danger-ghost" data-delete-model="${escapeHtml(m.id)}">刪除</button>
          </div>
        </div>
        <div class="quick-links">${links}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('[data-filter-model]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedModelId = el.dataset.filterModel;
      switchMobileTab('deals');
      renderModelPills();
      renderDeals();
    });
  });

  container.querySelectorAll('[data-edit-model]').forEach((btn) => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.editModel));
  });

  container.querySelectorAll('[data-bought-model]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.boughtModel;
      const m = state.models.find((x) => x.id === id);
      if (!m) return;
      const input = prompt(`恭喜入手「${m.name}」！\n請輸入實際入手價格（NT$）：`, m.target_price_twd || '');
      if (input === null) return;
      const boughtPrice = Number(String(input).replace(/[^\d]/g, ''));
      if (!boughtPrice || isNaN(boughtPrice)) {
        showToast('請輸入有效的數字金額');
        return;
      }
      const hist = state.history[m.id];
      const refOfficial = m.official_price_twd || hist?.official_price_twd || m.target_price_twd || boughtPrice;
      const saved = Math.max(0, refOfficial - boughtPrice);

      state.purchased.unshift({
        id: 'buy-' + Math.random().toString(36).slice(2, 8),
        name: m.name,
        official_price_twd: refOfficial,
        bought_price_twd: boughtPrice,
        saved_twd: saved,
        bought_at: new Date().toISOString().slice(0, 10),
      });
      await persistPrefs(`Mark purchased: ${m.name}`);

      const updatedModels = state.models.filter((x) => x.id !== id);
      if (state.selectedModelId === id) state.selectedModelId = 'all';
      await persistModels(updatedModels, `Archive purchased model: ${m.name}`);
      showToast(`🎉 已封存至「🏆 戰績」！省下 ${fmtPrice(saved)}`);
    });
  });

  container.querySelectorAll('[data-chart-model]').forEach((btn) => {
    btn.addEventListener('click', () => openChartModal(btn.dataset.chartModel));
  });

  container.querySelectorAll('[data-copy-q]').forEach((a) => {
    a.addEventListener('click', () => {
      if (navigator.clipboard && a.dataset.copyQ) {
        navigator.clipboard.writeText(a.dataset.copyQ).catch(() => {});
      }
    });
  });

  container.querySelectorAll('[data-delete-model]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteModel;
      const target = state.models.find((m) => m.id === id);
      if (!confirm(`確定要刪除「${target?.name || id}」嗎？`)) return;
      const updated = state.models.filter((m) => m.id !== id);
      if (state.selectedModelId === id) state.selectedModelId = 'all';
      await persistModels(updated, `Remove model: ${target?.name || id}`);
    });
  });

  container.querySelectorAll('[data-toggle-model]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleModel;
      const updated = state.models.map((m) => (m.id === id ? { ...m, enabled: m.enabled === false } : m));
      await persistModels(updated, `Toggle model: ${id}`);
    });
  });
}

function isPttDealExpired(deal) {
  const m = String(deal.url || '').match(/\/M\.(\d{9,11})\.A\./);
  if (!m) return false;
  const ageDays = (Date.now() - Number(m[1]) * 1000) / (1000 * 60 * 60 * 24);
  return ageDays > 30;
}

function renderModelPills() {
  const bar = document.getElementById('modelFilterPills');
  const modelMap = new Map(state.models.map((m) => [m.id, m]));
  const validPricedDeals = state.deals.filter((d) => {
    const model = modelMap.get(d.model_id);
    if (!model || d.price_twd == null) return false;
    if (state.hiddenDeals.has(d.url)) return false;
    if (isPttDealExpired(d)) return false;
    if (model.target_price_twd != null && d.price_twd > model.target_price_twd) return false;
    const exKws = parseExcludeKeywords(model.exclude_keywords).map((k) => k.toLowerCase());
    if (exKws.length && exKws.some((k) => String(d.title || '').toLowerCase().includes(k))) return false;
    return true;
  });
  const pills = [
    `<button class="pill ${state.selectedModelId === 'all' ? 'active' : ''}" data-pill="all">全部型號 (${validPricedDeals.length})</button>`,
  ];
  for (const m of state.models) {
    const count = validPricedDeals.filter((d) => d.model_id === m.id).length;
    pills.push(
      `<button class="pill ${state.selectedModelId === m.id ? 'active' : ''}" data-pill="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${count})</button>`
    );
  }
  bar.innerHTML = pills.join('');
  bar.querySelectorAll('[data-pill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedModelId = btn.dataset.pill;
      renderModelPills();
      renderDeals();
    });
  });
}

function isDealTrusted(d) {
  if (d.trust_level === 'high') return true;
  const badges = d.trust_badges || [];
  return badges.some((b) => b.includes('保固') || b.includes('發票') || b.includes('直營') || b.includes('未拆'));
}

function openChartModal(modelId) {
  const m = state.models.find((x) => x.id === modelId);
  const hist = state.history[modelId];
  if (!m || !hist || !hist.snapshots?.length) return;

  document.getElementById('chartTitle').textContent = `📈 ${m.name} — 價格走勢`;
  const snaps = hist.snapshots;
  const target = m.target_price_twd;
  document.getElementById('chartStats').innerHTML = `
    <span>🏆 歷史最低：<strong>${fmtPrice(hist.all_time_low_twd)}</strong></span>
    <span>🕒 最新最低：<strong>${fmtPrice(hist.last_low_twd)}</strong></span>
    ${target ? `<span>🎯 目標預算：<strong>${fmtPrice(target)}</strong></span>` : ''}
    <span>📊 紀錄次數：<strong>${snaps.length} 次</strong></span>
  `;

  const w = 520, h = 230, padL = 58, padR = 20, padT = 20, padB = 34;
  const prices = snaps.map((s) => s.min_price_twd);
  if (target) prices.push(target);
  const minP = Math.min(...prices) * 0.92;
  const maxP = Math.max(...prices) * 1.05 || minP + 1000;
  const spanP = Math.max(1, maxP - minP);

  const xOf = (i) => snaps.length === 1 ? (padL + w - padR) / 2 : padL + (i / (snaps.length - 1)) * (w - padL - padR);
  const yOf = (p) => padT + (1 - (p - minP) / spanP) * (h - padT - padB);

  const pts = snaps.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.min_price_twd).toFixed(1)}`).join(' ');
  const dots = snaps.map((s, i) => `
    <circle cx="${xOf(i).toFixed(1)}" cy="${yOf(s.min_price_twd).toFixed(1)}" r="4.5" fill="#3b82f6" stroke="#fff" stroke-width="1.5">
      <title>${s.date}：${fmtPrice(s.min_price_twd)}</title>
    </circle>
  `).join('');

  const targetLine = target ? `
    <line x1="${padL}" y1="${yOf(target).toFixed(1)}" x2="${w - padR}" y2="${yOf(target).toFixed(1)}" stroke="#10b981" stroke-dasharray="5,4" stroke-width="1.5" />
    <text x="${w - padR - 4}" y="${(yOf(target) - 5).toFixed(1)}" text-anchor="end" fill="#34d399" font-size="11">預算 ${fmtPrice(target)}</text>
  ` : '';

  const yTicks = [minP, (minP + maxP) / 2, maxP].map((v) => `
    <line x1="${padL}" y1="${yOf(v).toFixed(1)}" x2="${w - padR}" y2="${yOf(v).toFixed(1)}" stroke="#1e293b" stroke-width="1" />
    <text x="${padL - 6}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10">${Math.round(v).toLocaleString()}</text>
  `).join('');

  const firstDate = snaps[0].date.slice(5, 16);
  const lastDate = snaps[snaps.length - 1].date.slice(5, 16);

  document.getElementById('chartContainer').innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
      ${yTicks}
      ${targetLine}
      ${snaps.length > 1 ? `<polyline fill="none" stroke="#60a5fa" stroke-width="2.5" points="${pts}" />` : ''}
      ${dots}
      <text x="${padL}" y="${h - 8}" fill="#94a3b8" font-size="10">${firstDate}</text>
      <text x="${w - padR}" y="${h - 8}" text-anchor="end" fill="#94a3b8" font-size="10">${lastDate}</text>
    </svg>
  `;
  document.getElementById('chartModal').classList.remove('hidden');
}

function renderDeals() {
  const modelMap = new Map(state.models.map((m) => [m.id, m]));
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const marketFilter = document.getElementById('marketFilter').value;
  const conditionFilter = document.getElementById('conditionFilter').value;
  const sortMode = document.getElementById('sortSelect').value;
  const onlyTrusted = document.getElementById('onlyTrusted').checked;
  const onlyFav = document.getElementById('onlyFav').checked;

  const enriched = state.deals
    .filter((d) => {
      const model = modelMap.get(d.model_id);
      if (!model) return false;
      if (state.hiddenDeals.has(d.url)) return false;
      if (isPttDealExpired(d)) return false;
      if (model.target_price_twd != null && d.price_twd != null && d.price_twd > model.target_price_twd) return false;
      const exKws = parseExcludeKeywords(model.exclude_keywords).map((k) => k.toLowerCase());
      if (exKws.length && exKws.some((k) => String(d.title || '').toLowerCase().includes(k))) return false;
      return true;
    })
    .map((d) => {
      const model = modelMap.get(d.model_id);
      const hist = state.history[d.model_id];
      const officialPrice = model?.official_price_twd || hist?.official_price_twd || null;
      const target = model?.target_price_twd ?? null;
      const isUnderBudget = target != null && d.price_twd != null && d.price_twd <= target;
      const diff = target != null && d.price_twd != null ? target - d.price_twd : -Infinity;
      const offSaved = officialPrice != null && d.price_twd != null && d.price_twd < officialPrice ? officialPrice - d.price_twd : 0;
      const offRatio = officialPrice != null && d.price_twd != null && officialPrice > 0 ? d.price_twd / officialPrice : 1;
      const trusted = isDealTrusted(d);
      const trustScore = TRUST_META[d.trust_level]?.score ?? 2;
      const isFav = state.favorites.has(d.url);
      return { ...d, target_price_twd: target, officialPrice, offSaved, offRatio, isUnderBudget, budgetSavings: diff, trusted, trustScore, isFav };
    });

  const pricedAll = enriched.filter((d) => d.price_twd != null);
  document.getElementById('kpiModels').textContent = state.models.filter((m) => m.enabled !== false).length;
  document.getElementById('kpiDeals').textContent = pricedAll.length;
  document.getElementById('kpiUnderBudget').textContent = pricedAll.filter((d) => d.isUnderBudget).length;
  document.getElementById('kpiTrusted').textContent = pricedAll.filter((d) => d.trusted).length;
  document.getElementById('tabDealsCount').textContent = pricedAll.length;
  document.getElementById('favCount').textContent = enriched.filter((d) => d.isFav).length;
  document.getElementById('lastUpdated').textContent = '最後更新：' + fmtTime(state.lastUpdated);

  const restoreBtn = document.getElementById('btnRestoreHidden');
  const hiddenCount = state.hiddenDeals.size;
  document.getElementById('hiddenCount').textContent = hiddenCount;
  restoreBtn.classList.toggle('hidden', hiddenCount === 0);

  let list = enriched.filter((d) => {
    if (state.selectedModelId !== 'all' && d.model_id !== state.selectedModelId) return false;
    if (marketFilter !== 'all' && d.market !== marketFilter) return false;
    if (conditionFilter === 'new' && d.condition !== 'new') return false;
    if (conditionFilter === 'used' && d.condition === 'new') return false;
    if (onlyTrusted && !d.trusted) return false;
    if (onlyFav && !d.isFav) return false;
    if (q) {
      const hay = `${d.title} ${d.model_name} ${d.platform} ${(d.trust_badges || []).join(' ')} ${d.location || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sortMode === 'price_asc') list.sort((a, b) => (a.price_twd ?? 9e9) - (b.price_twd ?? 9e9));
  else if (sortMode === 'price_desc') list.sort((a, b) => (b.price_twd ?? 0) - (a.price_twd ?? 0));
  else if (sortMode === 'under_budget') list.sort((a, b) => b.budgetSavings - a.budgetSavings);
  else if (sortMode === 'trust_first') list.sort((a, b) => b.trustScore - a.trustScore || (a.price_twd ?? 9e9) - (b.price_twd ?? 9e9));
  else if (sortMode === 'newest') list.sort((a, b) => String(b.found_at || '').localeCompare(String(a.found_at || '')));

  const grid = document.getElementById('dealsGrid');
  const pricedList = list.filter((d) => d.price_twd != null);

  if (pricedList.length === 0) {
    grid.innerHTML = `<div class="empty-state">目前沒有符合預算的低價物件。<br/>可直接點擊左側型號下方的快捷電商按鈕，或點擊右上角「☁️ 雲端抓價」！</div>`;
    return;
  }

  grid.innerHTML = pricedList.map((d) => {
    const mInfo = MARKET_LABELS[d.market] || { text: d.market, cls: 'tag-tw' };
    const cLabel = COND_LABELS[d.condition] || '不限';
    const tInfo = TRUST_META[d.trust_level] || TRUST_META.medium;
    const atlBadge = d.is_all_time_low ? `<span class="tag tag-atl">🏆 歷史新低</span>` : '';
    const dropBadge = d.price_drop_twd > 0 ? `<span class="tag tag-deal">📉 降 ${fmtPrice(d.price_drop_twd)}</span>` : '';
    const saveBadge = d.isUnderBudget ? `<span class="tag tag-deal">🔥 低於預算省 ${fmtPrice(d.budgetSavings)}</span>` : '';
    let discountBadge = '';
    if (d.offSaved > 0 && d.offRatio <= 0.95) {
      const zhe = Math.round(d.offRatio * 100);
      const zheText = zhe % 10 === 0 ? `${zhe / 10}折` : `${zhe}折`;
      discountBadge = `<span class="tag tag-discount">💥 約 ${zheText}（比市價省 ${fmtPrice(d.offSaved)}）</span>`;
    }
    const featureBadges = (d.trust_badges || [])
      .slice(0, 4)
      .map((b) => `<span class="tag tag-feature">${escapeHtml(b)}</span>`)
      .join('');
    const locBadge = d.location ? `<span class="tag tag-cond">📍 ${escapeHtml(d.location)}</span>` : '';
    const dateBadge = d.posted_at ? `<span class="tag tag-cond">🗓️ ${escapeHtml(d.posted_at)}</span>` : '';
    const subPrice = d.currency_note && d.currency_note !== 'NT$'
      ? escapeHtml(d.currency_note)
      : d.original_price && d.original_price > d.price_twd
      ? `原價 ${fmtPrice(d.original_price)}` : '';

    return `
      <article class="deal-card ${d.isUnderBudget ? 'under-budget' : ''} ${d.trust_level === 'caution' ? 'caution-card' : ''}">
        <div>
          <div class="deal-badges">
            <span class="tag ${tInfo.cls}">${tInfo.text}</span>
            <span class="tag ${mInfo.cls}">${mInfo.text}</span>
            <span class="tag tag-cond">${cLabel}</span>
            ${atlBadge}${discountBadge}${dropBadge}${saveBadge}${locBadge}${dateBadge}
          </div>
          ${featureBadges ? `<div class="deal-badges" style="margin-top:5px;">${featureBadges}</div>` : ''}
          <div class="deal-model" style="margin-top:8px;">${escapeHtml(d.model_name)}</div>
          <div class="deal-title" title="${escapeHtml(d.title)}">${escapeHtml(d.title)}</div>
        </div>
        <div>
          <div class="deal-price-row">
            <div class="deal-price">${fmtPrice(d.price_twd)}</div>
            <div class="deal-subprice">${subPrice}</div>
          </div>
          <div class="deal-footer">
            <span>${escapeHtml(d.platform)}</span>
            <div class="deal-footer-actions">
              <button class="btn-mini-icon ${d.isFav ? 'fav-active' : ''}" data-fav-url="${escapeHtml(d.url)}" title="收藏">⭐</button>
              <button class="btn-mini-icon" data-hide-url="${escapeHtml(d.url)}" title="略過不看">🙈</button>
              <a class="deal-link" href="${escapeHtml(d.url)}" target="_blank" rel="noopener">查看商品 ↗</a>
            </div>
          </div>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-fav-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.favUrl;
      if (state.favorites.has(url)) state.favorites.delete(url);
      else state.favorites.add(url);
      renderDeals();
      await persistPrefs('Toggle favorite deal');
    });
  });

  grid.querySelectorAll('[data-hide-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.hiddenDeals.add(btn.dataset.hideUrl);
      showToast('已略過此商品（已同步至雲端，可隨時恢復）');
      renderDeals();
      await persistPrefs('Hide deal');
    });
  });
}

function renderPlatformHealth() {
  const bar = document.getElementById('platformHealthBar');
  if (!bar) return;
  if (!state.platformStats) {
    bar.classList.add('hidden');
    return;
  }
  const entries = Object.entries(state.platformStats);
  if (!entries.length) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span style="font-weight:600;">📡 抓價來源狀態：</span>` + entries.map(([name, info]) => {
    const isErr = !info.ok && info.errors > 0;
    const cls = isErr ? 'err' : info.found > 0 ? 'ok' : 'warn';
    const dot = isErr ? '🔴' : info.found > 0 ? '🟢' : '🟡';
    const suffix = isErr ? '受阻' : `${info.found} 筆`;
    return `<span class="health-chip ${cls}">${dot} ${escapeHtml(name)} (${suffix})</span>`;
  }).join('');
}

function renderPurchasedModal() {
  const sumEl = document.getElementById('purchasedSummary');
  const listEl = document.getElementById('purchasedList');
  const totalSaved = state.purchased.reduce((acc, x) => acc + (Number(x.saved_twd) || 0), 0);
  const totalSpent = state.purchased.reduce((acc, x) => acc + (Number(x.bought_price_twd) || 0), 0);

  sumEl.innerHTML = `
    <div>已入手件數：<strong>${state.purchased.length} 件</strong></div>
    <div>累計花費：<strong>${fmtPrice(totalSpent)}</strong></div>
    <div>累計省下：<strong>${fmtPrice(totalSaved)}</strong></div>
  `;

  if (state.purchased.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding:22px;">尚未有已買到紀錄。<br/>在追蹤型號卡片點「✅ 已買到」即可封存並統計省下金額！</div>`;
    return;
  }

  listEl.innerHTML = state.purchased.map((p) => `
    <div class="plat-row">
      <div class="plat-info">
        <div class="plat-name">${escapeHtml(p.name)} <span class="tag tag-deal">省 ${fmtPrice(p.saved_twd)}</span></div>
        <div class="plat-url">入手價 ${fmtPrice(p.bought_price_twd)}（參考價 ${fmtPrice(p.official_price_twd)}）• ${escapeHtml(p.bought_at || '')}</div>
      </div>
      <div class="plat-actions">
        <button class="btn btn-sm btn-danger-ghost" data-del-buy="${escapeHtml(p.id)}">刪除</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-del-buy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delBuy;
      state.purchased = state.purchased.filter((x) => x.id !== id);
      renderPurchasedModal();
      updatePurchasedBtnBadge();
      await persistPrefs('Remove purchased record');
    });
  });
}

function updatePurchasedBtnBadge() {
  const btn = document.getElementById('btnPurchased');
  if (!btn) return;
  const totalSaved = state.purchased.reduce((acc, x) => acc + (Number(x.saved_twd) || 0), 0);
  btn.textContent = totalSaved > 0 ? `🏆 省 ${fmtPrice(totalSaved)}` : '🏆 戰績';
}

function renderAll() {
  renderWatchlist();
  renderPlatformHealth();
  renderModelPills();
  renderDeals();
  updatePurchasedBtnBadge();
}

function switchMobileTab(tab) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('dealsSection').classList.toggle('active-mobile', tab === 'deals');
  document.getElementById('watchlistSection').classList.toggle('active-mobile', tab === 'watchlist');
}

function openGhModal() {
  document.getElementById('ghOwner').value = state.ghConfig.owner;
  document.getElementById('ghRepo').value = state.ghConfig.repo;
  document.getElementById('ghToken').value = state.ghConfig.token;
  document.getElementById('ghModal').classList.remove('hidden');
}

// Add Model
document.getElementById('addModelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('modelName').value.trim();
  if (!name) return;
  const targetPrice = document.getElementById('targetPrice').value.trim();
  const minPrice = document.getElementById('minPrice').value.trim();
  const officialPrice = document.getElementById('officialPrice').value.trim();
  const excludeKeywords = parseExcludeKeywords(document.getElementById('excludeKeywords').value);
  const category = document.getElementById('modelCategory').value;
  const condition = document.querySelector('input[name="condition"]:checked')?.value || 'any';
  const markets = Array.from(document.querySelectorAll('input[name="markets"]:checked')).map((c) => c.value);

  const newItem = {
    id: 'm-' + Math.random().toString(36).slice(2, 10),
    name,
    category,
    target_price_twd: targetPrice ? Number(targetPrice) : null,
    min_price_twd: minPrice ? Number(minPrice) : null,
    official_price_twd: officialPrice ? Number(officialPrice) : null,
    exclude_keywords: excludeKeywords,
    condition,
    markets: markets.length ? markets : ['tw_ecom', 'secondhand', 'overseas'],
    enabled: true,
    created_at: new Date().toISOString(),
  };

  document.getElementById('modelName').value = '';
  document.getElementById('targetPrice').value = '';
  document.getElementById('minPrice').value = '';
  document.getElementById('officialPrice').value = '';
  document.getElementById('excludeKeywords').value = '';
  document.getElementById('addModelForm').classList.add('hidden');
  document.getElementById('btnToggleAddForm').textContent = '➕ 新增追蹤型號';
  await persistModels([...state.models, newItem], `Add model: ${name}`);
});

// Edit Model Save
document.getElementById('editModelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('editModelId').value;
  const name = document.getElementById('editModelName').value.trim();
  if (!name) return;
  const targetVal = document.getElementById('editTargetPrice').value.trim();
  const minVal = document.getElementById('editMinPrice').value.trim();
  const officialVal = document.getElementById('editOfficialPrice').value.trim();
  const excludeKeywords = parseExcludeKeywords(document.getElementById('editExcludeKeywords').value);
  const category = document.getElementById('editModelCategory').value;
  const condition = document.querySelector('input[name="editCondition"]:checked')?.value || 'any';
  const markets = Array.from(document.querySelectorAll('input[name="editMarkets"]:checked')).map((c) => c.value);

  const updated = state.models.map((m) =>
    m.id === id
      ? {
          ...m,
          name,
          category,
          target_price_twd: targetVal ? Number(targetVal) : null,
          min_price_twd: minVal ? Number(minVal) : null,
          official_price_twd: officialVal ? Number(officialVal) : null,
          exclude_keywords: excludeKeywords,
          condition,
          markets: markets.length ? markets : ['tw_ecom', 'secondhand', 'overseas'],
          updated_at: new Date().toISOString(),
        }
      : m
  );

  document.getElementById('editModal').classList.add('hidden');
  await persistModels(updated, `Edit model: ${name}`);
});

// Modals
document.getElementById('closeEditModal').addEventListener('click', () => document.getElementById('editModal').classList.add('hidden'));
document.getElementById('btnCancelEdit').addEventListener('click', () => document.getElementById('editModal').classList.add('hidden'));
document.querySelector('#editModal .modal-backdrop').addEventListener('click', () => document.getElementById('editModal').classList.add('hidden'));

document.getElementById('btnGhSettings').addEventListener('click', openGhModal);
document.getElementById('closeGhModal').addEventListener('click', () => document.getElementById('ghModal').classList.add('hidden'));
document.querySelector('#ghModal .modal-backdrop').addEventListener('click', () => document.getElementById('ghModal').classList.add('hidden'));

function renderPlatformsList() {
  const listEl = document.getElementById('platformsList');
  if (!listEl) return;
  if (state.platforms.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding:18px;">尚未設定任何電商平台</div>`;
    return;
  }
  listEl.innerHTML = state.platforms.map((p) => {
    const mLabel = MARKET_LABELS[p.market]?.text || p.market;
    const tLabel = p.trust_level === 'high' ? '🟢 高保障' : '🟡 一般';
    return `
      <div class="plat-row ${p.enabled === false ? 'disabled' : ''}">
        <div class="plat-info">
          <div class="plat-name">${escapeHtml(p.name)} <span class="tag tag-cond">${mLabel}</span> <span class="tag tag-cond">${tLabel}</span></div>
          <div class="plat-url" title="${escapeHtml(p.url_template)}">${escapeHtml(p.url_template)}</div>
        </div>
        <div class="plat-actions">
          <button class="btn btn-sm btn-ghost" data-edit-plat="${escapeHtml(p.id)}">✏️ 編輯</button>
          <button class="btn btn-sm btn-ghost" data-toggle-plat="${escapeHtml(p.id)}">${p.enabled !== false ? '停用' : '啟用'}</button>
          <button class="btn btn-sm btn-danger-ghost" data-del-plat="${escapeHtml(p.id)}">刪除</button>
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-edit-plat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.platforms.find((p) => p.id === btn.dataset.editPlat);
      if (!target) return;
      document.getElementById('platEditId').value = target.id;
      document.getElementById('platName').value = target.name || '';
      document.getElementById('platUrl').value = target.url_template || '';
      document.getElementById('platMarket').value = target.market || 'tw_ecom';
      document.getElementById('platTrust').value = target.trust_level || 'medium';
      document.getElementById('btnSubmitPlat').textContent = '💾 儲存修改';
      document.getElementById('btnCancelPlatEdit').classList.remove('hidden');
      document.getElementById('platName').focus();
    });
  });

  listEl.querySelectorAll('[data-toggle-plat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.togglePlat;
      const updated = state.platforms.map((p) => (p.id === id ? { ...p, enabled: p.enabled === false } : p));
      await persistPlatforms(updated, `Toggle platform: ${id}`);
    });
  });

  listEl.querySelectorAll('[data-del-plat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delPlat;
      const target = state.platforms.find((p) => p.id === id);
      if (!confirm(`確定要刪除電商「${target?.name || id}」嗎？`)) return;
      const updated = state.platforms.filter((p) => p.id !== id);
      await persistPlatforms(updated, `Remove platform: ${target?.name || id}`);
    });
  });
}

function resetPlatformForm() {
  document.getElementById('platEditId').value = '';
  document.getElementById('platName').value = '';
  document.getElementById('platUrl').value = '';
  document.getElementById('btnSubmitPlat').textContent = '➕ 新增電商';
  document.getElementById('btnCancelPlatEdit').classList.add('hidden');
}

document.getElementById('btnCancelPlatEdit').addEventListener('click', resetPlatformForm);

document.getElementById('btnPlatforms').addEventListener('click', () => {
  resetPlatformForm();
  renderPlatformsList();
  document.getElementById('platformsModal').classList.remove('hidden');
});
document.getElementById('closePlatformsModal').addEventListener('click', () => document.getElementById('platformsModal').classList.add('hidden'));
document.querySelector('#platformsModal .modal-backdrop').addEventListener('click', () => document.getElementById('platformsModal').classList.add('hidden'));

document.getElementById('addPlatformForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const editId = document.getElementById('platEditId').value.trim();
  const name = document.getElementById('platName').value.trim();
  const url = document.getElementById('platUrl').value.trim();
  const market = document.getElementById('platMarket').value;
  const trust = document.getElementById('platTrust').value;
  if (!name || !url) return;

  if (editId) {
    const updated = state.platforms.map((p) =>
      p.id === editId
        ? {
            ...p,
            name,
            market,
            condition: market === 'secondhand' ? 'used' : 'new',
            trust_level: trust,
            trust_badges: trust === 'high' ? ['高保障直營'] : ['自訂平台'],
            url_template: url,
          }
        : p
    );
    resetPlatformForm();
    await persistPlatforms(updated, `Edit platform: ${name}`);
    return;
  }

  const newPlat = {
    id: 'plat-' + Math.random().toString(36).slice(2, 8),
    name,
    market,
    condition: market === 'secondhand' ? 'used' : 'new',
    trust_level: trust,
    trust_badges: trust === 'high' ? ['高保障直營'] : ['自訂平台'],
    url_template: url,
    currency_note: '自訂平台比價',
    enabled: true,
  };

  resetPlatformForm();
  await persistPlatforms([...state.platforms, newPlat], `Add platform: ${name}`);
});

document.getElementById('btnSafeGuide').addEventListener('click', () => document.getElementById('safeModal').classList.remove('hidden'));
document.getElementById('closeSafeModal').addEventListener('click', () => document.getElementById('safeModal').classList.add('hidden'));
document.querySelector('#safeModal .modal-backdrop').addEventListener('click', () => document.getElementById('safeModal').classList.add('hidden'));

document.getElementById('btnSaveGh').addEventListener('click', async () => {
  state.ghConfig = {
    owner: document.getElementById('ghOwner').value.trim(),
    repo: document.getElementById('ghRepo').value.trim(),
    token: document.getElementById('ghToken').value.trim(),
  };
  localStorage.setItem(STORAGE_GH_KEY, JSON.stringify(state.ghConfig));
  localStorage.removeItem(STORAGE_LOCAL_WL_KEY);
  document.getElementById('ghModal').classList.add('hidden');
  showToast('已儲存 GitHub 設定，正在同步...');
  await loadData();
});

document.getElementById('btnClearGh').addEventListener('click', async () => {
  localStorage.removeItem(STORAGE_GH_KEY);
  state.ghConfig = loadGhConfig();
  state.watchlistSha = null;
  document.getElementById('ghModal').classList.add('hidden');
  showToast('已清除 GitHub Token');
  await loadData();
});

document.getElementById('btnToggleAddForm').addEventListener('click', () => {
  const form = document.getElementById('addModelForm');
  const isHidden = form.classList.toggle('hidden');
  document.getElementById('btnToggleAddForm').textContent = isHidden ? '➕ 新增追蹤型號' : '▲ 收合新增表單';
  if (!isHidden) document.getElementById('modelName').focus();
});

document.getElementById('btnReloadData').addEventListener('click', async () => {
  const btn = document.getElementById('btnReloadData');
  btn.disabled = true;
  btn.textContent = '⏳ 讀取中...';
  try {
    await loadData();
    showToast('✅ 已重新整理最新資料！');
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ 重新整理';
  }
});

document.getElementById('btnCloudRefresh').addEventListener('click', triggerCloudRefresh);

document.getElementById('closeChartModal').addEventListener('click', () => document.getElementById('chartModal').classList.add('hidden'));
document.querySelector('#chartModal .modal-backdrop').addEventListener('click', () => document.getElementById('chartModal').classList.add('hidden'));

document.getElementById('btnCopySyncLink').addEventListener('click', async () => {
  const cfg = {
    owner: document.getElementById('ghOwner').value.trim(),
    repo: document.getElementById('ghRepo').value.trim(),
    token: document.getElementById('ghToken').value.trim(),
  };
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    showToast('請先填好帳號、Repo 與 Token');
    return;
  }
  const syncUrl = `${window.location.origin}${window.location.pathname}#sync=${encodeURIComponent(b64EncodeUtf8(JSON.stringify(cfg)))}`;
  try {
    await navigator.clipboard.writeText(syncUrl);
    showToast('✅ 已複製手機快速同步連結！貼到手機瀏覽器打開即可 1 秒完成同步');
  } catch {
    prompt('請手動複製這串手機同步連結：', syncUrl);
  }
});

document.getElementById('btnThemeToggle').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  localStorage.setItem(STORAGE_THEME_KEY, next);
  applyTheme(next);
});

document.getElementById('btnPurchased').addEventListener('click', () => {
  renderPurchasedModal();
  document.getElementById('purchasedModal').classList.remove('hidden');
});
document.getElementById('closePurchasedModal').addEventListener('click', () => document.getElementById('purchasedModal').classList.add('hidden'));
document.querySelector('#purchasedModal .modal-backdrop').addEventListener('click', () => document.getElementById('purchasedModal').classList.add('hidden'));

document.getElementById('btnRestoreHidden').addEventListener('click', async () => {
  state.hiddenDeals.clear();
  showToast('已恢復所有略過的商品');
  renderDeals();
  await persistPrefs('Restore all hidden deals');
});

['searchInput', 'marketFilter', 'conditionFilter', 'sortSelect', 'onlyTrusted', 'onlyFav'].forEach((id) => {
  document.getElementById(id).addEventListener('input', renderDeals);
  document.getElementById(id).addEventListener('change', renderDeals);
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchMobileTab(btn.dataset.tab));
});

loadData();
