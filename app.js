const STORAGE_GH_KEY = 'edeals_gh_config_v1';
const STORAGE_LOCAL_WL_KEY = 'edeals_local_watchlist_v1';
const STORAGE_LOCAL_PLAT_KEY = 'edeals_local_platforms_v1';

const state = {
  models: [],
  deals: [],
  platforms: [],
  history: {},
  lastUpdated: null,
  selectedModelId: 'all',
  ghConfig: loadGhConfig(),
  watchlistSha: null,
  platformsSha: null,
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
    .replace(/[™®©]/g, '')
    .trim();
}

function buildQuickSearchLinks(modelName) {
  const q = encodeURIComponent(normalizeSearchQuery(modelName));
  const base = [
    { label: 'PChome', url: `https://24h.pchome.com.tw/search/?q=${q}` },
    { label: 'PTT', url: `https://www.ptt.cc/bbs/HardwareSale/search?q=${q}` },
  ];
  const dynamic = state.platforms
    .filter((p) => p.enabled !== false && p.url_template)
    .map((p) => ({
      label: p.name.replace('全網比價', '').replace(' 購物網', '').replace(' Carousell', '').trim(),
      url: p.url_template.includes('{q}') ? p.url_template.replace(/\{q\}/g, q) : p.url_template,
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
    showToast('✅ 已觸發雲端抓價！約 1 分鐘後重新整理頁面即可看到最新價格');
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
  } catch {
    const localOverride = localStorage.getItem(STORAGE_LOCAL_WL_KEY);
    if (localOverride) state.models = JSON.parse(localOverride);
  }

  try {
    const dealsRes = await fetch(`./data/deals.json${bust}`);
    const dealsData = await dealsRes.json();
    state.deals = Array.isArray(dealsData.deals) ? dealsData.deals : [];
    state.lastUpdated = dealsData.last_updated || null;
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
    const histRes = await fetch(`./data/history.json${bust}`);
    if (histRes.ok) {
      const histData = await histRes.json();
      state.history = histData.models || {};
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

function openEditModal(modelId) {
  const m = state.models.find((item) => item.id === modelId);
  if (!m) return;
  document.getElementById('editModelId').value = m.id;
  document.getElementById('editModelName').value = m.name || '';
  document.getElementById('editTargetPrice').value = m.target_price_twd ?? '';
  document.getElementById('editMinPrice').value = m.min_price_twd ?? '';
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
      .map((l) => `<a class="quick-link" href="${l.url}" target="_blank" rel="noopener">${l.label}</a>`)
      .join('');
    const targetStr = m.target_price_twd ? `預算 ≤ ${fmtPrice(m.target_price_twd)}` : '不限預算';
    const minStr = m.min_price_twd ? ` • 最低 ≥ ${fmtPrice(m.min_price_twd)}` : '';
    const condStr = m.condition === 'new' ? '僅全新' : m.condition === 'used' ? '二手/福利' : '新舊不限';
    const hist = state.history[m.id];
    const histHtml = hist?.all_time_low_twd
      ? `<div class="model-history">🏆 歷史最低：${fmtPrice(hist.all_time_low_twd)}${hist.previous_low_twd && hist.last_low_twd && hist.last_low_twd < hist.previous_low_twd ? `（較前次降 ${fmtPrice(hist.previous_low_twd - hist.last_low_twd)}）` : ''}</div>`
      : '';

    return `
      <div class="model-card ${m.enabled === false ? 'disabled' : ''}">
        <div class="model-card-top">
          <div>
            <div class="model-name" data-filter-model="${escapeHtml(m.id)}">${escapeHtml(m.name)}</div>
            <div class="model-meta">
              <span>${escapeHtml(m.category || '電子產品')}</span>
              <span>•</span><span>${targetStr}${minStr}</span>
              <span>•</span><span>${condStr}</span>
            </div>
            ${histHtml}
          </div>
          <div class="model-actions">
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
  const modelIds = new Set(state.models.map((m) => m.id));
  const validDeals = state.deals.filter((d) => modelIds.has(d.model_id));
  const pills = [
    `<button class="pill ${state.selectedModelId === 'all' ? 'active' : ''}" data-pill="all">全部型號 (${validDeals.length})</button>`,
  ];
  for (const m of state.models) {
    const count = validDeals.filter((d) => d.model_id === m.id).length;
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

function renderDeals() {
  const modelMap = new Map(state.models.map((m) => [m.id, m]));
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const marketFilter = document.getElementById('marketFilter').value;
  const conditionFilter = document.getElementById('conditionFilter').value;
  const sortMode = document.getElementById('sortSelect').value;
  const onlyUnderBudget = document.getElementById('onlyUnderBudget').checked;
  const onlyTrusted = document.getElementById('onlyTrusted').checked;

  const enriched = state.deals
    .filter((d) => modelMap.has(d.model_id))
    .map((d) => {
      const model = modelMap.get(d.model_id);
      const target = model?.target_price_twd ?? null;
      const isUnderBudget = target != null && d.price_twd != null && d.price_twd <= target;
      const diff = target != null && d.price_twd != null ? target - d.price_twd : -Infinity;
      const trusted = isDealTrusted(d);
      const trustScore = TRUST_META[d.trust_level]?.score ?? 2;
      return { ...d, target_price_twd: target, isUnderBudget, budgetSavings: diff, trusted, trustScore };
    });

  document.getElementById('kpiModels').textContent = state.models.filter((m) => m.enabled !== false).length;
  document.getElementById('kpiDeals').textContent = enriched.length;
  document.getElementById('kpiUnderBudget').textContent = enriched.filter((d) => d.isUnderBudget).length;
  document.getElementById('kpiTrusted').textContent = enriched.filter((d) => d.trusted).length;
  document.getElementById('tabDealsCount').textContent = enriched.length;
  document.getElementById('lastUpdated').textContent = '最後更新：' + fmtTime(state.lastUpdated);

  let list = enriched.filter((d) => {
    if (state.selectedModelId !== 'all' && d.model_id !== state.selectedModelId) return false;
    if (marketFilter !== 'all' && d.market !== marketFilter) return false;
    if (conditionFilter === 'new' && d.condition !== 'new') return false;
    if (conditionFilter === 'used' && d.condition === 'new') return false;
    if (onlyUnderBudget && !d.isUnderBudget) return false;
    if (onlyTrusted && !d.trusted) return false;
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
  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state">目前沒有符合條件的低價物件。<br/>試試放寬篩選條件，或點擊右上角「🔄 立即雲端更新」！</div>`;
    return;
  }

  grid.innerHTML = list.map((d) => {
    const mInfo = MARKET_LABELS[d.market] || { text: d.market, cls: 'tag-tw' };
    const cLabel = COND_LABELS[d.condition] || '不限';
    const tInfo = TRUST_META[d.trust_level] || TRUST_META.medium;
    const atlBadge = d.is_all_time_low ? `<span class="tag tag-atl">🏆 歷史新低</span>` : '';
    const dropBadge = d.price_drop_twd > 0 ? `<span class="tag tag-deal">📉 降 ${fmtPrice(d.price_drop_twd)}</span>` : '';
    const saveBadge = d.isUnderBudget ? `<span class="tag tag-deal">🔥 低於預算省 ${fmtPrice(d.budgetSavings)}</span>` : '';
    const featureBadges = (d.trust_badges || [])
      .slice(0, 4)
      .map((b) => `<span class="tag tag-feature">${escapeHtml(b)}</span>`)
      .join('');
    const locBadge = d.location ? `<span class="tag tag-cond">📍 ${escapeHtml(d.location)}</span>` : '';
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
            ${atlBadge}${dropBadge}${saveBadge}${locBadge}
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

// Add Model
document.getElementById('addModelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('modelName').value.trim();
  if (!name) return;
  const targetPrice = document.getElementById('targetPrice').value.trim();
  const minPrice = document.getElementById('minPrice').value.trim();
  const category = document.getElementById('modelCategory').value;
  const condition = document.querySelector('input[name="condition"]:checked')?.value || 'any';
  const markets = Array.from(document.querySelectorAll('input[name="markets"]:checked')).map((c) => c.value);

  const newItem = {
    id: 'm-' + Math.random().toString(36).slice(2, 10),
    name,
    category,
    target_price_twd: targetPrice ? Number(targetPrice) : null,
    min_price_twd: minPrice ? Number(minPrice) : null,
    condition,
    markets: markets.length ? markets : ['tw_ecom', 'secondhand', 'overseas'],
    enabled: true,
    created_at: new Date().toISOString(),
  };

  document.getElementById('modelName').value = '';
  document.getElementById('targetPrice').value = '';
  document.getElementById('minPrice').value = '';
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
          <button class="btn btn-sm btn-ghost" data-toggle-plat="${escapeHtml(p.id)}">${p.enabled !== false ? '停用' : '啟用'}</button>
          <button class="btn btn-sm btn-danger-ghost" data-del-plat="${escapeHtml(p.id)}">刪除</button>
        </div>
      </div>
    `;
  }).join('');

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

document.getElementById('btnPlatforms').addEventListener('click', () => {
  renderPlatformsList();
  document.getElementById('platformsModal').classList.remove('hidden');
});
document.getElementById('closePlatformsModal').addEventListener('click', () => document.getElementById('platformsModal').classList.add('hidden'));
document.querySelector('#platformsModal .modal-backdrop').addEventListener('click', () => document.getElementById('platformsModal').classList.add('hidden'));

document.getElementById('addPlatformForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('platName').value.trim();
  const url = document.getElementById('platUrl').value.trim();
  const market = document.getElementById('platMarket').value;
  const trust = document.getElementById('platTrust').value;
  if (!name || !url) return;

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

  document.getElementById('platName').value = '';
  document.getElementById('platUrl').value = '';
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

document.getElementById('btnCloudRefresh').addEventListener('click', triggerCloudRefresh);

['searchInput', 'marketFilter', 'conditionFilter', 'sortSelect', 'onlyUnderBudget', 'onlyTrusted'].forEach((id) => {
  document.getElementById(id).addEventListener('input', renderDeals);
  document.getElementById(id).addEventListener('change', renderDeals);
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchMobileTab(btn.dataset.tab));
});

loadData();
