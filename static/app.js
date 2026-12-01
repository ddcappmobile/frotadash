const fmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const qFmt = n => fmt.format(Math.round(Number(n || 0)));
const theme = getComputedStyle(document.documentElement);
const color = theme.getPropertyValue('--ford-skyview').trim() || '#066FEF';
const light = theme.getPropertyValue('--ford-blue-soft').trim() || '#CFE0FA';
const textColor = theme.getPropertyValue('--ford-blue').trim() || '#00095B';
const muted = theme.getPropertyValue('--text-muted').trim() || '#B4BED3';
const tooltipBg = theme.getPropertyValue('--surface-2').trim() || '#0A2348';
const chartGrid = theme.getPropertyValue('--line-soft').trim() || '#D9E1EF';
const chartCanvasBg = theme.getPropertyValue('--surface-1').trim() || '#00142E';
const chartRefs = {};
const $ = id => document.getElementById(id);
let map, mapLayer, timer, baseLayer;
let refreshSeq = 0;
let refreshController = null;
let detailsPage = 0;
const FILTER_LABELS = {
  marca: 'Marca',
  modelo: 'Modelo',
  tipo: 'Tipo',
  uf: 'UF',
  municipio: 'Município',
  ano: 'Ano'
};

const barScale = ['#1700F4', '#1E40D8', '#066FEF', '#2C7EEF', '#5A99F1', '#89B8F5', '#BCD5F8'];

function barIntensityColor(index, total) {
  if (!total || total <= 1) return barScale[0];
  const pos = Math.floor((index / Math.max(total - 1, 1)) * (barScale.length - 1));
  return barScale[Math.min(pos, barScale.length - 1)];
}

function signalLevel(value, max) {
  const ratio = max > 0 ? (Number(value || 0) / Number(max || 1)) : 0;
  if (ratio >= 0.66) return 'signal-high';
  if (ratio >= 0.33) return 'signal-mid';
  return 'signal-low';
}

function signalCell(value, max, suffix = '') {
  const level = signalLevel(value, max);
  const text = typeof value === 'number' ? qFmt(value) : value;
  return `<span class="signal-num"><i class="signal-dot ${level}"></i>${text}${suffix}</span>`;
}

function mapSignalColor(value, max) {
  const ratio = max > 0 ? Number(value || 0) / Number(max || 1) : 0;
  if (ratio >= 0.66) return '#1700F4';
  if (ratio >= 0.33) return '#4f98f4';
  return '#b8d2f7';
}

function updateMapLegend(maxValue) {
  const lowEl = $('legend-low');
  const midEl = $('legend-mid');
  const highEl = $('legend-high');
  if (!lowEl || !midEl || !highEl) return;
  const max = Math.max(1, Number(maxValue || 0));
  const low = max / 3;
  const mid = (max * 2) / 3;
  lowEl.textContent = `baixo ate ${compact(low)}`;
  midEl.textContent = `medio ate ${compact(mid)}`;
  highEl.textContent = `alto acima de ${compact(mid)}`;
}

function compactViewport() {
  return window.matchMedia('(max-width: 480px)').matches;
}

function chartOptions(horizontal = true) {
  const isCompact = compactViewport();
  return {
    indexAxis: horizontal ? 'y' : 'x', responsive: true, maintainAspectRatio: false,
    animation: { duration: isCompact ? 140 : 260 },
    plugins: {
      legend: { display: false },
      tooltip: { backgroundColor: tooltipBg, titleColor: '#fff', bodyColor: '#eee', callbacks: { label: c => ` ${qFmt(c.raw)}` } }
    },
    scales: {
      x: { grid: { color: chartGrid }, ticks: { color: muted, font: { size: isCompact ? 10 : 11 }, maxTicksLimit: isCompact ? 4 : 7, callback: value => compact(Number(value)) }, border: { display: false } },
      y: { grid: { display: false }, ticks: { color: textColor, autoSkip: isCompact, maxTicksLimit: isCompact ? 6 : 10, font: { size: isCompact ? 10 : 11 } }, border: { display: false } }
    }
  };
}

function compact(n) {
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toLocaleString('pt-BR', {maximumFractionDigits:1})} mi`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toLocaleString('pt-BR', {maximumFractionDigits:0})} mil`;
  return qFmt(n);
}

function normalizeFilterValue(value) {
  return String(value || '')
    .toUpperCase()
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ');
}

function barChart(id, items, colorValue = color, filterKey = '') {
  const ctx = $(id);
  const wrap = ctx?.parentElement;
  if (chartRefs[id]) chartRefs[id].destroy();
  if (wrap) {
    wrap.classList.remove('is-empty');
    wrap.removeAttribute('data-empty');
  }
  if (!items?.length) {
    if (wrap) {
      wrap.classList.add('is-empty');
      wrap.dataset.empty = 'Sem dados para os filtros selecionados';
    }
    return;
  }
  const values = items.map(x => Number(x.value));
  const backgrounds = Array.isArray(colorValue)
    ? values.map((_, i) => colorValue[i % colorValue.length])
    : values.map((_, i) => barIntensityColor(i, values.length));

  chartRefs[id] = new Chart(ctx, {
    type: 'bar',
    data: { labels: items.map(x => (compactViewport() && x.name.length > 20 ? `${x.name.slice(0, 19)}...` : x.name)), datasets: [{ data: values, backgroundColor: backgrounds, hoverBackgroundColor: light, borderRadius: 2, barPercentage: .76, categoryPercentage: .84 }] },
    options: {
      ...chartOptions(true),
      onClick: (_, elements) => {
        if (!filterKey || !elements?.length) return;
        const idx = elements[0].index;
        const selected = items[idx]?.name;
        if (selected) applyChartFilter(filterKey, selected);
      }
    }
  });
}

function pieChart(id, items, filterKey = '') {
  const ctx = $(id);
  const wrap = ctx?.parentElement;
  if (chartRefs[id]) chartRefs[id].destroy();
  if (wrap) {
    wrap.classList.remove('is-empty');
    wrap.removeAttribute('data-empty');
  }
  if (!items?.length) {
    if (wrap) {
      wrap.classList.add('is-empty');
      wrap.dataset.empty = 'Sem dados para os filtros selecionados';
    }
    return;
  }
  const colors = [
    color,
    '#2C7EEF',
    '#4E94F2',
    '#75AAF4',
    '#98BEEA',
    '#C2D5F0',
    '#D8E4F5',
    '#E8EEF8',
    '#1700F4',
    '#00142E'
  ];
  chartRefs[id] = new Chart(ctx, {
    type: 'pie',
    data: { labels: items.map(x => x.name), datasets: [{ data: items.map(x => Number(x.value)), backgroundColor: items.map((_, i) => colors[i % colors.length]), borderColor: chartCanvasBg, borderWidth: 1 }] },
    options: { responsive: true, maintainAspectRatio: false,
      onClick: (_, elements) => {
        if (!filterKey || !elements?.length) return;
        const idx = elements[0].index;
        const selected = items[idx]?.name;
        if (selected) applyChartFilter(filterKey, selected);
      },
      plugins: {
      legend: { position: 'right', labels: { color: textColor, boxWidth: 9, boxHeight: 9, padding: 12, font: { size: 11 }, generateLabels(chart) {
        const data = chart.data; if (!data.labels.length) return [];
        const values = data.datasets[0].data; const total = values.reduce((a,b)=>a+b,0);
        return data.labels.map((label, i) => ({ text: label.length>19 ? label.slice(0,18)+'…' : label, fillStyle: colors[i%colors.length], strokeStyle:chartCanvasBg, hidden:false, index:i, value: values[i], pct: total ? (values[i]/total*100).toFixed(1) : 0 }));
      } } },
      tooltip: { backgroundColor: tooltipBg, callbacks: { label: c => ` ${qFmt(c.raw)} (${(c.raw/c.dataset.data.reduce((a,b)=>a+b,0)*100).toFixed(1)}%)` } }
    }}
  });
}

function applyChartFilter(filterKey, value) {
  if (!Slicers.has(filterKey)) return;
  Slicers.toggle(filterKey, normalizeFilterValue(value));
}

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

const REQUEST_TIMEOUT_MS = 120000;
let busyTimer = null;

function setBusy(on, text = 'Atualizando dados…') {
  const box = $('busy');
  if (!box) return;
  $('dashboard')?.classList.toggle('is-loading', on);
  clearInterval(busyTimer);
  busyTimer = null;
  if (!on) {
    box.classList.add('hidden');
    return;
  }
  const started = Date.now();
  box.classList.remove('hidden', 'is-error');
  $('busy-text').textContent = text;
  $('busy-time').textContent = '0 s';
  busyTimer = setInterval(() => {
    $('busy-time').textContent = `${Math.floor((Date.now() - started) / 1000)} s`;
  }, 1000);
}

function showBusyError(text) {
  const box = $('busy');
  if (!box) return;
  box.classList.remove('hidden');
  box.classList.add('is-error');
  $('busy-text').textContent = text;
  $('busy-time').textContent = '';
}

async function fetchJson(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const PAGE_FLAGS = { frota: { includeDetalhes: '1' }, indicadores: { includeDetalhes: '1' }, comparador: { includeComparador: '1' }, analise: {} };
const pageApi = page => (page === 'analise' ? 'analise' : 'dashboard');
const activePageName = () => document.querySelector('.tab.active')?.dataset?.page || 'frota';

function withPageFlags(params, page) {
  for (const [key, value] of Object.entries(PAGE_FLAGS[page] || {})) params.set(key, value);
  if (page === 'frota' || page === 'indicadores') params.set('detalhesPagina', String(detailsPage));
  return params;
}

async function refresh() {
  const seq = ++refreshSeq;
  const page = activePageName();
  const isAnalysis = page === 'analise';
  const query = withPageFlags(Slicers.params(), page).toString();
  const suffix = query ? `?${query}` : '';
  if (refreshController) refreshController.abort();
  const controller = new AbortController();
  refreshController = controller;
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  setBusy(true, isAnalysis ? 'Calculando tendências e concorrência…' : 'Atualizando dados…');
  try {
  const [optionsRes, data] = await Promise.all([
    fetchJson(`/api/options${suffix}`, controller.signal),
    fetchJson(`/api/${pageApi(page)}${suffix}`, controller.signal),
  ]);
  if (seq !== refreshSeq) return;
  if (optionsRes.ready) Slicers.setOptions(optionsRes.options);
  if (!data.ready) return;
  renderPage(page, data);
  updateFilterChips();
  for (const chart of Object.values(chartRefs)) chart.resize();
  } catch (err) {
    if (seq !== refreshSeq) return;
    showBusyError(err.name === 'AbortError'
      ? 'A consulta demorou mais de 2 min. Aplique filtros e tente novamente.'
      : 'Falha ao atualizar os dados. Tente novamente.');
  } finally {
    clearTimeout(timeout);
    if (seq === refreshSeq && !$('busy')?.classList.contains('is-error')) setBusy(false);
  }
}

/* ---------- Card-level controls: Top N, local filter, table search ---------- */

const BAR_TOPS = [5, 10, 20, 50];
const PIE_TOPS = [5, 8, 10, 15, 20];
const fold = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const FUNNEL_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
const pageData = {};
const cardState = {};

// anchor = id of an element inside the card; dim = the card's own dimension (excluded from its local filter).
const CARDS = {
  total: { anchor: 'total', render: d => { $('total').textContent = qFmt(d.total); } },
  brand: { anchor: 'brandChart', dim: 'marca', top: 10, render: (d, n) => barChart('brandChart', d.marca.slice(0, n), color, 'marca') },
  model: { anchor: 'modelChart', dim: 'modelo', top: 10, render: (d, n) => barChart('modelChart', d.modelo.slice(0, n), color, 'modelo') },
  map: { anchor: 'map', dim: 'uf', render: d => updateMap(d.uf) },
  city: { anchor: 'cityChart', dim: 'municipio', top: 10, render: (d, n) => barChart('cityChart', d.municipio.slice(0, n), color, 'municipio') },
  details: { anchor: 'details', search: true, render: renderDetails },
  states: { anchor: 'statesChart', dim: 'uf', top: 5, tops: PIE_TOPS, render: (d, n) => pieChart('statesChart', d.uf.slice(0, n), 'uf') },
  years: { anchor: 'yearsChart', dim: 'ano', top: 10, render: (d, n) => barChart('yearsChart', d.anos.slice(0, n), color, 'ano') },
  types: { anchor: 'types', dims: ['uf', 'municipio'], search: true, render: renderTypes },
  municipalities: { anchor: 'municipalityChart', dim: 'municipio', top: 10, tops: PIE_TOPS, render: (d, n) => pieChart('municipalityChart', d.municipio.slice(0, n), 'municipio') },
  common: { anchor: 'common', dim: 'uf', search: true, render: renderCommon },
  compareBrand: { anchor: 'compareBrandChart', dim: 'marca', top: 12, render: renderCompareChart },
  compareShare: { anchor: 'compareShareChart', dim: 'marca', top: 8, tops: PIE_TOPS, render: (d, n) => pieChart('compareShareChart', comparatorSlice(d, n).list, 'marca') },
  compareTable: { anchor: 'compare-table', dim: 'marca', top: 12, search: true, render: renderCompareTable },
  kpis: { anchor: 'analysis-kpis', render: renderKpis },
  insights: { anchor: 'insights', render: renderInsights },
  timeline: { anchor: 'timelineChart', dim: 'ano', render: renderTimeline },
  ages: { anchor: 'ageChart', dim: 'ano', render: renderAges },
  share: { anchor: 'shareChart', dim: 'marca', render: renderShare },
  concentration: { anchor: 'concentration', dim: 'marca', render: renderConcentration },
  rivals: { anchor: 'rivals', dim: 'marca', top: 20, search: true, render: renderRivals },
  typeGroup: { anchor: 'typeGroupChart', dims: ['uf', 'municipio', 'tipo'], render: renderTypeGroups },
  typeMix: { anchor: 'typeMixChart', dims: ['municipio', 'tipo'], top: 12, tops: [5, 12, 20, 27], render: renderTypeMix },
};

function renderPage(page, data) {
  pageData[page] = data;
  for (const [key, def] of Object.entries(CARDS)) {
    if (def.page !== page) continue;
    if (Object.keys(cardState[key].local).length) loadCard(key);
    else renderCard(key, data);
  }
}

function renderCard(key, data) {
  const def = CARDS[key];
  const st = cardState[key];
  st.data = data;
  def.render(data, st.top);
  if (def.search) applyCardSearch(key);
}

function applyCardSearch(key) {
  const term = fold(cardState[key].search.trim());
  CARDS[key].el.querySelectorAll('tbody tr').forEach(row => {
    row.hidden = Boolean(term) && !fold(row.textContent).includes(term);
  });
}

function cardDims(def) {
  return Slicers.fields().filter(f => (def.dims ? def.dims.includes(f.key) : f.key !== def.dim));
}

function cardParams(key) {
  const def = CARDS[key];
  const params = Slicers.params();
  // A card filter replaces the global filter of the same dimension for this card only.
  for (const [dim, value] of Object.entries(cardState[key].local)) {
    params.delete(dim);
    params.append(dim, value);
  }
  return withPageFlags(params, def.page);
}

async function loadCard(key) {
  const def = CARDS[key];
  const st = cardState[key];
  if (st.controller) st.controller.abort();
  const controller = new AbortController();
  st.controller = controller;
  const seq = ++st.seq;
  def.el.classList.add('is-card-loading');
  try {
    const data = await fetchJson(`/api/${pageApi(def.page)}?${cardParams(key)}`, controller.signal);
    if (seq !== st.seq || !data.ready) return;
    renderCard(key, data);
  } catch (err) {
    if (err.name !== 'AbortError' && seq === st.seq) showBusyError('Falha ao atualizar o card. Tente novamente.');
  } finally {
    if (seq === st.seq) def.el.classList.remove('is-card-loading');
  }
}

function onCardFilterChange(key) {
  const def = CARDS[key];
  if (key === 'details') detailsPage = 0;
  updateCardChips(key);
  if (Object.keys(cardState[key].local).length) loadCard(key);
  else if (pageData[def.page]) {
    if (cardState[key].controller) cardState[key].controller.abort();
    cardState[key].seq += 1;
    def.el.classList.remove('is-card-loading');
    renderCard(key, pageData[def.page]);
  }
}

function updateCardChips(key) {
  const def = CARDS[key];
  const entries = Object.entries(cardState[key].local);
  const labels = Object.fromEntries(Slicers.fields().map(f => [f.key, f.label]));
  def.chipsEl.classList.toggle('hidden', !entries.length);
  def.chipsEl.innerHTML = entries.map(([dim, value]) => `
    <span class="card-chip">${esc(labels[dim] || dim)}: ${esc(value)}
      <button type="button" data-card-dim="${esc(dim)}" aria-label="Remover filtro do card ${esc(labels[dim] || dim)}">×</button>
    </span>`).join('');
  const btn = def.el.querySelector('.card-filter-btn');
  btn.classList.toggle('has-local', entries.length > 0);
  btn.querySelector('.card-filter-count').textContent = entries.length ? String(entries.length) : '';
}

function buildCardTools(key, def) {
  const box = document.createElement('div');
  box.className = 'card-tools';
  const parts = [];
  if (def.search) parts.push('<input type="search" class="card-search" placeholder="Buscar…" aria-label="Buscar na tabela" autocomplete="off">');
  if (def.top) {
    const options = [...new Set([...(def.tops || BAR_TOPS), def.top])].sort((a, b) => a - b);
    parts.push(`<select class="card-top" aria-label="Quantidade exibida" title="Quantidade exibida">${options.map(n => `<option value="${n}"${n === def.top ? ' selected' : ''}>Top ${n}</option>`).join('')}</select>`);
  }
  parts.push(`<button type="button" class="card-filter-btn" title="Filtrar apenas este card" aria-haspopup="dialog">${FUNNEL_ICON}<span class="card-filter-count"></span></button>`);
  box.innerHTML = parts.join('');
  box.querySelector('.card-search')?.addEventListener('input', e => {
    cardState[key].search = e.target.value;
    applyCardSearch(key);
  });
  box.querySelector('.card-top')?.addEventListener('change', e => {
    cardState[key].top = Number(e.target.value);
    if (cardState[key].data) renderCard(key, cardState[key].data);
  });
  box.querySelector('.card-filter-btn').addEventListener('click', e => openCardFilter(key, e.currentTarget));
  return box;
}

function setupCards() {
  for (const [key, def] of Object.entries(CARDS)) {
    const el = $(def.anchor)?.closest('.card');
    if (!el) {
      delete CARDS[key];
      continue;
    }
    def.el = el;
    def.page = el.closest('.page')?.id.replace('page-', '');
    el.dataset.card = key;
    cardState[key] = { top: def.top || null, local: {}, search: '', data: null, controller: null, seq: 0 };
    let head = el.querySelector(':scope > .card-head') || el.querySelector(':scope > .map-card-head');
    const h2 = el.querySelector(':scope > h2');
    if (!head && h2) {
      head = document.createElement('div');
      head.className = 'card-head card-head-injected';
      const title = document.createElement('div');
      el.insertBefore(head, h2);
      title.appendChild(h2);
      if (head.nextElementSibling?.tagName === 'P') title.appendChild(head.nextElementSibling);
      head.appendChild(title);
    }
    const tools = buildCardTools(key, def);
    const toolsHost = el.querySelector(':scope > .map-card-head .map-card-actions')
      || el.querySelector(':scope > .card-head .details-card-tools')
      || head;
    const chips = document.createElement('div');
    chips.className = 'card-local hidden';
    chips.addEventListener('click', e => {
      const btn = e.target.closest('button[data-card-dim]');
      if (!btn) return;
      delete cardState[key].local[btn.dataset.cardDim];
      onCardFilterChange(key);
    });
    def.chipsEl = chips;
    if (head) {
      head.classList.add('has-tools');
      toolsHost.appendChild(tools);
      head.after(chips);
    } else {
      el.classList.add('has-floating-tools');
      el.append(tools, chips);
    }
  }
}

let cfPanel = null;
let cfKey = null;

function ensureCardFilterPanel() {
  if (cfPanel) return cfPanel;
  cfPanel = document.createElement('div');
  cfPanel.className = 'cf-panel hidden';
  cfPanel.setAttribute('role', 'dialog');
  cfPanel.innerHTML = `
    <div class="cf-title"></div>
    <label class="cf-field">Dimensão<select class="cf-dim"></select></label>
    <label class="cf-field">Valor<input class="cf-value" list="cf-values" autocomplete="off" placeholder="Digite ou escolha…"></label>
    <datalist id="cf-values"></datalist>
    <div class="cf-actions"><button type="button" class="cf-clear">Limpar card</button><button type="button" class="cf-apply">Aplicar</button></div>
    <p class="cf-hint">Vale só para este card e substitui o filtro global da mesma dimensão.</p>`;
  document.body.appendChild(cfPanel);
  const dimSel = cfPanel.querySelector('.cf-dim');
  const input = cfPanel.querySelector('.cf-value');
  dimSel.addEventListener('change', fillCardFilterValues);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') applyCardFilter(); });
  cfPanel.querySelector('.cf-apply').addEventListener('click', applyCardFilter);
  cfPanel.querySelector('.cf-clear').addEventListener('click', () => {
    if (!cfKey) return;
    cardState[cfKey].local = {};
    const key = cfKey;
    closeCardFilter();
    onCardFilterChange(key);
  });
  document.addEventListener('mousedown', e => {
    if (!cfPanel.classList.contains('hidden') && !cfPanel.contains(e.target) && !e.target.closest('.card-filter-btn')) closeCardFilter();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCardFilter(); });
  window.addEventListener('resize', closeCardFilter);
  return cfPanel;
}

function fillCardFilterValues() {
  if (!cfKey) return;
  const dim = cfPanel.querySelector('.cf-dim').value;
  cfPanel.querySelector('.cf-value').value = cardState[cfKey].local[dim] || '';
  cfPanel.querySelector('#cf-values').innerHTML = Slicers.options(dim).slice(0, 2000)
    .map(item => `<option value="${esc(item.name)}"></option>`).join('');
}

function openCardFilter(key, anchor) {
  const panel = ensureCardFilterPanel();
  if (cfKey === key && !panel.classList.contains('hidden')) {
    closeCardFilter();
    return;
  }
  cfKey = key;
  const def = CARDS[key];
  const dims = cardDims(def);
  const dimSel = panel.querySelector('.cf-dim');
  dimSel.innerHTML = dims.map(d => `<option value="${d.key}">${esc(d.label)}</option>`).join('');
  dimSel.value = Object.keys(cardState[key].local).find(dim => dims.some(d => d.key === dim)) || dims[0].key;
  const title = def.el.querySelector('h2')?.textContent || def.el.querySelector('.eyebrow')?.textContent || '';
  panel.querySelector('.cf-title').textContent = `Filtro do card · ${title}`;
  fillCardFilterValues();
  panel.classList.remove('hidden');
  const rect = anchor.getBoundingClientRect();
  const width = panel.offsetWidth;
  panel.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - panel.offsetHeight - 8))}px`;
  panel.querySelector('.cf-value').focus();
}

function closeCardFilter() {
  if (cfPanel) cfPanel.classList.add('hidden');
  cfKey = null;
}

function applyCardFilter() {
  if (!cfKey) return;
  const key = cfKey;
  const dim = cfPanel.querySelector('.cf-dim').value;
  const value = normalizeFilterValue(cfPanel.querySelector('.cf-value').value);
  if (value) cardState[key].local[dim] = value;
  else delete cardState[key].local[dim];
  closeCardFilter();
  onCardFilterChange(key);
}

/* ---------- Card renderers ---------- */

function renderDetails(d) {
  const rows = d.detalhes || [];
  const max = Math.max(1, ...rows.map(r => Number(r.qtd || 0)));
  const total = Number(d.detalhesTotal || 0);
  const page = Number(d.detalhesPagina || 0);
  const pageSize = Number(d.detalhesPorPagina || 250);
  const first = total ? page * pageSize + 1 : 0;
  const last = Math.min(total, page * pageSize + rows.length);
  $('result-count').textContent = total ? `${qFmt(first)}–${qFmt(last)} de ${qFmt(total)} combinações` : '0 combinações';
  $('details-page-label').textContent = `Página ${qFmt(page + 1)} de ${qFmt(Math.max(1, Math.ceil(total / pageSize)))}`;
  $('details-prev').disabled = page === 0;
  $('details-next').disabled = last >= total;
  $('details').innerHTML = rows.map(r => `<tr data-filter-key="modelo" data-filter-value="${esc(r.modelo)}" title="Filtrar ${esc(r.modelo)}"><td>${r.ano ?? '—'}</td><td>${esc(r.marca)}</td><td>${esc(r.modelo)}</td><td class="num">${signalCell(Number(r.qtd || 0), max)}</td></tr>`).join('');
}

function renderTypes(d) {
  const rows = d.tipos || [];
  const max = Math.max(1, ...rows.map(r => Number(r.value || 0)));
  $('types').innerHTML = rows.map(r => `<tr data-filter-key="tipo" data-filter-value="${esc(r.name)}" title="Filtrar ${esc(r.name)}"><td>${esc(r.name)}</td><td class="num">${signalCell(Number(r.value || 0), max)}</td></tr>`).join('');
  $('types-total').textContent = qFmt(d.totalTipos);
}

function renderCommon(d) {
  const rows = d.modeloPorUf || [];
  const max = Math.max(1, ...rows.map(r => Number(r.qtd || 0)));
  $('common').innerHTML = rows.map(r => `<tr data-filter-key="uf" data-filter-value="${esc(r.uf)}" title="Filtrar ${esc(r.uf)}"><td>${esc(r.uf)}</td><td>${esc(r.marca)}</td><td>${esc(r.modelo)}</td><td class="num">${signalCell(Number(r.qtd || 0), max)}</td></tr>`).join('');
}

// Shares are relative to the brands shown, so the Top N choice defines the comparison base.
function comparatorSlice(d, n) {
  const list = (d.comparador?.marcas || []).slice(0, n);
  const total = list.reduce((sum, r) => sum + Number(r.value || 0), 0);
  return {
    segmento: d.comparador?.segmento || 'TODOS',
    total,
    list: list.map(r => ({ ...r, share: total ? (Number(r.value || 0) / total) * 100 : 0 })),
  };
}

function renderCompareChart(d, n) {
  const slice = comparatorSlice(d, n);
  $('compare-segment-caption').textContent = `Segmento selecionado: ${slice.segmento}`;
  barChart('compareBrandChart', slice.list, color, 'marca');
}

function renderCompareTable(d, n) {
  const slice = comparatorSlice(d, n);
  $('compare-total').textContent = `Total comparado: ${qFmt(slice.total)} veículos`;
  const maxBrand = Math.max(1, ...slice.list.map(r => Number(r.value || 0)));
  const maxShare = Math.max(1, ...slice.list.map(r => Number(r.share || 0)));
  $('compare-table').innerHTML = slice.list.map(r => `
    <tr data-filter-key="marca" data-filter-value="${esc(r.name)}" title="Filtrar ${esc(r.name)}">
      <td>${esc(r.name)}</td>
      <td>${esc(r.model || '—')}</td>
      <td class="num">${signalCell(Number(r.value || 0), maxBrand)}</td>
      <td class="num">${signalCell(Number(r.share || 0).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }), maxShare, '%')}</td>
    </tr>
  `).join('');
}

const SERIES_COLORS = ['#066FEF', '#00095B', '#F59E0B', '#10B981', '#EF4444', '#8B5CF6', '#5A99F1', '#94A3B8'];
const decimal = (n, digits = 1) => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pctFmt = n => (n == null ? '—' : `${decimal(n)}%`);
const signedPct = n => (n == null ? '—' : `${n > 0 ? '+' : ''}${decimal(n)}%`);
const ppFmt = n => `${n > 0 ? '+' : ''}${decimal(n)} p.p.`;
const trendClass = n => (n >= 0.5 ? 'trend-up' : n <= -0.5 ? 'trend-down' : 'trend-flat');
const legendOptions = { labels: { color: textColor, boxWidth: 10, boxHeight: 10, font: { size: 11 } } };

function renderChart(id, hasData, config) {
  const ctx = $(id);
  if (!ctx) return;
  const wrap = ctx.parentElement;
  if (chartRefs[id]) {
    chartRefs[id].destroy();
    delete chartRefs[id];
  }
  wrap.classList.toggle('is-empty', !hasData);
  if (!hasData) {
    wrap.dataset.empty = 'Sem dados para os filtros selecionados';
    return;
  }
  wrap.removeAttribute('data-empty');
  chartRefs[id] = new Chart(ctx, config);
}

function axis(extra = {}) {
  return { grid: { color: chartGrid }, ticks: { color: muted, font: { size: 10 } }, border: { display: false }, ...extra };
}

function renderKpis(a) {
  const k = a.kpis;
  const ref = a.referencia;
  document.querySelectorAll('.recent-from').forEach(el => { el.textContent = ref.recenteDesde; });
  const kpis = [
    ['Veículos com ano informado', compact(k.totalDatado), `${pctFmt(k.coberturaAno)} da frota filtrada`],
    ['Idade média', k.idadeMedia == null ? '—' : `${decimal(k.idadeMedia)} anos`, `referência ${String(ref.mes).padStart(2, '0')}/${ref.ano}`],
    [`Fabricados desde ${ref.recenteDesde}`, pctFmt(k.ateCincoAnos), 'renovação recente da frota'],
    [`Safra ${k.ultimoAno} vs ${k.ultimoAno - 1}`, signedPct(k.variacaoUltimoAno), 'variação anual'],
    ['Crescimento médio (CAGR)', signedPct(k.cagr5), `${k.ultimoAno - 5} a ${k.ultimoAno}, ao ano`],
    [`Ritmo ${ref.ano}`, signedPct(k.ritmoAnoAtual), `anualizado até ${String(ref.mes).padStart(2, '0')}/${ref.ano} vs ${k.ultimoAno}`],
  ];
  $('analysis-kpis').innerHTML = kpis.map(([label, value, hint]) => `<div class="kpi-pill"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(hint)}</small></div>`).join('');
}

function renderInsights(a) {
  $('insights').innerHTML = (a.insights || []).map(text => `<li>${esc(text)}</li>`).join('') || '<li>Sem dados suficientes para os filtros atuais.</li>';
}

function renderTimeline(a) {
  const timeline = a.timeline || [];
  renderChart('timelineChart', timeline.some(r => r.qtd > 0), {
    type: 'bar',
    data: {
      labels: timeline.map(r => String(r.ano)),
      datasets: [
        { type: 'bar', label: 'Veículos', data: timeline.map(r => r.qtd), backgroundColor: timeline.map(r => (r.parcial ? light : color)), borderRadius: 2, yAxisID: 'y', order: 2 },
        { type: 'line', label: 'Variação anual (%)', data: timeline.map(r => r.yoy), borderColor: '#F59E0B', backgroundColor: '#F59E0B', borderWidth: 2, pointRadius: 0, tension: 0.25, yAxisID: 'y1', order: 1 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: legendOptions,
        tooltip: { backgroundColor: tooltipBg, callbacks: { label: c => (c.dataset.yAxisID === 'y1'
          ? ` Variação: ${signedPct(c.raw)}`
          : ` ${qFmt(c.raw)} veículos${timeline[c.dataIndex]?.parcial ? ' (ano parcial)' : ''}`) } },
      },
      scales: {
        x: axis({ grid: { display: false }, ticks: { color: muted, font: { size: 10 }, maxTicksLimit: 14 } }),
        y: axis({ ticks: { color: muted, font: { size: 10 }, callback: v => compact(Number(v)) } }),
        y1: axis({ position: 'right', grid: { display: false }, ticks: { color: '#B45309', font: { size: 10 }, callback: v => `${v}%` } }),
      },
      onClick: (_, els) => { if (els?.length) applyChartFilter('ano', String(timeline[els[0].index].ano)); },
    },
  });
}

function renderAges(a) {
  const ages = a.idades || [];
  renderChart('ageChart', ages.some(r => r.value > 0), {
    type: 'bar',
    data: { labels: ages.map(r => r.name), datasets: [{ data: ages.map(r => r.share), backgroundColor: ages.map((_, i) => barIntensityColor(i, ages.length)), borderRadius: 2 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { backgroundColor: tooltipBg, callbacks: { label: c => ` ${pctFmt(c.raw)} · ${qFmt(ages[c.dataIndex].value)} veículos` } } },
      scales: { x: axis({ grid: { display: false }, ticks: { color: textColor, font: { size: 10 } } }), y: axis({ ticks: { color: muted, font: { size: 10 }, callback: v => `${v}%` } }) },
    },
  });
}

function renderShare(a) {
  const participation = a.participacao || { anos: [], series: [] };
  renderChart('shareChart', participation.series.length > 0, {
    type: 'line',
    data: {
      labels: participation.anos.map(String),
      datasets: participation.series.map((s, i) => ({ label: s.name, data: s.values, borderColor: SERIES_COLORS[i % SERIES_COLORS.length], backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length], borderWidth: 2, pointRadius: 0, tension: 0.3 })),
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: legendOptions, tooltip: { backgroundColor: tooltipBg, callbacks: { label: c => ` ${c.dataset.label}: ${pctFmt(c.raw)}` } } },
      scales: { x: axis({ grid: { display: false } }), y: axis({ ticks: { color: muted, font: { size: 10 }, callback: v => `${v}%` } }) },
      onClick: (_, els) => { if (els?.length) applyChartFilter('ano', String(participation.anos[els[0].index])); },
    },
  });
}

function renderConcentration(a) {
  const rivalry = a.concorrencia;
  const movers = (list, label) => (list.length ? `<div><strong>${label}:</strong> ${list.map(r => `${esc(r.name)} <span class="${trendClass(r.delta)}">${ppFmt(r.delta)}</span>`).join(', ')}</div>` : '');
  $('concentration').innerHTML = `
    <div class="conc-row"><span>HHI frota</span><strong>${qFmt(rivalry.hhi)}</strong></div>
    <div class="conc-row"><span>HHI recentes</span><strong>${qFmt(rivalry.hhiRecente)}</strong></div>
    <div class="conc-row"><span>4 maiores (frota)</span><strong>${pctFmt(rivalry.cr4)}</strong></div>
    <div class="conc-row"><span>4 maiores (recentes)</span><strong>${pctFmt(rivalry.cr4Recente)}</strong></div>
    <span class="conc-badge">Concentração ${esc(rivalry.nivel)}</span>
    <div class="conc-movers">${movers(rivalry.ganhadores, 'Ganham')}${movers(rivalry.perdedores, 'Perdem')}</div>`;
}

function renderRivals(a, n) {
  const rivalry = a.concorrencia;
  const brands = rivalry.marcas.slice(0, n);
  document.querySelectorAll('.recent-from').forEach(el => { el.textContent = a.referencia.recenteDesde; });
  const maxTotal = Math.max(1, ...brands.map(r => r.total));
  $('rivals-count').textContent = `${brands.length} de ${qFmt(rivalry.totalMarcas)} marcas`;
  $('rivals').innerHTML = brands.map((r, i) => `
    <tr data-filter-key="marca" data-filter-value="${esc(r.name)}" title="Filtrar ${esc(r.name)}">
      <td>${i + 1}</td>
      <td>${esc(r.name)}</td>
      <td class="num">${signalCell(r.total, maxTotal)}</td>
      <td class="num">${pctFmt(r.share)}</td>
      <td class="num">${pctFmt(r.shareRecente)}</td>
      <td class="num ${trendClass(r.delta)}">${ppFmt(r.delta)}</td>
      <td class="num">${r.idade == null ? '—' : `${decimal(r.idade)} anos`}</td>
      <td class="${trendClass(r.delta)}">${esc(r.momento)}</td>
    </tr>`).join('');
}

function renderTypeGroups(a) {
  pieChart('typeGroupChart', a.tipos.grupos || [], '');
}

function renderTypeMix(a, n) {
  const full = a.tipos.mixUf || { ufs: [], series: [] };
  const mix = { ufs: full.ufs.slice(0, n), series: full.series.map(s => ({ ...s, values: s.values.slice(0, n) })) };
  renderChart('typeMixChart', mix.ufs.length > 0, {
    type: 'bar',
    data: { labels: mix.ufs, datasets: mix.series.map((s, i) => ({ label: s.name, data: s.values, backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length] })) },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: legendOptions, tooltip: { backgroundColor: tooltipBg, callbacks: { label: c => ` ${c.dataset.label}: ${pctFmt(c.raw)}` } } },
      scales: {
        x: axis({ stacked: true, max: 100, ticks: { color: muted, font: { size: 10 }, callback: v => `${v}%` } }),
        y: axis({ stacked: true, grid: { display: false }, ticks: { color: textColor, font: { size: 10 } } }),
      },
      onClick: (_, els) => { if (els?.length) applyChartFilter('uf', mix.ufs[els[0].index]); },
    },
  });
}

function updateFilterChips() {
  const host = $('active-filters');
  if (!host) return;
  const chips = Slicers.chips();
  if (!chips.length) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  host.classList.remove('hidden');
  host.innerHTML = chips.map(chip => `
    <span class="filter-chip">
      ${esc(FILTER_LABELS[chip.id] || chip.id)}: ${esc(chip.value)}
      <button type="button" data-clear-filter="${chip.id}" data-clear-value="${encodeURIComponent(chip.value)}" aria-label="Remover filtro ${esc(chip.id)}">x</button>
    </span>
  `).join('');
}

function updateMap(items) {
  if (!map) {
    map = L.map('map', { scrollWheelZoom: false, zoomControl: true }).setView([-14.5, -53.2], 3.4);
    const road = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 10, attribution: '&copy; OpenStreetMap' });
    const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 17,
      attribution: 'Tiles &copy; Esri'
    });
    baseLayer = satellite.addTo(map);
    const mapStyle = $('map-style');
    if (mapStyle) {
      // Override browser form-state restore so the map always opens in satellite.
      mapStyle.value = 'satellite';
      mapStyle.addEventListener('change', () => {
        if (baseLayer) map.removeLayer(baseLayer);
        baseLayer = (mapStyle.value === 'satellite' ? satellite : road).addTo(map);
      });
    }
    mapLayer = L.layerGroup().addTo(map);
    setTimeout(()=>map.invalidateSize(), 150);
  }
  mapLayer.clearLayers();
  const max = Math.max(1, ...items.map(x=>Number(x.value)));
  updateMapLegend(max);
  items.forEach(item => {
    if (!item.coords) return;
    const radius = 5 + Math.sqrt(Number(item.value)/max)*17;
    const markerColor = mapSignalColor(item.value, max);
    const marker = L.circleMarker(item.coords, { radius, className:'bubble', color:'#00142E', weight:1, fillColor:markerColor, fillOpacity:.74 }).bindTooltip(`${esc(item.name)} · ${qFmt(item.value)} veículos`);
    marker.on('click', ()=>{ applyChartFilter('uf', item.name); });
    marker.addTo(mapLayer);
  });
}

async function checkStatus() {
  try {
    const status = await fetch('/api/status').then(r=>r.json());
    $('loading-text').textContent = status.phase || 'Carregando…';
    if (status.ready) {
      $('loading').classList.add('hidden'); $('dashboard').classList.remove('hidden');
      clearInterval(timer); await refresh();
    } else if (status.error) {
      clearInterval(timer); $('loading').classList.add('hidden'); $('error').classList.remove('hidden');
      $('error').innerHTML = `<strong>Não foi possível preparar os dados.</strong><p>${esc(status.error)}</p><p>Confira a conexão com a internet e as instruções do README.</p>`;
    }
  } catch (e) { $('loading-text').textContent = 'Aguardando o servidor local…'; }
}

function changeFilter() {
  clearTimeout(window.refreshTimer);
  detailsPage = 0;
  window.refreshTimer = setTimeout(refresh, 180);
}

Slicers.onChange(changeFilter);
if ($('clear')) $('clear').addEventListener('click', () => Slicers.clearAll());
if ($('details-prev')) $('details-prev').addEventListener('click', () => {
  detailsPage = Math.max(0, detailsPage - 1);
  loadCard('details');
});
if ($('details-next')) $('details-next').addEventListener('click', () => {
  detailsPage += 1;
  loadCard('details');
});
if ($('active-filters')) {
  $('active-filters').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-clear-filter]');
    if (!button) return;
    Slicers.remove(button.getAttribute('data-clear-filter'), decodeURIComponent(button.getAttribute('data-clear-value') || ''));
  });
}
document.addEventListener('click', (event) => {
  const row = event.target.closest('tr[data-filter-key]');
  if (row) applyChartFilter(row.dataset.filterKey, row.dataset.filterValue);
});
setupCards();
document.querySelectorAll('.tab').forEach(button=>button.addEventListener('click',()=>{
  document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x===button));
  document.querySelectorAll('.page').forEach(x=>x.classList.toggle('active',x.id===`page-${button.dataset.page}`));
  refresh();
  if (map) setTimeout(()=>map.invalidateSize(),120);
  Object.values(chartRefs).forEach(x=>setTimeout(()=>x.resize(),100));
}));

timer = setInterval(checkStatus, 1600);
checkStatus();

window.addEventListener('resize', () => {
  for (const chart of Object.values(chartRefs)) chart.resize();
});
