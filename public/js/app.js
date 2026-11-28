// 后台：商家端 + 仓库管理端（同一套页面，按角色显示不同菜单与操作）
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (cents) => (cents < 0 ? '−' : '') + '€' + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '–');
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '–');
  const S = { user: null, meta: null };
  const admin = () => S.user.role === 'admin';

  const ST = {
    order: { pending: ['待审核', 'warn'], picking: ['拣货中', 'info'], shipped: ['已发货', 'info'], delivered: ['已签收', 'ok'], cancelled: ['已取消', 'mute'] },
    inbound: { pending: ['待发货', 'mute'], shipped: ['运输中', 'info'], arrived: ['已到仓', 'warn'], done: ['已上架', 'ok'], cancelled: ['已取消', 'mute'] },
    ret: { pending: ['待处理', 'warn'], restocked: ['已上架', 'ok'], disposed: ['已销毁', 'mute'] },
    recharge: { pending: ['待确认', 'warn'], confirmed: ['已到账', 'ok'], rejected: ['已驳回', 'bad'] },
  };
  const TX = { recharge: '充值', outbound_fee: '出库费用', inbound_fee: '入库上架费', storage_fee: '仓储费', return_fee: '退货处理费', refund: '退款', adjust: '调账' };
  const LOG = { inbound: '入库', outbound: '出库', return: '退货上架', adjust: '盘点调整' };
  const PLATFORMS = ['Amazon', 'AliExpress', 'Temu', 'Shein', 'TikTok Shop', 'eBay', 'Miravia', '独立站', '其他'];
  const dot = (map, s) => { const [t, c] = map[s] || [s, 'mute']; return `<span class="dot ${c}">${t}</span>`; };

  // ---------- 请求 ----------
  async function api(method, path, body) {
    const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.replace('/login'); throw new Error('请先登录'); }
    if (!res.ok) throw new Error(data.error || '网络异常，请稍后再试');
    return data;
  }
  const GET = (p) => api('GET', p), POST = (p, b) => api('POST', p, b || {}), PUT = (p, b) => api('PUT', p, b || {});

  // ---------- 提示 / 弹窗 ----------
  function toast(text, type = 'success') {
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.textContent = text;
    $('#toasts').appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, 2800);
  }
  function overlay(html) {
    const ov = document.createElement('div');
    ov.className = 'modal-overlay';
    ov.innerHTML = html;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    return { ov, close };
  }
  // 表单弹窗：onSubmit 返回 Promise，抛错时显示在底部
  function modal({ title, body, submitText = '保存', onSubmit, wide, onReady }) {
    const { ov, close } = overlay(`<form class="modal ${wide ? 'wide' : ''}" novalidate>
      <div class="modal-header"><span>${esc(title)}</span><button type="button" class="modal-x" data-x aria-label="关闭">${icon('x', 14, 2.2)}</button></div>
      <div class="modal-body">${body}</div>
      <div class="modal-footer"><span class="form-err" role="alert"></span><button type="button" class="btn" data-x>${onSubmit ? '取消' : '关闭'}</button>${onSubmit ? `<button class="btn btn-primary" type="submit">${esc(submitText)}</button>` : ''}</div></form>`);
    const form = $('form', ov);
    ov.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const btn = $('button[type=submit]', form), err = $('.form-err', form);
      if (!form.checkValidity()) { form.reportValidity(); return; }
      btn.disabled = true; err.textContent = '';
      try { await onSubmit(Object.fromEntries(new FormData(form)), form); close(); }
      catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    };
    if (onReady) onReady(form, close);
    const first = $('input:not([type=hidden]), select, textarea', form);
    if (first) first.focus();
    return { form, close };
  }
  function confirmBox(title, text, { danger, okText = '确定' } = {}) {
    return new Promise((resolve) => {
      const { ov, close } = overlay(`<div class="modal confirm"><div class="confirm-ico ${danger ? 'danger' : ''}">${icon('alert', 24)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>
        <div class="confirm-btns"><button class="btn" data-no>取消</button><button class="btn ${danger ? 'btn-red' : 'btn-primary'}" data-yes>${esc(okText)}</button></div></div>`);
      $('[data-no]', ov).onclick = () => { close(); resolve(false); };
      $('[data-yes]', ov).onclick = () => { close(); resolve(true); };
      $('[data-yes]', ov).focus();
    });
  }
  const act = async (fn, okText) => { try { await fn(); if (okText) toast(okText); return true; } catch (e) { toast(e.message, 'error'); return false; } };

  // ---------- 表单片段 ----------
  const fld = (label, inner, cls = '') => `<label class="field ${cls}"><span>${label}</span>${inner}</label>`;
  const inp = (name, value = '', attrs = '') => `<input class="input" name="${name}" value="${esc(value)}" ${attrs}>`;
  const sel = (name, options, value, attrs = '') => `<select class="input" name="${name}" ${attrs}>${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const whOptions = () => S.meta.warehouses.filter((w) => w.active).map((w) => [w.id, w.name]);
  const countryOptions = () => Object.entries(S.meta.countries).map(([k, v]) => [k, `${v} ${k}`]);

  // 商品行编辑器：options = [{ id, label }]
  function linesEditor(host, options, onChange) {
    host.innerHTML = '<div class="lines"></div><button type="button" class="btn btn-sm" data-add>' + icon('plus', 13, 2.2) + '添加商品</button>';
    const box = $('.lines', host);
    const add = () => {
      const row = document.createElement('div');
      row.className = 'line-row';
      row.innerHTML = `<select class="input" data-sku aria-label="商品"><option value="">选择商品</option>${options.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}</select>
        <input class="input" data-qty type="number" min="1" placeholder="数量" aria-label="数量"><button type="button" class="icon-btn" data-del aria-label="删除这一行">${icon('x', 15, 2)}</button>`;
      box.appendChild(row);
    };
    add();
    host.addEventListener('click', (e) => {
      if (e.target.closest('[data-add]')) add();
      const del = e.target.closest('[data-del]');
      if (del) { if (box.children.length > 1) del.parentElement.remove(); onChange && onChange(); }
    });
    host.addEventListener('input', () => onChange && onChange());
    return {
      setOptions(next) { options = next; box.innerHTML = ''; add(); },
      items: () => [...box.children].map((r) => ({ sku_id: Number($('[data-sku]', r).value), qty: Number($('[data-qty]', r).value) })).filter((x) => x.sku_id && x.qty > 0),
    };
  }

  // ---------- 列表页骨架 ----------
  function pageHead(title, desc, actions = '') {
    return `<div class="page-head"><div><h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div><div class="head-actions">${actions}</div></div>`;
  }
  const emptyBox = (text) => `<div class="empty">${icon('inbox', 34, 1.4)}${esc(text)}</div>`;

  // cfg: { url, tabs:[[value,label]], search, filters(html), columns:[{label, cls, render}], empty, actions:{name(row, reload, el)} , extraParams() }
  function listTable(host, cfg) {
    const st = { page: 1, q: '', status: cfg.tabs ? cfg.tabs[0][0] : '', rows: [], counts: null };
    host.innerHTML = `<div class="toolbar">
        ${cfg.tabs ? `<div class="seg" data-tabs></div>` : ''}${cfg.filters || ''}
        ${cfg.search ? `<div class="search">${icon('search', 15)}<input class="input" data-q placeholder="${esc(cfg.search)}" aria-label="搜索"></div>` : ''}
      </div><div class="card"><div class="tbl-wrap" data-body><div class="loading"><div class="spinner"></div></div></div><div class="pager" data-pager></div></div>`;
    const size = 20;
    const paintTabs = () => {
      if (!cfg.tabs) return;
      $('[data-tabs]', host).innerHTML = cfg.tabs.map(([v, t]) => `<button type="button" data-tab="${v}" class="${v === st.status ? 'active' : ''}">${t}${st.counts && v && st.counts[v] ? `<em>${st.counts[v]}</em>` : ''}</button>`).join('');
    };
    async function load() {
      const p = new URLSearchParams({ page: st.page, size });
      if (st.q) p.set('q', st.q);
      if (st.status) p.set('status', st.status);
      host.querySelectorAll('[data-filter]').forEach((f) => { if (f.value) p.set(f.dataset.filter, f.value); });
      let data;
      try { data = await GET(cfg.url + '?' + p); } catch (e) { $('[data-body]', host).innerHTML = emptyBox(e.message); return; }
      st.rows = data.rows; st.counts = data.counts || null; st.data = data;
      paintTabs();
      if (cfg.onData) cfg.onData(data);
      const cols = cfg.columns.filter((c) => !c.hide);
      $('[data-body]', host).innerHTML = data.rows.length
        ? `<table><thead><tr>${cols.map((c) => `<th class="${c.cls || ''}">${c.label}</th>`).join('')}</tr></thead><tbody>${data.rows.map((r, i) => `<tr data-i="${i}">${cols.map((c) => `<td class="${c.cls || ''}">${c.render(r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
        : emptyBox(st.q || st.status ? '没有符合条件的记录' : cfg.empty || '暂无数据');
      const pages = Math.max(1, Math.ceil(data.total / size));
      $('[data-pager]', host).innerHTML = `<span>共 ${data.total} 条${pages > 1 ? `，第 ${st.page} / ${pages} 页` : ''}</span><div>${pages > 1 ? `<button class="btn btn-sm" data-pg="-1" ${st.page <= 1 ? 'disabled' : ''}>上一页</button><button class="btn btn-sm" data-pg="1" ${st.page >= pages ? 'disabled' : ''}>下一页</button>` : ''}</div>`;
    }
    paintTabs();
    let timer;
    host.addEventListener('input', (e) => {
      if (e.target.matches('[data-q]')) { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 280); }
    });
    host.addEventListener('change', (e) => { if (e.target.matches('[data-filter]')) { st.page = 1; load(); } });
    host.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) { st.status = tab.dataset.tab; st.page = 1; paintTabs(); return load(); }
      const pg = e.target.closest('[data-pg]');
      if (pg) { st.page += Number(pg.dataset.pg); return load(); }
      const a = e.target.closest('[data-act]');
      if (a && cfg.actions && cfg.actions[a.dataset.act]) {
        const row = st.rows[a.closest('tr').dataset.i];
        cfg.actions[a.dataset.act](row, load);
      }
    });
    load();
    return { reload: load, state: st };
  }
  const btn = (name, text, cls = 'btn-ghost') => `<button class="btn btn-sm ${cls}" data-act="${name}">${text}</button>`;
  const customerCol = { label: '客户', render: (r) => `${esc(r.company)}<small>${esc(r.customer_code || '')}</small>` };

  // CSV
  function downloadCsv(name, header, rows) {
    const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const text = '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    text = text.replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
      else cur += c;
    }
    row.push(cur); if (row.some((x) => x.trim())) rows.push(row);
    return rows;
  }
  async function fetchAll(url) {
    const out = [];
    for (let page = 1; page <= 40; page++) {
      const d = await GET(`${url}${url.includes('?') ? '&' : '?'}page=${page}&size=500`);
      out.push(...d.rows);
      if (out.length >= d.total || !d.rows.length) break;
    }
    return out;
  }

  // ================= 页面 =================
  const views = {};

  // ---------- 概览 ----------
  views.dashboard = async (el) => {
    const d = await GET('/api/dashboard');
    const kpi = (label, num, sub, href) => `<a class="card kpi" href="${href}"><div class="kpi-label">${label}</div><div class="kpi-num">${num}</div><div class="kpi-sub">${sub}</div></a>`;
    const max = Math.max(1, ...d.trend.map((t) => t.count));
    const cmax = Math.max(1, ...d.by_country.map((t) => t.count));
    const hello = admin() ? '仓库今日待办' : `你好，${esc(S.user.contact || S.user.company)}`;
    el.innerHTML = pageHead(hello, admin() ? '需要处理的订单、入库和充值都在这里。' : `客户代码 ${esc(S.user.customer_code)}，发往仓库的外箱请贴上入库单号。`,
      admin() ? '' : `<a class="btn" href="#/inbounds">入库预报</a><a class="btn btn-primary" href="#/orders?new=1">${icon('plus', 14, 2.2)}创建订单</a>`) +
      `<div class="kpis">${admin()
        ? kpi('待审核订单', d.orders.pending, '审核后进入拣货', '#/orders') + kpi('待发货订单', d.orders.picking, '拣货打包中', '#/orders') + kpi('待收货入库单', d.inbound_open, '在途与已到仓', '#/inbounds') + kpi('待确认充值', d.recharges_open, `另有 ${d.returns_open} 个退货、${d.leads_open} 条咨询待处理`, '#/recharges')
        : kpi('账户余额', eur(d.balance), '预存款，按单扣费', '#/finance') + kpi('处理中订单', d.orders.pending + d.orders.picking, `${d.orders.pending} 待审核 · ${d.orders.picking} 拣货中`, '#/orders') + kpi('在库库存', d.stock_pcs.toLocaleString('en-US'), `${d.sku_count} 个 SKU`, '#/inventory') + kpi('在途入库单', d.inbound_open, '到仓上架后可发货', '#/inbounds')}</div>
      <div class="cols-2">
        <div class="card"><div class="card-head"><span class="card-title">近 14 天订单量</span><span class="hint">不含已取消</span></div><div class="card-body"><div class="bars">${d.trend.map((t) => `<div class="bar" title="${t.date}：${t.count} 单"><i class="${t.count ? '' : 'zero'}" style="height:${Math.max(2, (t.count / max) * 100)}%" data-v="${t.count || ''}"></i><span>${t.date.slice(5).replace('-', '/')}</span></div>`).join('')}</div></div></div>
        <div class="card"><div class="card-head"><span class="card-title">目的国分布</span></div><div class="card-body">${d.by_country.length ? d.by_country.map((c) => `<div class="hbar"><span>${esc(c.country)}</span><div><i style="width:${(c.count / cmax) * 100}%"></i></div><b>${c.count}</b></div>`).join('') : '<div class="hint">还没有订单</div>'}</div></div>
      </div>
      <div class="cols-2">
        <div class="card"><div class="card-head"><span class="card-title">最近订单</span><a class="btn btn-sm btn-ghost" href="#/orders">全部订单</a></div><div class="tbl-wrap" style="padding-bottom:12px">${d.recent.length ? `<table><tbody>${d.recent.map((o) => `<tr><td><span class="mono">${esc(o.no)}</span><small>${admin() ? esc(o.company) : fmtTime(o.created_at)}</small></td><td>${esc(o.r_name)}<small>${esc(S.meta.countries[o.r_country] || o.r_country)}</small></td><td class="num">${eur(o.total_fee)}</td><td>${dot(ST.order, o.status)}</td></tr>`).join('')}</tbody></table>` : emptyBox('还没有订单')}</div></div>
        <div class="card"><div class="card-head"><span class="card-title">${admin() ? '仓库概况' : '低库存提醒'}</span></div><div class="card-body">${admin()
          ? `<dl class="kv"><dt>客户数</dt><dd>${d.customers}</dd><dt>在库件数</dt><dd>${d.stock_pcs.toLocaleString('en-US')}</dd><dt>运输中订单</dt><dd>${d.orders.shipped}</dd><dt>已签收订单</dt><dd>${d.orders.delivered}</dd></dl>`
          : d.low_stock.length ? d.low_stock.map((s) => `<div class="hbar" style="grid-template-columns:1fr auto"><span><b style="text-align:left;display:block">${esc(s.sku)}</b><small class="sub">${esc(s.warehouse)}</small></span><span class="dot ${s.available ? 'warn' : 'bad'}">可用 ${s.available}</span></div>`).join('') : '<div class="hint">所有商品的可用库存都在 20 件以上。</div>'}</div></div>
      </div>`;
  };

  // ---------- 商品 ----------
  function skuForm(row, reload) {
    const r = row || {};
    modal({
      title: row ? '编辑商品' : '新建商品', wide: true,
      body: `<div class="fgrid">
        ${fld('SKU 编码', inp('sku', r.sku, `required maxlength="60" ${row ? 'disabled' : ''} placeholder="例如 PET-BED-M"`))}
        ${fld('条码（选填）', inp('barcode', r.barcode, 'maxlength="40"'))}
        ${fld('中文品名', inp('name', r.name, 'required maxlength="200"'))}
        ${fld('英文品名（清关用）', inp('name_en', r.name_en, 'maxlength="200"'))}
        ${fld('品类', inp('category', r.category, 'maxlength="40"'))}
        ${fld('海关编码 HS Code（选填）', inp('hs_code', r.hs_code, 'maxlength="20"'))}
        </div><div class="form-sec">重量与尺寸（含包装，用于计算运费和仓储费）</div><div class="fgrid c4">
        ${fld('重量 kg', inp('weight_kg', r.weight_kg, 'type="number" step="0.001" min="0.001" required'))}
        ${fld('长 cm', inp('length_cm', r.length_cm, 'type="number" step="0.1" min="0.1" required'))}
        ${fld('宽 cm', inp('width_cm', r.width_cm, 'type="number" step="0.1" min="0.1" required'))}
        ${fld('高 cm', inp('height_cm', r.height_cm, 'type="number" step="0.1" min="0.1" required'))}
        ${fld('申报价值 €', inp('declared_value', r.declared_value ?? '', 'type="number" step="0.01" min="0"'))}
        <label class="form-check" style="align-self:end;height:36px"><input type="checkbox" name="battery" ${r.battery ? 'checked' : ''}>含电池</label></div>`,
      onSubmit: async (f) => {
        f.battery = f.battery ? 1 : 0;
        if (row) await PUT('/api/skus/' + row.id, f); else await POST('/api/skus', f);
        toast(row ? '商品已更新' : '商品已创建'); reload();
      },
    });
  }
  views.skus = (el) => {
    el.innerHTML = pageHead('商品', admin() ? '所有客户在仓库登记的商品资料。' : '入库和下单前，先在这里登记商品的 SKU、重量和尺寸。', admin() ? '' : `<button class="btn btn-primary" id="newSku">${icon('plus', 14, 2.2)}新建商品</button>`) + '<div id="list"></div>';
    const list = listTable($('#list', el), {
      url: '/api/skus', search: '搜索 SKU、品名、条码', empty: '还没有商品，点右上角“新建商品”开始',
      columns: [
        { label: 'SKU', render: (r) => `<span class="mono">${esc(r.sku)}</span>${r.battery ? '<small>含电池</small>' : ''}` },
        { label: '品名', render: (r) => `<div class="ell">${esc(r.name)}</div><small class="ell">${esc(r.name_en)}</small>` },
        { ...customerCol, hide: !admin() },
        { label: '品类', render: (r) => esc(r.category) || '–' },
        { label: '重量', cls: 'num', render: (r) => r.weight_kg + ' kg' },
        { label: '尺寸 cm', cls: 'num', render: (r) => `${r.length_cm} × ${r.width_cm} × ${r.height_cm}` },
        { label: '总库存', cls: 'num', render: (r) => r.stock.toLocaleString('en-US') },
        { label: '', cls: 'act', hide: admin(), render: () => btn('edit', '编辑') + btn('del', '删除', 'btn-danger') },
      ],
      actions: {
        edit: (r, reload) => skuForm(r, reload),
        del: async (r, reload) => { if (await confirmBox('删除商品', `确定删除 ${r.sku}？删除后不能恢复。`, { danger: true, okText: '删除' })) if (await act(() => api('DELETE', '/api/skus/' + r.id), '商品已删除')) reload(); },
      },
    });
    const nb = $('#newSku', el); if (nb) nb.onclick = () => skuForm(null, list.reload);
  };

  // ---------- 库存 ----------
  views.inventory = (el) => {
    el.innerHTML = pageHead('库存', '可用 = 可以下单的数量；锁定 = 已下单未出库；在途 = 已预报未上架。', `<button class="btn" id="exp">${icon('download', 14)}导出</button>`) +
      `<div class="toolbar" style="margin-bottom:10px"><div class="seg" id="mode"><button class="active" data-m="stock">当前库存</button><button data-m="logs">库存流水</button></div></div><div id="list"></div>`;
    const whFilter = `<select class="input" data-filter="warehouse_id" aria-label="仓库"><option value="">全部仓库</option>${S.meta.warehouses.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('')}</select>`;
    function show(mode) {
      $('#list', el).replaceWith(Object.assign(document.createElement('div'), { id: 'list' }));
      const h = $('#list', el);
      if (mode === 'stock') listTable(h, {
        url: '/api/inventory', search: '搜索 SKU、品名', filters: whFilter, empty: '仓库里还没有库存，先做一个入库预报',
        columns: [
          { label: 'SKU', render: (r) => `<span class="mono">${esc(r.sku)}</span><small class="ell">${esc(r.name)}</small>` },
          { ...customerCol, hide: !admin() },
          { label: '仓库', render: (r) => esc(r.warehouse) },
          { label: '可用', cls: 'num', render: (r) => (r.available < 20 ? `<span class="dot ${r.available ? 'warn' : 'bad'}">${r.available}</span>` : r.available.toLocaleString('en-US')) },
          { label: '锁定', cls: 'num', render: (r) => r.reserved },
          { label: '在途', cls: 'num', render: (r) => r.incoming },
          { label: '占用体积', cls: 'num', render: (r) => r.cbm.toFixed(3) + ' m³' },
          { label: '', cls: 'act', hide: !admin(), render: () => btn('adjust', '盘点调整') },
        ],
        actions: {
          adjust: (r, reload) => modal({
            title: `盘点调整 · ${r.sku}`, submitText: '确认调整',
            body: `<p class="hint" style="margin-top:0">${esc(r.warehouse)}，当前可用 ${r.available}。填正数增加、负数减少。</p><div class="fgrid">${fld('调整数量', inp('change', '', 'type="number" step="1" required placeholder="例如 -3"'))}${fld('原因', inp('note', '', 'required maxlength="200" placeholder="例如 盘点破损 3 件"'))}</div>`,
            onSubmit: async (f) => { await POST('/api/admin/inventory/adjust', { id: r.id, change: Number(f.change), note: f.note }); toast('库存已调整'); reload(); },
          }),
        },
      });
      else listTable(h, {
        url: '/api/inventory/logs', search: '搜索 SKU、单号', empty: '还没有库存变动',
        columns: [
          { label: '时间', render: (r) => fmtTime(r.created_at) },
          { label: 'SKU', render: (r) => `<span class="mono">${esc(r.sku)}</span><small class="ell">${esc(r.name)}</small>` },
          { label: '仓库', render: (r) => esc(r.warehouse) },
          { label: '类型', render: (r) => LOG[r.type] || r.type },
          { label: '变动', cls: 'num', render: (r) => `<span class="${r.change > 0 ? 'pos' : 'neg'}">${r.change > 0 ? '+' : ''}${r.change}</span>` },
          { label: '关联单号', render: (r) => `<span class="mono">${esc(r.ref_no) || '–'}</span>` },
          { label: '备注', render: (r) => `<div class="ell">${esc(r.note)}</div>` },
        ],
      });
    }
    $('#mode', el).onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; $('#mode .active', el).classList.remove('active'); b.classList.add('active'); show(b.dataset.m); };
    $('#exp', el).onclick = () => act(async () => {
      const rows = await fetchAll('/api/inventory');
      downloadCsv('库存.csv', ['SKU', '品名', '仓库', '可用', '锁定', '在途', '体积m3'], rows.map((r) => [r.sku, r.name, r.warehouse, r.available, r.reserved, r.incoming, r.cbm.toFixed(4)]));
    });
    show('stock');
  };

  // ---------- 入库 ----------
  async function inboundForm(reload) {
    const skus = (await GET('/api/skus?size=500')).rows;
    if (!skus.length) return toast('请先在“商品”里新建商品', 'error');
    let lines;
    modal({
      title: '新建入库预报', wide: true, submitText: '提交预报',
      body: `<div class="fgrid">
        ${fld('目的仓库', sel('warehouse_id', whOptions(), ''))}
        ${fld('头程方式', sel('ship_method', ['海运', '空运', '铁路', '卡航', '快递'].map((x) => [x, x]), '海运'))}
        ${fld('头程单号 / 柜号（发货后再填也可以）', inp('tracking_no', '', 'maxlength="80"'))}
        ${fld('预计到仓日期', inp('eta', '', 'type="date"'))}
        ${fld('箱数', inp('cartons', '', 'type="number" min="0"'))}
        ${fld('备注', inp('note', '', 'maxlength="500"'))}
        </div><div class="form-sec">入库商品</div><div data-lines></div>`,
      onReady: (form) => { lines = linesEditor($('[data-lines]', form), skus.map((s) => ({ id: s.id, label: `${s.sku} · ${s.name}` }))); },
      onSubmit: async (f) => {
        const r = await POST('/api/inbounds', { ...f, cartons: Number(f.cartons) || 0, items: lines.items() });
        toast(`入库单 ${r.no} 已创建`); reload();
      },
    });
  }
  async function inboundDetail(row, reload) {
    const d = await GET('/api/inbounds/' + row.id);
    const canReceive = admin() && ['pending', 'shipped', 'arrived'].includes(d.status);
    modal({
      title: `入库单 ${d.no}`, wide: true, submitText: '确认上架',
      body: `<dl class="kv"><dt>状态</dt><dd>${dot(ST.inbound, d.status)}</dd>${admin() ? `<dt>客户</dt><dd>${esc(d.company)}（${esc(d.customer_code)}）</dd>` : ''}
        <dt>目的仓库</dt><dd>${esc(d.warehouse)}<small class="sub">${esc(d.warehouse_address)}</small></dd><dt>头程</dt><dd>${esc(d.ship_method)}${d.tracking_no ? ' · ' + esc(d.tracking_no) : ''}${d.cartons ? ' · ' + d.cartons + ' 箱' : ''}</dd>
        <dt>预计到仓</dt><dd>${esc(d.eta) || '–'}</dd><dt>创建时间</dt><dd>${fmtTime(d.created_at)}</dd>${d.received_at ? `<dt>上架时间</dt><dd>${fmtTime(d.received_at)}（上架费 ${eur(d.fee)}）</dd>` : ''}${d.note ? `<dt>备注</dt><dd>${esc(d.note)}</dd>` : ''}</dl>
        <div class="form-sec">商品明细</div>
        <table><thead><tr><th>SKU</th><th>品名</th><th class="num">预报数量</th><th class="num">${canReceive ? '实收数量' : '已收数量'}</th></tr></thead><tbody>${d.items.map((it) => `<tr><td class="mono">${esc(it.sku)}</td><td>${esc(it.name)}</td><td class="num">${it.qty}</td><td class="num">${canReceive ? `<input class="input" style="width:96px;text-align:right" type="number" min="0" data-rid="${it.id}" value="${it.qty}" aria-label="实收数量">` : d.status === 'done' ? it.received_qty : '–'}</td></tr>`).join('')}</tbody></table>
        ${canReceive ? `<p class="hint">确认后实收数量计入客户可用库存，并按 ${eur(S.meta.fees.inbound_per_pc)} / 件扣除上架费。</p>` : ''}`,
      onSubmit: canReceive ? async (_f, form) => {
        await POST(`/api/admin/inbounds/${d.id}/receive`, { items: [...form.querySelectorAll('[data-rid]')].map((i) => ({ id: Number(i.dataset.rid), received_qty: Number(i.value) })) });
        toast('已清点上架'); reload();
      } : null,
    });
  }
  views.inbounds = (el) => {
    el.innerHTML = pageHead('入库', admin() ? '客户预报的入库单。货到后先签收，清点完成再上架。' : '发货到仓库前先做预报，并把入库单号贴在每个外箱上。', admin() ? '' : `<button class="btn btn-primary" id="new">${icon('plus', 14, 2.2)}新建入库预报</button>`) + '<div id="list"></div>';
    const list = listTable($('#list', el), {
      url: '/api/inbounds', search: '搜索入库单号、头程单号', empty: '还没有入库单',
      tabs: [['', '全部'], ['pending', '待发货'], ['shipped', '运输中'], ['arrived', '已到仓'], ['done', '已上架']],
      columns: [
        { label: '入库单号', render: (r) => `<span class="mono link" data-act="view">${esc(r.no)}</span><small>${fmtDate(r.created_at)}</small>` },
        { ...customerCol, hide: !admin() },
        { label: '目的仓库', render: (r) => esc(r.warehouse) },
        { label: '头程', render: (r) => `${esc(r.ship_method)}<small class="mono">${esc(r.tracking_no) || '未填单号'}</small>` },
        { label: '预计到仓', render: (r) => esc(r.eta) || '–' },
        { label: '数量', cls: 'num', render: (r) => `${r.status === 'done' ? r.received_qty + ' / ' : ''}${r.qty}<small>${r.sku_count} 个 SKU</small>` },
        { label: '状态', render: (r) => dot(ST.inbound, r.status) },
        { label: '', cls: 'act', render: (r) => admin()
          ? (['pending', 'shipped'].includes(r.status) ? btn('arrive', '到仓签收') : '') + (['pending', 'shipped', 'arrived'].includes(r.status) ? btn('view', '清点上架') : btn('view', '查看'))
          : (['pending', 'shipped'].includes(r.status) ? btn('ship', r.status === 'pending' ? '填写发货信息' : '修改发货信息') : '') + (r.status === 'pending' ? btn('cancel', '取消', 'btn-danger') : '') + (['arrived', 'done', 'cancelled'].includes(r.status) ? btn('view', '查看') : '') },
      ],
      actions: {
        view: (r, reload) => act(() => inboundDetail(r, reload)),
        arrive: async (r, reload) => { if (await act(() => POST(`/api/admin/inbounds/${r.id}/arrive`), '已标记到仓')) reload(); },
        cancel: async (r, reload) => { if (await confirmBox('取消入库单', `确定取消 ${r.no}？`, { danger: true, okText: '取消入库单' })) if (await act(() => POST(`/api/inbounds/${r.id}/cancel`), '入库单已取消')) reload(); },
        ship: (r, reload) => modal({
          title: `发货信息 · ${r.no}`,
          body: `<div class="fgrid">${fld('头程单号 / 柜号', inp('tracking_no', r.tracking_no, 'required maxlength="80"'))}${fld('预计到仓日期', inp('eta', r.eta, 'type="date"'))}</div>`,
          onSubmit: async (f) => { await POST(`/api/inbounds/${r.id}/ship`, f); toast('发货信息已保存'); reload(); },
        }),
      },
    });
    const nb = $('#new', el); if (nb) nb.onclick = () => act(() => inboundForm(list.reload));
  };

  // ---------- 订单 ----------
  async function orderForm(reload) {
    let lines, timer, stock = [];
    const loadStock = async (whId) => (stock = (await GET(`/api/inventory?warehouse_id=${whId}&size=500`)).rows.filter((r) => r.available > 0));
    const first = whOptions()[0];
    if (!first) return toast('暂无可用仓库', 'error');
    await loadStock(first[0]);
    const opts = () => stock.map((s) => ({ id: s.sku_id, label: `${s.sku} · ${s.name}（可用 ${s.available}）` }));
    modal({
      title: '创建出库订单', wide: true, submitText: '提交订单',
      body: `<div class="fgrid c3">
        ${fld('发货仓库', sel('warehouse_id', whOptions(), first[0]))}
        ${fld('销售平台', sel('platform', PLATFORMS.map((p) => [p, p]), 'Amazon'))}
        ${fld('平台订单号', inp('platform_order_no', '', 'maxlength="80"'))}
        </div><div class="form-sec">发货商品</div><div data-lines></div><div class="hint" data-nostock hidden>这个仓库暂时没有可用库存，请换一个仓库或先做入库预报。</div>
        <div class="form-sec">收件人</div><div class="fgrid c3">
        ${fld('姓名', inp('r_name', '', 'required maxlength="100" autocomplete="off"'))}
        ${fld('电话', inp('r_phone', '', 'maxlength="40"'))}
        ${fld('邮箱', inp('r_email', '', 'type="email" maxlength="120"'))}
        ${fld('国家', sel('r_country', countryOptions(), 'DE'))}
        ${fld('省 / 州', inp('r_state', '', 'maxlength="80"'))}
        ${fld('城市', inp('r_city', '', 'required maxlength="80"'))}
        ${fld('邮编', inp('r_zip', '', 'required maxlength="20"'))}
        ${fld('详细地址', inp('r_address', '', 'required maxlength="300"'), 'full" style="grid-column:span 2')}
        </div><div class="form-sec">物流渠道</div>
        <div class="fgrid">${fld('渠道', '<select class="input" name="channel_id" required><option value="">先选择商品和国家</option></select>')}${fld('备注', inp('note', '', 'maxlength="500"'))}</div>
        <div class="fee-box" style="margin-top:14px"><span data-feeinfo class="hint">选好商品和收货国家后显示可用渠道与费用。</span><b data-fee></b></div>`,
      onReady: (form) => {
        lines = linesEditor($('[data-lines]', form), opts(), () => { clearTimeout(timer); timer = setTimeout(quote, 250); });
        $('[data-nostock]', form).hidden = stock.length > 0;
        const chSel = form.elements.channel_id;
        let options = [];
        const paintFee = () => {
          const o = options.find((x) => String(x.channel_id) === chSel.value);
          $('[data-fee]', form).textContent = o ? eur(o.total) : '';
          if (o) $('[data-feeinfo]', form).textContent = `运费 ${eur(o.shipping)} + 操作费 ${eur(o.handling)}，预计 ${o.days} 个工作日送达。提交后从余额扣除。`;
        };
        async function quote() {
          const items = lines.items();
          if (!items.length) { options = []; chSel.innerHTML = '<option value="">先选择商品和国家</option>'; $('[data-feeinfo]', form).textContent = '选好商品和收货国家后显示可用渠道与费用。'; return paintFee(); }
          try {
            const r = await POST('/api/orders/quote', { warehouse_id: Number(form.elements.warehouse_id.value), r_country: form.elements.r_country.value, items });
            options = r.options;
            const keep = chSel.value;
            chSel.innerHTML = options.length ? options.map((o) => `<option value="${o.channel_id}">${esc(o.name)} · ${eur(o.total)} · ${o.days} 天</option>`).join('') : '<option value="">该仓库没有到这个国家的渠道</option>';
            if (options.some((o) => String(o.channel_id) === keep)) chSel.value = keep;
            if (!options.length) $('[data-feeinfo]', form).textContent = `计费重 ${r.measure.chargeable} kg，没有可用渠道，请更换仓库或联系客服。`;
            paintFee();
          } catch (e) { $('[data-feeinfo]', form).textContent = e.message; }
        }
        chSel.onchange = paintFee;
        form.elements.r_country.onchange = quote;
        form.elements.warehouse_id.onchange = async () => { await loadStock(form.elements.warehouse_id.value); lines.setOptions(opts()); $('[data-nostock]', form).hidden = stock.length > 0; quote(); };
      },
      onSubmit: async (f) => {
        const r = await POST('/api/orders', { ...f, items: lines.items() });
        toast(`订单 ${r.no} 已创建，扣费 ${eur(r.total_fee)}`); refreshUser(); reload();
      },
    });
  }
  async function orderDetail(row, reload) {
    const d = await GET('/api/orders/' + row.id);
    modal({
      title: `订单 ${d.no}`, wide: true,
      body: `<div class="fgrid"><dl class="kv"><dt>状态</dt><dd>${dot(ST.order, d.status)}</dd>${admin() ? `<dt>客户</dt><dd>${esc(d.company)}（${esc(d.customer_code)}）</dd>` : ''}
        <dt>平台</dt><dd>${esc(d.platform) || '–'} ${d.platform_order_no ? `<span class="mono">${esc(d.platform_order_no)}</span>` : ''}</dd>
        <dt>发货仓库</dt><dd>${esc(d.warehouse)}</dd><dt>渠道</dt><dd>${esc(d.channel)}</dd><dt>运单号</dt><dd class="mono">${esc(d.tracking_no) || '–'}</dd>
        <dt>计费重</dt><dd>${d.weight_kg} kg</dd><dt>费用</dt><dd>${eur(d.total_fee)}<small class="sub">运费 ${eur(d.shipping_fee)} + 操作费 ${eur(d.handling_fee)}</small></dd>${d.note ? `<dt>备注</dt><dd>${esc(d.note)}</dd>` : ''}</dl>
        <dl class="kv"><dt>收件人</dt><dd>${esc(d.r_name)}</dd><dt>电话</dt><dd>${esc(d.r_phone) || '–'}</dd><dt>邮箱</dt><dd>${esc(d.r_email) || '–'}</dd>
        <dt>地址</dt><dd>${esc(d.r_address)}<br>${esc(d.r_zip)} ${esc(d.r_city)}${d.r_state ? ', ' + esc(d.r_state) : ''}<br>${esc(S.meta.countries[d.r_country] || d.r_country)}</dd></dl></div>
        <div class="form-sec">商品</div><table><tbody>${d.items.map((it) => `<tr><td class="mono">${esc(it.sku)}</td><td>${esc(it.name)}</td><td class="num">× ${it.qty}</td></tr>`).join('')}</tbody></table>
        <div class="form-sec">轨迹</div><ul class="timeline">${d.events.map((e) => `<li><time>${fmtTime(e.time)}${e.location ? ' · ' + esc(e.location) : ''}</time>${esc(e.description)}</li>`).join('')}</ul>
        ${admin() && ['shipped', 'delivered'].includes(d.status) ? `<div class="form-sec">添加物流轨迹</div><div class="fgrid">${fld('地点', '<input class="input" data-evloc maxlength="80">')}${fld('内容', '<input class="input" data-evdesc maxlength="300" placeholder="例如 包裹到达派送站">')}</div><button type="button" class="btn btn-sm" data-evadd style="margin-top:10px">添加</button>` : ''}`,
      onReady: (form, close) => {
        const b = $('[data-evadd]', form);
        if (b) b.onclick = async () => { if (await act(() => POST(`/api/admin/orders/${d.id}/event`, { location: $('[data-evloc]', form).value, description: $('[data-evdesc]', form).value }), '轨迹已添加')) { close(); orderDetail(row, reload); } };
      },
    });
  }
  function importOrders(reload) {
    const header = ['平台订单号', '平台', '仓库代码', '渠道代码', '收件人', '电话', '邮箱', '国家代码', '省州', '城市', '邮编', '地址', 'SKU', '数量', '备注'];
    modal({
      title: '批量导入订单', wide: true, submitText: '开始导入',
      body: `<p class="hint" style="margin-top:0">按模板填写后上传 CSV 文件。同一个“平台订单号”的多行会合并成一个订单（一单多品）。导入时逐单校验库存并扣费，失败的订单不影响其他订单。</p>
        <p><button type="button" class="btn btn-sm" data-tpl>${icon('download', 13)}下载模板</button></p>
        ${fld('选择 CSV 文件', '<input class="input" type="file" accept=".csv,text/csv" data-file required style="padding:6px 10px">')}
        <p class="hint">仓库代码：${S.meta.warehouses.filter((w) => w.active).map((w) => `${esc(w.code)}`).join('、')}<br>渠道代码：${S.meta.channels.filter((c) => c.active).map((c) => esc(c.code)).join('、')}<br>国家代码用两位字母，例如 DE、FR、IT、ES。</p>
        <div data-result></div>`,
      onReady: (form) => {
        $('[data-tpl]', form).onclick = () => downloadCsv('订单导入模板.csv', header, [['302-0000000-0000001', 'Amazon', 'DE01', 'DE-DHL', 'Max Mustermann', '+49 30 000000', '', 'DE', '', 'Berlin', '10115', 'Musterstraße 1', 'PET-BED-M', '1', '']]);
      },
      onSubmit: async (_f, form) => {
        const file = $('[data-file]', form).files[0];
        if (!file) throw new Error('请选择文件');
        const rows = parseCsv(await file.text()).slice(1);
        if (!rows.length) throw new Error('文件里没有订单数据');
        const map = new Map();
        rows.forEach((r, i) => {
          const c = r.map((x) => (x || '').trim());
          const key = c[0] || `行${i + 2}`;
          if (!map.has(key)) map.set(key, { platform_order_no: c[0], platform: c[1], warehouse_code: c[2], channel_code: c[3], r_name: c[4], r_phone: c[5], r_email: c[6], r_country: c[7], r_state: c[8], r_city: c[9], r_zip: c[10], r_address: c[11], note: c[14], items: [] });
          map.get(key).items.push({ sku: c[12], qty: Number(c[13]) });
        });
        const res = await POST('/api/orders/import', { orders: [...map.values()] });
        refreshUser(); reload();
        if (!res.failed) { toast(`成功导入 ${res.success} 单`); return; }
        $('[data-result]', form).innerHTML = `<div class="form-sec">导入结果：成功 ${res.success} 单，失败 ${res.failed} 单</div><table><tbody>${res.results.filter((x) => !x.ok).map((x) => `<tr><td class="mono">${esc(x.ref) || '（无订单号）'}</td><td><span class="dot bad">${esc(x.error)}</span></td></tr>`).join('')}</tbody></table>`;
        throw new Error('部分订单未导入，修改后可只重新导入失败的订单');
      },
    });
  }
  views.orders = (el, query) => {
    el.innerHTML = pageHead('出库订单', admin() ? '审核 → 拣货 → 发货 → 签收。发货时填写承运商运单号。' : '创建订单后仓库会审核并发货，待审核的订单可以自行取消。',
      `<button class="btn" id="exp">${icon('download', 14)}导出</button>${admin() ? '' : `<button class="btn" id="imp">${icon('upload', 14)}批量导入</button><button class="btn btn-primary" id="new">${icon('plus', 14, 2.2)}创建订单</button>`}`) + '<div id="list"></div>';
    const list = listTable($('#list', el), {
      url: '/api/orders', search: '搜索订单号、运单号、收件人', empty: '还没有订单',
      tabs: [['', '全部'], ['pending', '待审核'], ['picking', '拣货中'], ['shipped', '已发货'], ['delivered', '已签收'], ['cancelled', '已取消']],
      filters: `<select class="input" data-filter="warehouse_id" aria-label="仓库"><option value="">全部仓库</option>${S.meta.warehouses.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('')}</select>`,
      columns: [
        { label: '订单号', render: (r) => `<span class="mono link" data-act="view">${esc(r.no)}</span><small>${fmtTime(r.created_at)}</small>` },
        { ...customerCol, hide: !admin() },
        { label: '平台单号', hide: admin(), render: (r) => `${esc(r.platform) || '–'}<small class="mono">${esc(r.platform_order_no)}</small>` },
        { label: '商品', render: (r) => `<div class="ell" title="${esc(r.summary)}">${esc(r.summary)}</div>` },
        { label: '收件人', render: (r) => `${esc(r.r_name)}<small>${esc(S.meta.countries[r.r_country] || r.r_country)} · ${esc(r.r_city)}</small>` },
        { label: '仓库 / 渠道', render: (r) => `${esc(r.warehouse)}<small>${esc(r.channel)}</small>` },
        { label: '费用', cls: 'num', render: (r) => eur(r.total_fee) },
        { label: '状态', render: (r) => dot(ST.order, r.status) + (r.tracking_no && r.tracking_no !== r.no ? `<small class="mono">${esc(r.tracking_no)}</small>` : '') },
        { label: '', cls: 'act', render: (r) => admin()
          ? ({ pending: btn('approve', '审核通过') + btn('cancel', '取消', 'btn-danger'), picking: btn('ship', '发货') + btn('cancel', '取消', 'btn-danger'), shipped: btn('deliver', '标记签收') }[r.status] || btn('view', '查看'))
          : (r.status === 'pending' ? btn('cancel', '取消', 'btn-danger') : btn('view', '查看')) },
      ],
      actions: {
        view: (r, reload) => act(() => orderDetail(r, reload)),
        approve: async (r, reload) => { if (await act(() => POST(`/api/admin/orders/${r.id}/approve`), '已审核，进入拣货')) { reload(); badges(); } },
        deliver: async (r, reload) => { if (await act(() => POST(`/api/admin/orders/${r.id}/deliver`), '已标记签收')) reload(); },
        cancel: async (r, reload) => {
          if (await confirmBox('取消订单', `确定取消 ${r.no}？锁定的库存会释放，${eur(r.total_fee)} 费用退回${admin() ? '客户' : ''}余额。`, { danger: true, okText: '取消订单' }))
            if (await act(() => POST(`/api/orders/${r.id}/cancel`), '订单已取消，费用已退回')) { reload(); refreshUser(); badges(); }
        },
        ship: (r, reload) => modal({
          title: `发货 · ${r.no}`, submitText: '确认发货',
          body: `<p class="hint" style="margin-top:0">${esc(r.channel)}，${esc(r.summary)}。确认后扣减库存，买家可用运单号查询。</p>${fld('承运商运单号', inp('tracking_no', '', 'maxlength="80" placeholder="留空则使用订单号作为查询号"'))}`,
          onSubmit: async (f) => { await POST(`/api/admin/orders/${r.id}/ship`, f); toast('已发货'); reload(); badges(); },
        }),
      },
    });
    $('#exp', el).onclick = () => act(async () => {
      const st = list.state.status;
      const rows = await fetchAll('/api/orders' + (st ? '?status=' + st : ''));
      downloadCsv('出库订单.csv', ['订单号', '平台', '平台订单号', '状态', '仓库', '渠道', '运单号', '收件人', '国家', '城市', '邮编', '地址', '商品', '计费重kg', '运费', '操作费', '合计', '创建时间', '发货时间'],
        rows.map((r) => [r.no, r.platform, r.platform_order_no, (ST.order[r.status] || [r.status])[0], r.warehouse, r.channel, r.tracking_no, r.r_name, r.r_country, r.r_city, r.r_zip, r.r_address, r.summary, r.weight_kg, (r.shipping_fee / 100).toFixed(2), (r.handling_fee / 100).toFixed(2), (r.total_fee / 100).toFixed(2), fmtTime(r.created_at), r.shipped_at ? fmtTime(r.shipped_at) : '']));
    });
    if (!admin()) {
      $('#new', el).onclick = () => act(() => orderForm(list.reload));
      $('#imp', el).onclick = () => importOrders(list.reload);
      if (query.get('new')) { history.replaceState(null, '', '#/orders'); act(() => orderForm(list.reload)); }
    }
  };

  // ---------- 退货 ----------
  views.returns = (el) => {
    el.innerHTML = pageHead('退货', admin() ? '退件到仓后质检：良品重新上架，其余销毁。' : '买家退货前先登记，仓库收到后按你选择的方式处理。', admin() ? '' : `<button class="btn btn-primary" id="new">${icon('plus', 14, 2.2)}登记退货</button>`) + '<div id="list"></div>';
    const list = listTable($('#list', el), {
      url: '/api/returns', empty: '还没有退货单',
      tabs: [['', '全部'], ['pending', '待处理'], ['restocked', '已上架'], ['disposed', '已销毁']],
      columns: [
        { label: '退货单号', render: (r) => `<span class="mono">${esc(r.no)}</span><small>${fmtDate(r.created_at)}</small>` },
        { ...customerCol, hide: !admin() },
        { label: '退回仓库', render: (r) => esc(r.warehouse) },
        { label: '原订单 / 退件运单', render: (r) => `<span class="mono">${esc(r.order_no) || '–'}</span><small class="mono">${esc(r.tracking_no)}</small>` },
        { label: '商品', render: (r) => r.items.map((it) => `${esc(it.sku)} ×${it.qty}${r.status === 'restocked' ? `（良品 ${it.good_qty}）` : ''}`).join('<br>') },
        { label: '原因', render: (r) => `<div class="ell">${esc(r.reason) || '–'}</div>` },
        { label: '处理方式', render: (r) => (r.handling === 'restock' ? '质检后上架' : '直接销毁') },
        { label: '状态', render: (r) => dot(ST.ret, r.status) + (r.fee ? `<small>处理费 ${eur(r.fee)}</small>` : '') },
        { label: '', cls: 'act', hide: !admin(), render: (r) => (r.status === 'pending' ? btn('process', '处理') : '') },
      ],
      actions: {
        process: (r, reload) => modal({
          title: `处理退货 · ${r.no}`, submitText: r.handling === 'restock' ? '确认上架' : '确认销毁',
          body: `<p class="hint" style="margin-top:0">客户要求：${r.handling === 'restock' ? '质检后良品重新上架' : '直接销毁'}。处理费 ${eur(S.meta.fees.return_per_pc)} / 件。</p>
            <table><thead><tr><th>SKU</th><th class="num">退回数量</th>${r.handling === 'restock' ? '<th class="num">良品数量</th>' : ''}</tr></thead><tbody>${r.items.map((it) => `<tr><td>${esc(it.sku)}<small>${esc(it.name)}</small></td><td class="num">${it.qty}</td>${r.handling === 'restock' ? `<td class="num"><input class="input" style="width:90px;text-align:right" type="number" min="0" max="${it.qty}" value="${it.qty}" data-rid="${it.id}" aria-label="良品数量"></td>` : ''}</tr>`).join('')}</tbody></table>
            <div style="margin-top:14px">${fld('处理备注', inp('note', '', 'maxlength="500"'))}</div>`,
          onSubmit: async (f, form) => { await POST(`/api/admin/returns/${r.id}/process`, { note: f.note, items: [...form.querySelectorAll('[data-rid]')].map((i) => ({ id: Number(i.dataset.rid), good_qty: Number(i.value) })) }); toast('退货已处理'); reload(); badges(); },
        }),
      },
    });
    const nb = $('#new', el);
    if (nb) nb.onclick = () => act(async () => {
      const skus = (await GET('/api/skus?size=500')).rows;
      if (!skus.length) throw new Error('请先在“商品”里新建商品');
      let lines;
      modal({
        title: '登记退货', wide: true, submitText: '提交',
        body: `<div class="fgrid">${fld('退回仓库', sel('warehouse_id', whOptions(), ''))}${fld('处理方式', sel('handling', [['restock', '质检后良品重新上架'], ['dispose', '直接销毁']], 'restock'))}
          ${fld('原订单号（选填）', inp('order_no', '', 'maxlength="40"'))}${fld('退件运单号（选填）', inp('tracking_no', '', 'maxlength="80"'))}${fld('退货原因', inp('reason', '', 'maxlength="100"'), 'full')}</div>
          <div class="form-sec">退回商品</div><div data-lines></div>`,
        onReady: (form) => { lines = linesEditor($('[data-lines]', form), skus.map((s) => ({ id: s.id, label: `${s.sku} · ${s.name}` }))); },
        onSubmit: async (f) => { const r = await POST('/api/returns', { ...f, items: lines.items() }); toast(`退货单 ${r.no} 已登记`); list.reload(); },
      });
    });
  };

  // ---------- 财务（商家） ----------
  views.finance = async (el) => {
    el.innerHTML = pageHead('财务', '预存款账户，以欧元结算。所有费用逐笔记录，可随时导出对账。', `<button class="btn" id="exp">${icon('download', 14)}导出流水</button><button class="btn btn-primary" id="rc">${icon('plus', 14, 2.2)}充值</button>`) +
      `<div class="kpis"><div class="card kpi"><div class="kpi-label">账户余额</div><div class="kpi-num" id="bal">${eur(S.user.balance)}</div><div class="kpi-sub">${S.user.credit_limit ? '信用额度 ' + eur(S.user.credit_limit) : '余额不足时无法创建订单'}</div></div></div>
      <div class="toolbar" style="margin-bottom:10px"><div class="seg" id="mode"><button class="active" data-m="tx">费用流水</button><button data-m="rc">充值记录</button></div></div><div id="list"></div>`;
    let bank = '';
    function show(mode) {
      $('#list', el).replaceWith(Object.assign(document.createElement('div'), { id: 'list' }));
      if (mode === 'tx') listTable($('#list', el), {
        url: '/api/transactions', empty: '还没有流水',
        filters: `<select class="input" data-filter="type" aria-label="类型"><option value="">全部类型</option>${Object.entries(TX).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`,
        columns: txColumns(false),
      });
      else listTable($('#list', el), { url: '/api/recharges', empty: '还没有充值记录', onData: (d) => (bank = d.bank), columns: rechargeColumns(false) });
    }
    $('#mode', el).onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; $('#mode .active', el).classList.remove('active'); b.classList.add('active'); show(b.dataset.m); };
    $('#exp', el).onclick = () => act(async () => downloadCsv('费用流水.csv', ['时间', '类型', '金额EUR', '余额EUR', '关联单号', '说明'], (await fetchAll('/api/transactions')).map((r) => [fmtTime(r.created_at), TX[r.type] || r.type, (r.amount / 100).toFixed(2), (r.balance_after / 100).toFixed(2), r.ref_no, r.note])));
    $('#rc', el).onclick = () => act(async () => {
      bank = (await GET('/api/recharges?size=1')).bank;
      modal({
        title: '充值', submitText: '提交充值申请',
        body: `<p class="hint" style="margin-top:0">线下付款后在这里提交，财务核对到账后余额自动增加，一般在一个工作日内完成。</p>
          <div class="fee-box" style="white-space:pre-wrap;display:block">${bank ? esc(bank) : '收款账户信息尚未配置，请联系客服获取。'}</div>
          <div class="fgrid" style="margin-top:14px">${fld('充值金额（欧元）', inp('amount', '', 'type="number" min="10" step="0.01" required'))}${fld('付款方式', sel('method', ['对公转账', '支付宝', '微信', 'PayPal'].map((x) => [x, x]), '对公转账'))}${fld('付款流水号 / 付款人', inp('payer_ref', '', 'required maxlength="120"'), 'full')}</div>`,
        onSubmit: async (f) => { await POST('/api/recharges', { ...f, amount: Number(f.amount) }); toast('充值申请已提交，等待财务确认'); $('#mode [data-m=rc]', el).click(); },
      });
    });
    show('tx');
  };
  const txColumns = (withCustomer) => [
    { label: '时间', render: (r) => fmtTime(r.created_at) },
    { ...customerCol, hide: !withCustomer },
    { label: '类型', render: (r) => TX[r.type] || r.type },
    { label: '金额', cls: 'num', render: (r) => `<span class="${r.amount > 0 ? 'pos' : 'neg'}">${r.amount > 0 ? '+' : ''}${eur(r.amount)}</span>` },
    { label: '余额', cls: 'num', render: (r) => eur(r.balance_after) },
    { label: '关联单号', render: (r) => `<span class="mono">${esc(r.ref_no) || '–'}</span>` },
    { label: '说明', render: (r) => `<div class="ell" title="${esc(r.note)}">${esc(r.note)}</div>` },
  ];
  const rechargeColumns = (isAdmin) => [
    { label: '充值单号', render: (r) => `<span class="mono">${esc(r.no)}</span><small>${fmtTime(r.created_at)}</small>` },
    { ...customerCol, hide: !isAdmin },
    { label: '金额', cls: 'num', render: (r) => eur(r.amount) },
    { label: '付款方式', render: (r) => esc(r.method) },
    { label: '付款流水号 / 付款人', render: (r) => `<div class="ell">${esc(r.payer_ref)}</div>` },
    { label: '状态', render: (r) => dot(ST.recharge, r.status) },
    { label: '', cls: 'act', hide: !isAdmin, render: (r) => (r.status === 'pending' ? btn('confirm', '确认到账') + btn('reject', '驳回', 'btn-danger') : '') },
  ];

  // ---------- 运费试算 ----------
  views.quote = (el) => {
    el.innerHTML = pageHead('运费试算', '输入单件重量和尺寸，比较各仓库、各渠道到目的国的价格和时效。') +
      `<div class="cols-2" style="grid-template-columns:1fr 1.4fr"><form class="card" id="qf"><div class="card-head"><span class="card-title">包裹信息</span></div><div class="card-body"><div class="fgrid">
        ${fld('目的国', sel('country', countryOptions(), 'DE'))}${fld('发货仓库', sel('warehouse_id', [['', '全部仓库比价'], ...whOptions()], ''))}
        ${fld('单件重量 kg', inp('weight_kg', '0.8', 'type="number" step="0.01" min="0.01" required'))}${fld('件数', inp('qty', '1', 'type="number" min="1" required'))}
        ${fld('长 cm', inp('length_cm', '30', 'type="number" step="0.1" min="0"'))}${fld('宽 cm', inp('width_cm', '20', 'type="number" step="0.1" min="0"'))}${fld('高 cm', inp('height_cm', '10', 'type="number" step="0.1" min="0"'))}
        </div><button class="btn btn-primary" style="margin-top:18px">计算运费</button></div></form>
        <div class="card"><div class="card-head"><span class="card-title">报价</span><span class="hint" id="qm"></span></div><div class="tbl-wrap" id="qo" style="padding-bottom:14px">${emptyBox('填好左侧信息后点“计算运费”')}</div></div></div>`;
    $('#qf', el).onsubmit = (e) => {
      e.preventDefault();
      act(async () => {
        const r = await POST('/api/public/quote', Object.fromEntries(new FormData(e.target)));
        $('#qm', el).textContent = `实重 ${r.measure.actual} kg · 体积重 ${r.measure.volumetric} kg · 计费重 ${r.measure.chargeable} kg`;
        $('#qo', el).innerHTML = r.options.length ? `<table><thead><tr><th>渠道</th><th>发货仓库</th><th>时效</th><th class="num">运费</th><th class="num">操作费</th><th class="num">合计</th></tr></thead><tbody>${r.options.map((o, i) => `<tr><td>${esc(o.name)}${i === 0 ? '<small class="pos">最省</small>' : ''}</td><td>${esc(o.warehouse)}</td><td>${o.days} 个工作日</td><td class="num">${eur(o.shipping)}</td><td class="num">${eur(o.handling)}</td><td class="num"><b>${eur(o.total)}</b></td></tr>`).join('')}</tbody></table>` : emptyBox('这个重量和目的国没有可用渠道');
      });
    };
  };

  // ---------- 账户设置 ----------
  views.settings = (el) => {
    const u = S.user;
    el.innerHTML = pageHead('账户设置', `登录邮箱 ${esc(u.email)}${u.customer_code ? '，客户代码 ' + esc(u.customer_code) : ''}`) +
      `<div class="cols-2" style="grid-template-columns:1fr 1fr"><form class="card" id="pf"><div class="card-head"><span class="card-title">公司资料</span></div><div class="card-body"><div class="fgrid">
        ${fld('公司 / 店铺名称', inp('company', u.company, 'required maxlength="100"'), 'full')}${fld('联系人', inp('contact', u.contact, 'required maxlength="60"'))}${fld('手机号', inp('phone', u.phone, 'maxlength="40"'))}${fld('微信号', inp('wechat', u.wechat, 'maxlength="60"'), 'full')}
        </div><button class="btn btn-primary" style="margin-top:18px">保存资料</button></div></form>
        <form class="card" id="pw"><div class="card-head"><span class="card-title">修改密码</span></div><div class="card-body"><div class="fgrid">
        ${fld('原密码', inp('old_password', '', 'type="password" required autocomplete="current-password"'), 'full')}${fld('新密码（至少 8 位）', inp('new_password', '', 'type="password" required minlength="8" autocomplete="new-password"'), 'full')}
        </div><button class="btn btn-primary" style="margin-top:18px">修改密码</button></div></form></div>`;
    $('#pf', el).onsubmit = (e) => { e.preventDefault(); act(async () => { S.user = (await PUT('/api/profile', Object.fromEntries(new FormData(e.target)))).user; paintUser(); }, '资料已保存'); };
    $('#pw', el).onsubmit = (e) => { e.preventDefault(); act(async () => { await POST('/api/profile/password', Object.fromEntries(new FormData(e.target))); e.target.reset(); }, '密码已修改'); };
  };

  // ---------- 管理端：客户 ----------
  views.customers = (el) => {
    el.innerHTML = pageHead('客户', '商家账户、余额与信用额度。') + '<div id="list"></div>';
    listTable($('#list', el), {
      url: '/api/admin/customers', search: '搜索公司、邮箱、客户代码', empty: '还没有客户注册',
      columns: [
        { label: '客户', render: (r) => `${esc(r.company)}<small>${esc(r.customer_code)} · ${esc(r.email)}</small>` },
        { label: '联系人', render: (r) => `${esc(r.contact)}<small>${esc(r.phone)}${r.wechat ? ' · 微信 ' + esc(r.wechat) : ''}</small>` },
        { label: '余额', cls: 'num', render: (r) => `<span class="${r.balance < 0 ? 'dot bad' : ''}">${eur(r.balance)}</span>${r.credit_limit ? `<small>信用额度 ${eur(r.credit_limit)}</small>` : ''}` },
        { label: '订单数', cls: 'num', render: (r) => r.order_count },
        { label: '在库件数', cls: 'num', render: (r) => r.stock.toLocaleString('en-US') },
        { label: '注册时间', render: (r) => fmtDate(r.created_at) },
        { label: '状态', render: (r) => (r.status === 'active' ? '<span class="dot ok">正常</span>' : '<span class="dot mute">已停用</span>') },
        { label: '', cls: 'act', render: (r) => btn('money', '调账 / 额度') + (r.status === 'active' ? btn('off', '停用', 'btn-danger') : btn('on', '启用')) },
      ],
      actions: {
        money: (r, reload) => modal({
          title: `调账 · ${r.company}`,
          body: `<p class="hint" style="margin-top:0">当前余额 ${eur(r.balance)}。调账金额填正数为加款，负数为扣款；不调账就留空。</p><div class="fgrid">${fld('调账金额 €', inp('adjust', '', 'type="number" step="0.01"'))}${fld('信用额度 €', inp('credit_limit', (r.credit_limit / 100).toFixed(2), 'type="number" step="0.01" min="0"'))}${fld('调账原因', inp('note', '', 'maxlength="200"'), 'full')}</div>`,
          onSubmit: async (f) => { await PUT('/api/admin/customers/' + r.id, { adjust: Number(f.adjust) || 0, credit_limit: Number(f.credit_limit) || 0, note: f.note }); toast('已保存'); reload(); },
        }),
        off: async (r, reload) => { if (await confirmBox('停用客户', `停用后 ${r.company} 将无法登录。`, { danger: true, okText: '停用' })) if (await act(() => PUT('/api/admin/customers/' + r.id, { status: 'disabled' }), '已停用')) reload(); },
        on: async (r, reload) => { if (await act(() => PUT('/api/admin/customers/' + r.id, { status: 'active' }), '已启用')) reload(); },
      },
    });
  };

  // ---------- 管理端：充值与流水 ----------
  views.recharges = (el) => {
    el.innerHTML = pageHead('充值与流水', '核对客户的线下付款，确认后余额即时到账。') + `<div class="toolbar" style="margin-bottom:10px"><div class="seg" id="mode"><button class="active" data-m="rc">充值申请</button><button data-m="tx">全部流水</button></div></div><div id="list"></div>`;
    function show(mode) {
      $('#list', el).replaceWith(Object.assign(document.createElement('div'), { id: 'list' }));
      if (mode === 'rc') listTable($('#list', el), {
        url: '/api/recharges', empty: '没有充值申请', tabs: [['pending', '待确认'], ['confirmed', '已到账'], ['rejected', '已驳回']], columns: rechargeColumns(true),
        actions: {
          confirm: async (r, reload) => { if (await confirmBox('确认到账', `确认已收到 ${r.company} 的 ${eur(r.amount)}？确认后立即计入余额。`, { okText: '确认到账' })) if (await act(() => POST(`/api/admin/recharges/${r.id}/handle`, { action: 'confirm' }), '已入账')) { reload(); badges(); } },
          reject: async (r, reload) => { if (await confirmBox('驳回充值', `驳回 ${r.no}？`, { danger: true, okText: '驳回' })) if (await act(() => POST(`/api/admin/recharges/${r.id}/handle`, { action: 'reject' }), '已驳回')) { reload(); badges(); } },
        },
      });
      else listTable($('#list', el), {
        url: '/api/transactions', empty: '还没有流水', columns: txColumns(true),
        filters: `<select class="input" data-filter="type" aria-label="类型"><option value="">全部类型</option>${Object.entries(TX).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`,
      });
    }
    $('#mode', el).onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; $('#mode .active', el).classList.remove('active'); b.classList.add('active'); show(b.dataset.m); };
    show('rc');
  };

  // ---------- 管理端：咨询 ----------
  views.leads = (el) => {
    el.innerHTML = pageHead('官网咨询', '访客在官网提交的咨询，联系后标记为已处理。') + '<div id="list"></div>';
    listTable($('#list', el), {
      url: '/api/admin/leads', empty: '还没有咨询',
      columns: [
        { label: '时间', render: (r) => fmtTime(r.created_at) },
        { label: '称呼', render: (r) => `${esc(r.name)}<small>${esc(r.company)}</small>` },
        { label: '联系方式', render: (r) => esc(r.contact) },
        { label: '月发货量', render: (r) => esc(r.volume) },
        { label: '内容', render: (r) => `<div style="max-width:360px;white-space:pre-wrap">${esc(r.message)}</div>` },
        { label: '状态', render: (r) => (r.handled ? '<span class="dot mute">已处理</span>' : '<span class="dot warn">待联系</span>') },
        { label: '', cls: 'act', render: (r) => (r.handled ? '' : btn('done', '标记已处理')) },
      ],
      actions: { done: async (r, reload) => { if (await act(() => POST(`/api/admin/leads/${r.id}/handle`), '已标记')) { reload(); badges(); } } },
    });
  };

  // ---------- 管理端：仓库与费率 ----------
  views.config = async (el) => {
    const c = await GET('/api/admin/config');
    const feeLabels = { handling_first: ['出库操作费 · 首件', '€'], handling_add: ['出库操作费 · 续件', '€'], inbound_per_pc: ['入库上架费 / 件', '€'], storage_per_cbm_day: ['仓储费 / m³ · 天', '€'], return_per_pc: ['退货处理费 / 件', '€'], volume_divisor: ['体积重除数', ''] };
    el.innerHTML = pageHead('仓库与费率', '这里的修改会立即影响官网报价和新订单的计费，已创建的订单不受影响。') +
      `<div class="cols-2" style="grid-template-columns:1fr 1fr"><form class="card" id="fees"><div class="card-head"><span class="card-title">标准费率</span></div><div class="card-body"><div class="fgrid">
        ${Object.entries(feeLabels).map(([k, [label, unit]]) => fld(label, inp(k, unit ? (c.fees[k] / 100).toFixed(2) : c.fees[k], `type="number" step="${unit ? '0.01' : '1'}" min="0" required`))).join('')}
        </div><button class="btn btn-primary" style="margin-top:18px">保存费率</button></div></form>
        <form class="card" id="bank"><div class="card-head"><span class="card-title">收款账户</span></div><div class="card-body">${fld('显示在商家“充值”窗口里的收款信息', `<textarea class="input" name="bank" rows="7" maxlength="1000" placeholder="例如：\n户名：XX 供应链有限公司\n开户行：招商银行深圳分行\n账号：…\n付款备注请填写客户代码">${esc(c.bank)}</textarea>`)}<button class="btn btn-primary" style="margin-top:18px">保存</button></div></form></div>
      <div class="card" style="margin-bottom:14px"><div class="card-head"><span class="card-title">仓库</span></div><div class="tbl-wrap" style="padding-bottom:12px"><table><thead><tr><th>代码</th><th>名称</th><th>地址</th><th class="num">面积</th><th>状态</th><th></th></tr></thead><tbody>
        ${c.warehouses.map((w, i) => `<tr><td class="mono">${esc(w.code)}</td><td>${esc(w.name)}</td><td><div class="ell" style="max-width:320px">${esc(w.address)}</div></td><td class="num">${w.area_sqm.toLocaleString('en-US')} m²</td><td>${w.active ? '<span class="dot ok">启用</span>' : '<span class="dot mute">停用</span>'}</td><td class="act"><button class="btn btn-sm btn-ghost" data-wh="${i}">编辑</button></td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><div class="card-head"><span class="card-title">物流渠道</span></div><div class="tbl-wrap" style="padding-bottom:12px"><table><thead><tr><th>代码</th><th>渠道</th><th>承运商</th><th>仓库</th><th class="num">限重</th><th>状态</th><th></th></tr></thead><tbody>
        ${c.channels.map((ch, i) => `<tr><td class="mono">${esc(ch.code)}</td><td>${esc(ch.name)}</td><td>${esc(ch.carrier)}</td><td>${esc(ch.warehouse)}</td><td class="num">${ch.max_weight_kg} kg</td><td>${ch.active ? '<span class="dot ok">启用</span>' : '<span class="dot mute">停用</span>'}</td><td class="act"><button class="btn btn-sm btn-ghost" data-rates="${i}">价格表</button><button class="btn btn-sm btn-ghost" data-ch="${i}">编辑</button></td></tr>`).join('')}</tbody></table></div></div>`;
    const again = () => { loadMeta().then(() => views.config(el)); };
    $('#fees', el).onsubmit = (e) => { e.preventDefault(); act(async () => {
      const f = Object.fromEntries(new FormData(e.target)); const fees = {};
      for (const k of Object.keys(feeLabels)) fees[k] = feeLabels[k][1] ? Math.round(Number(f[k]) * 100) : Number(f[k]);
      await PUT('/api/admin/config', { fees }); await loadMeta();
    }, '费率已保存'); };
    $('#bank', el).onsubmit = (e) => { e.preventDefault(); act(() => PUT('/api/admin/config', { bank: new FormData(e.target).get('bank') }), '收款账户已保存'); };
    el.onclick = (e) => {
      const t = e.target.closest('[data-wh],[data-ch],[data-rates]');
      if (!t) return;
      if (t.dataset.wh) {
        const w = c.warehouses[t.dataset.wh];
        modal({ title: `编辑仓库 · ${w.code}`, wide: true,
          body: `<div class="fgrid">${fld('名称', inp('name', w.name, 'required maxlength="100"'))}${fld('面积 m²', inp('area_sqm', w.area_sqm, 'type="number" min="0"'))}${fld('地址（入库收货地址）', inp('address', w.address, 'maxlength="300"'), 'full')}${fld('官网介绍', `<textarea class="input" name="intro" maxlength="500">${esc(w.intro)}</textarea>`, 'full')}<label class="form-check"><input type="checkbox" name="active" ${w.active ? 'checked' : ''}>启用（停用后官网和下单页不再显示）</label></div>`,
          onSubmit: async (f) => { await PUT('/api/admin/warehouses/' + w.id, { ...f, area_sqm: Number(f.area_sqm) || 0, active: !!f.active }); toast('仓库已更新'); again(); } });
      } else if (t.dataset.ch) {
        const ch = c.channels[t.dataset.ch];
        modal({ title: `编辑渠道 · ${ch.code}`,
          body: `<div class="fgrid">${fld('名称', inp('name', ch.name, 'required maxlength="100"'))}${fld('限重 kg', inp('max_weight_kg', ch.max_weight_kg, 'type="number" step="0.1" min="0.1" required'))}<label class="form-check"><input type="checkbox" name="active" ${ch.active ? 'checked' : ''}>启用</label></div>`,
          onSubmit: async (f) => { await PUT('/api/admin/channels/' + ch.id, { ...f, max_weight_kg: Number(f.max_weight_kg), active: !!f.active }); toast('渠道已更新'); again(); } });
      } else {
        const ch = c.channels[t.dataset.rates];
        act(async () => {
          const { rates } = await GET('/api/admin/channels/' + ch.id);
          modal({ title: `价格表 · ${ch.name}`, wide: true, submitText: '保存价格表',
            body: `<p class="hint" style="margin-top:0">首重价格含第 1 kg，超出部分按续重单价、以 0.5 kg 为单位计费。单位：欧元。</p><table><thead><tr><th>目的国</th><th class="num">首重 €</th><th class="num">续重 € / kg</th><th class="num">最快（天）</th><th class="num">最慢（天）</th></tr></thead><tbody>
              ${rates.map((r) => `<tr data-rate="${r.id}"><td>${esc(S.meta.countries[r.country] || r.country)} <span class="mono">${r.country}</span></td>${[['base', (r.base / 100).toFixed(2), '0.01'], ['per_kg', (r.per_kg / 100).toFixed(2), '0.01'], ['days_min', r.days_min, '1'], ['days_max', r.days_max, '1']].map(([k, v, step]) => `<td class="num"><input class="input" style="width:88px;text-align:right" type="number" step="${step}" min="0" data-k="${k}" value="${v}" data-o="${v}" aria-label="${k}"></td>`).join('')}</tr>`).join('')}</tbody></table>`,
            onSubmit: async (_f, form) => {
              for (const tr of form.querySelectorAll('[data-rate]')) {
                const ins = [...tr.querySelectorAll('input')];
                if (ins.every((i) => i.value === i.dataset.o)) continue;
                await PUT('/api/admin/rates/' + tr.dataset.rate, Object.fromEntries(ins.map((i) => [i.dataset.k, Number(i.value)])));
              }
              toast('价格表已保存');
            } });
        });
      }
    };
  };

  // ================= 外壳 =================
  const NAV = {
    merchant: [
      ['', [['dashboard', '概览', 'dashboard']]],
      ['仓储', [['skus', '商品', 'tag'], ['inbounds', '入库', 'inbound'], ['inventory', '库存', 'layers']]],
      ['发货', [['orders', '出库订单', 'send'], ['returns', '退货', 'undo'], ['quote', '运费试算', 'calculator']]],
      ['账户', [['finance', '财务', 'wallet'], ['settings', '账户设置', 'user']]],
    ],
    admin: [
      ['', [['dashboard', '今日待办', 'dashboard']]],
      ['作业', [['orders', '出库订单', 'send'], ['inbounds', '入库', 'inbound'], ['returns', '退货', 'undo'], ['inventory', '库存', 'layers'], ['skus', '商品', 'tag']]],
      ['客户', [['customers', '客户', 'users'], ['recharges', '充值与流水', 'wallet'], ['leads', '官网咨询', 'mail']]],
      ['系统', [['config', '仓库与费率', 'sliders'], ['quote', '运费试算', 'calculator'], ['settings', '账户设置', 'user']]],
    ],
  };
  function paintNav(current) {
    $('#nav').innerHTML = NAV[S.user.role].map(([group, items]) => (group ? `<div class="nav-group">${group}</div>` : '') + items.map(([key, label, ic]) => `<a class="nav-item ${key === current ? 'active' : ''}" href="#/${key}">${icon(ic, 17)}${label}<span class="nav-badge" data-badge="${key}" hidden></span></a>`).join('')).join('');
    badges();
  }
  let badgeCache = null;
  async function badges(fresh = true) {
    if (!admin()) return;
    try {
      if (fresh || !badgeCache) badgeCache = await GET('/api/dashboard');
      const d = badgeCache;
      const set = (k, n) => { const b = $(`[data-badge="${k}"]`); if (b) { b.hidden = !n; b.textContent = n; } };
      set('orders', d.orders.pending + d.orders.picking); set('inbounds', d.inbound_open); set('returns', d.returns_open); set('recharges', d.recharges_open); set('leads', d.leads_open);
    } catch {}
  }
  function paintUser() {
    $('#uName').textContent = S.user.company || S.user.email;
    $('#uSub').textContent = S.user.email;
    $('#roleName').textContent = admin() ? '仓库管理端' : '商家后台';
    if (!admin()) { $('#balance').hidden = false; $('#balanceNum').textContent = eur(S.user.balance); }
  }
  async function refreshUser() { try { S.user = (await GET('/api/auth/me')).user; paintUser(); const b = $('#bal'); if (b) b.textContent = eur(S.user.balance); } catch {} }
  async function loadMeta() { S.meta = await GET('/api/meta'); }

  let renderSeq = 0;
  async function render() {
    const [path, qs] = (location.hash.slice(2) || 'dashboard').split('?');
    const allowed = NAV[S.user.role].flatMap(([, items]) => items.map((i) => i[0]));
    const key = allowed.includes(path) ? path : 'dashboard';
    paintNav(key);
    $('#shell').classList.remove('open');
    document.querySelectorAll('.modal-overlay').forEach((m) => m.remove());
    const seq = ++renderSeq;
    const el = document.createElement('div');
    el.className = 'view';
    try { await views[key](el, new URLSearchParams(qs || '')); } catch (e) { el.innerHTML = emptyBox(e.message); }
    if (seq !== renderSeq) return;
    $('#content').replaceChildren(el);
    $('#content').scrollTop = 0;
    document.title = `${(NAV[S.user.role].flatMap(([, i]) => i).find((i) => i[0] === key) || [])[1] || '后台'} · 欧陆云仓`;
    if (!admin()) refreshUser();
  }

  async function boot() {
    $('#logo').innerHTML = icon('warehouse', 17);
    $('#avatar').innerHTML = icon('user', 16);
    $('#logoutBtn').innerHTML = icon('logout', 16);
    $('#menuBtn').innerHTML = icon('menu', 18);
    const themeBtn = $('#themeBtn');
    const paintTheme = () => (themeBtn.innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 17));
    paintTheme();
    themeBtn.onclick = () => { toggleTheme(); paintTheme(); };
    $('#menuBtn').onclick = () => $('#shell').classList.add('open');
    $('#scrim').onclick = () => $('#shell').classList.remove('open');
    $('#logoutBtn').onclick = async () => { await POST('/api/auth/logout').catch(() => {}); location.href = '/'; };
    try {
      S.user = (await GET('/api/auth/me')).user;
      await loadMeta();
    } catch { return; }
    paintUser();
    addEventListener('hashchange', render);
    render();
  }
  boot();
})();
