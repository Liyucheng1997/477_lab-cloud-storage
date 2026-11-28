// 官网首页
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (cents) => '€' + (cents / 100).toFixed(2);
  const STATUS = { pending: ['待仓库审核', 'warn'], picking: ['拣货打包中', 'info'], shipped: ['运输中', 'info'], delivered: ['已签收', 'ok'], cancelled: ['已取消', 'mute'] };
  const fmtTime = (iso) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

  async function api(path, body) {
    const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '网络异常，请稍后再试');
    return data;
  }

  fillIcons();
  $('#year').textContent = new Date().getFullYear();
  const themeBtn = $('#themeBtn');
  const paintTheme = () => (themeBtn.innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 18));
  paintTheme();
  themeBtn.onclick = () => { toggleTheme(); paintTheme(); };
  addEventListener('scroll', () => $('#nav').classList.toggle('scrolled', scrollY > 8), { passive: true });

  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
  const watch = (root = document) => root.querySelectorAll('.reveal:not(.in)').forEach((el) => io.observe(el));
  watch();

  // 基础数据
  api('/api/public/meta').then((m) => {
    $('#stWh').textContent = m.stats.warehouses;
    $('#stArea').textContent = m.stats.area.toLocaleString('en-US');
    $('#stCountry').textContent = m.stats.countries;
    $('#stCarrier').textContent = m.stats.carriers;
    $('#whGrid').innerHTML = m.warehouses.map((w) => `
      <div class="card wh reveal">
        <div class="wh-top"><h3>${esc(w.name)}</h3><span class="wh-code">${esc(w.code)}</span></div>
        <p>${esc(w.intro)}</p>
        <div class="wh-meta">${icon('pin', 14)}<span>${esc(w.address)}</span></div>
        <div class="wh-meta">${icon('warehouse', 14)}<span>${w.area_sqm.toLocaleString('en-US')} m²</span></div>
      </div>`).join('');
    watch($('#whGrid'));
    const f = m.fees;
    const rows = [
      ['出库操作费', '拣货、打包、贴单；含标准包材', `${eur(f.handling_first)}<small> / 单首件</small>`],
      ['续件操作费', '同一订单内每多一件', `${eur(f.handling_add)}<small> / 件</small>`],
      ['入库上架费', '卸货、清点、贴标上架', `${eur(f.inbound_per_pc)}<small> / 件</small>`],
      ['仓储费', '按实际占用体积逐日结算', `${eur(f.storage_per_cbm_day)}<small> / m³ · 天</small>`],
      ['退货处理费', '签收、质检、重新上架或销毁', `${eur(f.return_per_pc)}<small> / 件</small>`],
      ['尾程运费', '按渠道与目的国计费，可在右侧试算', '<small>实时报价</small>'],
    ];
    $('#feeList').innerHTML = rows.map((r) => `<div class="fee-row"><div><b>${r[0]}</b><span>${r[1]}</span></div><b>${r[2]}</b></div>`).join('');
    $('#qCountry').innerHTML = Object.entries(m.countries).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    $('#qWh').insertAdjacentHTML('beforeend', m.warehouses.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join(''));
    if (m.demo) $('#demoBtn').hidden = false;
  }).catch(() => {});

  $('#demoBtn').onclick = async () => {
    try { await api('/api/auth/demo', {}); location.href = '/app'; } catch (e) { alert(e.message); }
  };

  // 运费试算
  $('#quoteForm').onsubmit = async (e) => {
    e.preventDefault();
    const out = $('#quoteOut');
    try {
      const r = await api('/api/public/quote', Object.fromEntries(new FormData(e.target)));
      if (!r.options.length) { out.innerHTML = '<p class="quote-note">这个重量和目的国暂时没有可用渠道，请联系客服询价。</p>'; return; }
      out.innerHTML = `<p class="quote-note">实重 ${r.measure.actual} kg，体积重 ${r.measure.volumetric} kg，按 <b>${r.measure.chargeable} kg</b> 计费。价格含运费与出库操作费，不含 VAT。</p>` +
        r.options.slice(0, 6).map((o, i) => `<div class="q-row"><div><b>${esc(o.name)}</b>${i === 0 ? '<span class="q-best">最省</span>' : ''}<small>${esc(o.warehouse)}发出</small></div><span class="days">${o.days} 个工作日</span><span class="amt">${eur(o.total)}</span></div>`).join('');
    } catch (err) { out.innerHTML = `<p class="quote-note" style="color:var(--danger)">${esc(err.message)}</p>`; }
  };

  // 物流查询
  $('#trackForm').onsubmit = async (e) => {
    e.preventDefault();
    const box = $('#trackResult');
    const no = new FormData(e.target).get('no').trim();
    try {
      const r = await api('/api/public/track?no=' + encodeURIComponent(no));
      const [label, cls] = STATUS[r.status] || [r.status, 'mute'];
      box.innerHTML = `<div class="tr-head"><div><b>${esc(r.no)}</b><span>${esc(r.warehouse)} → ${esc(r.destination)} · ${esc(r.channel)}${r.tracking_no && r.tracking_no !== r.no ? ' · 运单号 ' + esc(r.tracking_no) : ''}</span></div><span class="dot ${cls}">${label}</span></div>
        <ul class="timeline">${r.events.map((ev) => `<li><time>${fmtTime(ev.time)}${ev.location ? ' · ' + esc(ev.location) : ''}</time>${esc(ev.description)}</li>`).join('')}</ul>`;
    } catch (err) { box.innerHTML = `<span class="dot bad">${esc(err.message)}</span>`; }
    box.classList.remove('show'); void box.offsetWidth; box.classList.add('show');
  };

  // 咨询表单
  $('#leadForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('#leadMsg');
    try {
      await api('/api/public/leads', Object.fromEntries(new FormData(e.target)));
      e.target.reset();
      msg.className = 'form-msg ok'; msg.textContent = '已收到，顾问会在一个工作日内联系你。';
    } catch (err) { msg.className = 'form-msg err'; msg.textContent = err.message; }
  };
})();
