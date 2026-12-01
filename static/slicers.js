const Slicers = (() => {
  const FIELDS = [
    { key: 'marca', label: 'Marca', placeholder: 'Todas' },
    { key: 'modelo', label: 'Modelo', placeholder: 'Todos' },
    { key: 'tipo', label: 'Tipo do veículo', placeholder: 'Todos' },
    { key: 'uf', label: 'UF', placeholder: 'Todas' },
    { key: 'municipio', label: 'Município', placeholder: 'Todos' },
    { key: 'ano', label: 'Ano de fabricação', placeholder: 'Todos' },
  ];
  const MAX_RENDER = 400;
  const selected = Object.fromEntries(FIELDS.map(f => [f.key, new Set()]));
  const available = Object.fromEntries(FIELDS.map(f => [f.key, []]));
  const sortMode = Object.fromEntries(FIELDS.map(f => [f.key, 'count-desc']));
  const ui = {};
  const listeners = [];
  let openField = null;

  const fold = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const fmt = n => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const placeholderOf = key => FIELDS.find(f => f.key === key).placeholder;
  const compareNames = (left, right) => {
    const a = String(left.name ?? '').trim();
    const b = String(right.name ?? '').trim();
    const numeric = /^-?\d+(?:[.,]\d+)?$/;
    if (numeric.test(a) && numeric.test(b)) return Number(a.replace(',', '.')) - Number(b.replace(',', '.'));
    return a.localeCompare(b, 'pt-BR', { sensitivity: 'base', numeric: true });
  };

  function sortItems(key, items) {
    const mode = sortMode[key];
    return items.sort((a, b) => {
      if (mode.startsWith('count-')) {
        if (a.count === null) return b.count === null ? compareNames(a, b) : 1;
        if (b.count === null) return -1;
        const difference = Number(a.count) - Number(b.count);
        return (mode === 'count-asc' ? difference : -difference) || compareNames(a, b);
      }
      const difference = compareNames(a, b);
      return mode === 'name-asc' ? difference : -difference;
    });
  }

  // Selected values stay visible even when the current filters leave them without records.
  function itemsFor(key) {
    const term = fold(ui[key].search.value.trim());
    const known = new Set(available[key].map(item => item.name));
    const missing = [...selected[key]].filter(name => !known.has(name)).map(name => ({ name, count: null }));
    return sortItems(key, [...available[key], ...missing].filter(item => !term || fold(item.name).includes(term)));
  }

  function renderList(key) {
    const u = ui[key];
    const sel = selected[key];
    const items = itemsFor(key);
    u.list.innerHTML = items.slice(0, MAX_RENDER).map(item => {
      const checked = sel.has(item.name) ? ' checked' : '';
      const cls = item.count === null ? 'slicer-item unavailable' : 'slicer-item';
      const count = item.count === null ? 'sem registros' : fmt(item.count);
      return `<li class="${cls}"><label><input type="checkbox" data-value="${escHtml(item.name)}"${checked}><span class="slicer-name">${escHtml(item.name)}</span><span class="slicer-item-count">${count}</span></label></li>`;
    }).join('') || '<li class="slicer-empty">Nenhum item encontrado</li>';
    u.meta.textContent = items.length > MAX_RENDER
      ? `Mostrando ${MAX_RENDER} de ${fmt(items.length)} · refine a pesquisa`
      : `${fmt(items.length)} itens`;
    u.all.checked = items.length > 0 && items.every(item => sel.has(item.name));
  }

  function updateSummary(key) {
    const u = ui[key];
    if (!u) return;
    const values = [...selected[key]];
    u.summary.textContent = values.length === 0
      ? placeholderOf(key)
      : values.length === 1 ? values[0] : `${values.length} selecionados`;
    u.root.classList.toggle('has-value', values.length > 0);
  }

  function notify() {
    FIELDS.forEach(f => updateSummary(f.key));
    if (openField) renderList(openField);
    listeners.forEach(fn => fn());
  }

  function open(key) {
    close();
    openField = key;
    const u = ui[key];
    u.panel.classList.remove('hidden');
    u.btn.setAttribute('aria-expanded', 'true');
    u.root.classList.add('open');
    renderList(key);
    u.search.focus();
  }

  function close() {
    if (!openField) return;
    const u = ui[openField];
    u.panel.classList.add('hidden');
    u.btn.setAttribute('aria-expanded', 'false');
    u.root.classList.remove('open');
    u.search.value = '';
    openField = null;
  }

  function bind(key) {
    const u = ui[key];
    const sel = selected[key];
    u.btn.addEventListener('click', () => (openField === key ? close() : open(key)));
    u.search.addEventListener('input', () => renderList(key));
    u.sort.addEventListener('change', () => {
      sortMode[key] = u.sort.value;
      renderList(key);
    });
    u.all.addEventListener('change', () => {
      for (const item of itemsFor(key)) {
        if (u.all.checked) sel.add(item.name);
        else sel.delete(item.name);
      }
      notify();
    });
    u.list.addEventListener('change', e => {
      const input = e.target.closest('input[type="checkbox"]');
      if (!input) return;
      if (input.checked) sel.add(input.dataset.value);
      else sel.delete(input.dataset.value);
      notify();
    });
  }

  function build(host, field) {
    const root = document.createElement('div');
    root.className = 'slicer';
    root.dataset.field = field.key;
    root.innerHTML = `
      <span class="slicer-label">${field.label}</span>
      <button type="button" class="slicer-btn" aria-haspopup="listbox" aria-expanded="false">
        <span class="slicer-summary">${field.placeholder}</span><span class="slicer-caret">▾</span>
      </button>
      <div class="slicer-panel hidden">
        <input type="search" class="slicer-search" placeholder="Pesquisar…" autocomplete="off">
        <div class="slicer-tools">
          <label><input type="checkbox" class="slicer-all"> Selecionar visíveis</label>
          <span class="slicer-meta"></span>
        </div>
        <label class="slicer-sort-label">Ordenar por<select class="slicer-sort" aria-label="Ordenar valores do filtro"><option value="count-desc">Quantidade: decrescente</option><option value="count-asc">Quantidade: crescente</option><option value="name-asc">Valor: crescente (numérico)</option><option value="name-desc">Valor: decrescente (numérico)</option></select></label>
        <ul class="slicer-list" role="listbox" aria-multiselectable="true"></ul>
      </div>`;
    host.insertBefore(root, host.querySelector('#clear'));
    ui[field.key] = {
      root,
      btn: root.querySelector('.slicer-btn'),
      summary: root.querySelector('.slicer-summary'),
      panel: root.querySelector('.slicer-panel'),
      search: root.querySelector('.slicer-search'),
      sort: root.querySelector('.slicer-sort'),
      all: root.querySelector('.slicer-all'),
      meta: root.querySelector('.slicer-meta'),
      list: root.querySelector('.slicer-list'),
    };
    bind(field.key);
  }

  function init(host) {
    if (!host) return;
    for (const field of FIELDS) build(host, field);
    document.addEventListener('mousedown', e => {
      if (openField && !ui[openField].root.contains(e.target)) close();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
    });
  }

  return {
    init,
    setOptions(map) {
      for (const f of FIELDS) available[f.key] = Array.isArray(map?.[f.key]) ? map[f.key] : [];
      FIELDS.forEach(f => updateSummary(f.key));
      if (openField) renderList(openField);
    },
    has: key => Object.prototype.hasOwnProperty.call(selected, key),
    fields: () => FIELDS.map(f => ({ key: f.key, label: f.label })),
    options: key => available[key] || [],
    toggle(key, value) {
      const sel = selected[key];
      if (!sel) return;
      if (sel.has(value)) sel.delete(value);
      else sel.add(value);
      notify();
    },
    remove(key, value) {
      selected[key]?.delete(value);
      notify();
    },
    clearAll() {
      FIELDS.forEach(f => selected[f.key].clear());
      notify();
    },
    hasAny: () => FIELDS.some(f => selected[f.key].size > 0),
    params() {
      const p = new URLSearchParams();
      for (const f of FIELDS) for (const value of selected[f.key]) p.append(f.key, value);
      return p;
    },
    chips: () => FIELDS.flatMap(f => [...selected[f.key]].map(value => ({ id: f.key, value }))),
    onChange(fn) {
      listeners.push(fn);
    },
  };
})();

Slicers.init(document.getElementById('filters'));
