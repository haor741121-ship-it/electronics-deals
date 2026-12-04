const STORAGE_GH_KEY = 'edeals_gh_config_v1';
const STORAGE_LOCAL_WL_KEY = 'edeals_local_watchlist_v1';

const state = {
  models: [],
  deals: [],
  lastUpdated: null,
  selectedModelId: 'all',
  ghConfig: loadGhConfig(),
  watchlistSha: null,
};

const MARKET_LABELS = {
  tw_ecom: { text: '🇹🇼 台灣電商', cls: 'tag-tw' },
  secondhand: { text: '♻️ 二手 / 福利', cls: 'tag-used' },
  overseas: { text: '🌏 海外電商', cls: 'tag-overseas' },
};

const COND_LABELS = { new: '全新', used: '二手', refurbished: '福利品' };

function detectGhFromUrl() {
  const host = window.location.hostname || '';
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (host.endsWith('.github.io')) {
    return {
      owner: host.replace('.github.io', ''),
      repo: pathParts[0] || '',
    };
  }
  return { owner: '', repo: '' };
}

function loadGhConfig() {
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

function buildQuickSearchLinks(modelName) {
  const q = encodeURIComponent(modelName);
  return [
    { label: 'BigGo', url: `https://biggo.com.tw/s/${q}/?sort=lp` },
    { label: 'PChome', url: `https://24h.pchome.com.tw/search/?q=${q}` },
    { label: 'momo', url: `https://www.momoshop.com.tw/search/searchShop.jsp?keyword=${q}` },
    { label: '蝦皮', url: `https://shopee.tw/search?keyword=${q}&order=asc&sortBy=price` },
    { label: 'PTT', url: `https://www.ptt.cc/bbs/HardwareSale/search?q=${q}` },
    { label: 'Amazon US', url: `https://www.amazon.com/s?k=${q}&s=price-asc-rank` },
    { label: '日亞', url: `https://www.amazon.co.jp/s?k=${q}&s=price-asc-rank` },
  ];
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

async function fetchWatchlistFromGitHub() {
  const { owner, repo, token } = state.ghConfig;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/data/watchlist.json?t=${Date.now()}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error('讀取 GitHub watchlist 失敗');
  const data = await res.json();
  state.watchlistSha = data.sha;
  return JSON.parse(b64DecodeUtf8(data.content));
}

async function saveWatchlistToGitHub(models, commitMsg) {
  const { owner, repo, token } = state.ghConfig;
  if (!state.watchlistSha) {
    await fetchWatchlistFromGitHub();
  }
  const content = JSON.stringify({ models }, null, 2) + '\n';
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/data/watchlist.json`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: commitMsg,
      content: b64EncodeUtf8(content),
      sha: state.watchlistSha,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub 寫入失敗 (${res.status})`);
  }
  const result = await res.json();
  state.watchlistSha = result.content.sha;
}

async function triggerCloudRefresh() {
  if (!isGhSynced()) {
    openGhModal();
    showToast('請先設定 GitHub Token 即可一鍵觸發雲端抓價');
    return;
  }
  const { owner, repo, token } = state.ghConfig;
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
    showToast('✅ 已觸發雲端抓價！約 1~2 分鐘後重新整理頁面即可看到最新價格');
  } else {
    const err = await res.json().catch(() => ({}));
    showToast('觸發失敗：' + (err.message || res.status));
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
  } catch (e) {
    const localOverride = localStorage.getItem(STORAGE_LOCAL_WL_KEY);
    if (localOverride) state.models = JSON.parse(localOverride);
  }

  try {
    const dealsRes = await fetch(`./data/deals.json${bust}`);
    const dealsData = await dealsRes.json();
    state.deals = Array.isArray(dealsData.deals) ? dealsData.deals : [];
    state.lastUpdated = dealsData.last_updated || null;
  } catch {}

  renderAll();
}

async function persistModels(newModels, commitMsg) {
  state.models = newModels;
  if (isGhSynced()) {
    try {
      await saveWatchlistToGitHub(newModels, commitMsg);
      showToast('✅ 已同步到 GitHub！下次排程（或按立即更新）將生效');
    } catch (e) {
      showToast('GitHub 同步失敗：' + e.message);
    }
  } else {
    localStorage.setItem(STORAGE_LOCAL_WL_KEY, JSON.stringify(newModels));
    showToast('已更新本機清單（點右上角「GitHub 同步設定」即可同步到雲端）');
  }
  renderAll();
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
      .map((l) => `<a class="quick-link" href="${l.url}" target="_blank" rel="noopener">${l.label}</a>`)
      .join('');
    const targetStr = m.target_price_twd ? `預算 ≤ ${fmtPrice(m.target_price_twd)}` : '不限預算';
    const condStr = m.condition === 'new' ? '僅全新' : m.condition === 'used' ? '二手/福利' : '新舊不限';
    return `
      <div class="model-card ${m.enabled === false ? 'disabled' : ''}">
        <div class="model-card-top">
          <div>
            <div class="model-name" data-filter-model="${escapeHtml(m.id)}">${escapeHtml(m.name)}</div>
            <div class="model-meta">
              <span>${escapeHtml(m.category || '電子產品')}</span>
              <span>•</span><span>${targetStr}</span>
              <span>•</span><span>${condStr}</span>
            </div>
          </div>
          <div class="model-actions">
            <button class="btn btn-sm btn-ghost" data-toggle-model="${escapeHtml(m.id)}">
              ${m.enabled !== false ? '暫停' : '啟用'}
            </button>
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

function renderModelPills() {
  const bar = document.getElementById('modelFilterPills');
  const pills = [
    `<button class="pill ${state.selectedModelId === 'all' ? 'active' : ''}" data-pill="all">全部型號 (${state.deals.length})</button>`,
  ];
  for (const m of state.models) {
    const count = state.deals.filter((d) => d.model_id === m.id).length;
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

function renderDeals() {
  const modelMap = new Map(state.models.map((m) => [m.id, m]));
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const marketFilter = document.getElementById('marketFilter').value;
  const conditionFilter = document.getElementById('conditionFilter').value;
  const sortMode = document.getElementById('sortSelect').value;
  const onlyUnderBudget = document.getElementById('onlyUnderBudget').checked;

  const enriched = state.deals
    .filter((d) => modelMap.has(d.model_id))
    .map((d) => {
      const model = modelMap.get(d.model_id);
      const target = model?.target_price_twd ?? null;
      const isUnderBudget = target != null && d.price_twd != null && d.price_twd <= target;
      const diff = target != null && d.price_twd != null ? target - d.price_twd : -Infinity;
      return { ...d, target_price_twd: target, isUnderBudget, budgetSavings: diff };
    });

  document.getElementById('kpiModels').textContent = state.models.filter((m) => m.enabled !== false).length;
  document.getElementById('kpiDeals').textContent = enriched.length;
  document.getElementById('kpiUnderBudget').textContent = enriched.filter((d) => d.isUnderBudget).length;
  document.getElementById('tabDealsCount').textContent = enriched.length;
  document.getElementById('lastUpdated').textContent = '最後更新：' + fmtTime(state.lastUpdated);

  let list = enriched.filter((d) => {
    if (state.selectedModelId !== 'all' && d.model_id !== state.selectedModelId) return false;
    if (marketFilter !== 'all' && d.market !== marketFilter) return false;
    if (conditionFilter === 'new' && d.condition !== 'new') return false;
    if (conditionFilter === 'used' && d.condition === 'new') return false;
    if (onlyUnderBudget && !d.isUnderBudget) return false;
    if (q && !`${d.title} ${d.model_name} ${d.platform}`.toLowerCase().includes(q)) return false;
    return true;
  });

  if (sortMode === 'price_asc') list.sort((a, b) => (a.price_twd ?? 9e9) - (b.price_twd ?? 9e9));
  else if (sortMode === 'price_desc') list.sort((a, b) => (b.price_twd ?? 0) - (a.price_twd ?? 0));
  else if (sortMode === 'under_budget') list.sort((a, b) => b.budgetSavings - a.budgetSavings);
  else if (sortMode === 'newest') list.sort((a, b) => String(b.found_at || '').localeCompare(String(a.found_at || '')));

  const grid = document.getElementById('dealsGrid');
  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state">目前沒有符合條件的低價物件。<br/>新增型號後，請點右上角「🔄 立即雲端更新」或等待下次 08:00 / 20:00 自動更新。</div>`;
    return;
  }

  grid.innerHTML = list.map((d) => {
    const mInfo = MARKET_LABELS[d.market] || { text: d.market, cls: 'tag-tw' };
    const cLabel = COND_LABELS[d.condition] || '不限';
    const saveBadge = d.isUnderBudget ? `<span class="tag tag-deal">🔥 低於預算省 ${fmtPrice(d.budgetSavings)}</span>` : '';
    const subPrice = d.currency_note && d.currency_note !== 'NT$'
      ? escapeHtml(d.currency_note)
      : d.original_price && d.original_price > d.price_twd
      ? `原價 ${fmtPrice(d.original_price)}` : '';

    return `
      <article class="deal-card ${d.isUnderBudget ? 'under-budget' : ''}">
        <div>
          <div class="deal-badges">
            <span class="tag ${mInfo.cls}">${mInfo.text}</span>
            <span class="tag tag-cond">${cLabel}</span>
            ${saveBadge}
          </div>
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
            <a class="deal-link" href="${escapeHtml(d.url)}" target="_blank" rel="noopener">查看商品 ↗</a>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function renderAll() {
  renderWatchlist();
  renderModelPills();
  renderDeals();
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

document.getElementById('addModelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('modelName').value.trim();
  if (!name) return;
  const targetPrice = document.getElementById('targetPrice').value.trim();
  const category = document.getElementById('modelCategory').value;
  const condition = document.querySelector('input[name="condition"]:checked')?.value || 'any';
  const markets = Array.from(document.querySelectorAll('input[name="markets"]:checked')).map((c) => c.value);

  const newItem = {
    id: 'm-' + Math.random().toString(36).slice(2, 10),
    name,
    category,
    target_price_twd: targetPrice ? Number(targetPrice) : null,
    condition,
    markets: markets.length ? markets : ['tw_ecom', 'secondhand', 'overseas'],
    enabled: true,
    created_at: new Date().toISOString(),
  };

  document.getElementById('modelName').value = '';
  document.getElementById('targetPrice').value = '';
  await persistModels([...state.models, newItem], `Add model: ${name}`);
});

document.getElementById('btnGhSettings').addEventListener('click', openGhModal);
document.getElementById('closeGhModal').addEventListener('click', () => document.getElementById('ghModal').classList.add('hidden'));
document.querySelector('#ghModal .modal-backdrop').addEventListener('click', () => document.getElementById('ghModal').classList.add('hidden'));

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

document.getElementById('btnCloudRefresh').addEventListener('click', triggerCloudRefresh);

['searchInput', 'marketFilter', 'conditionFilter', 'sortSelect', 'onlyUnderBudget'].forEach((id) => {
  document.getElementById(id).addEventListener('input', renderDeals);
  document.getElementById(id).addEventListener('change', renderDeals);
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchMobileTab(btn.dataset.tab));
});

loadData();
