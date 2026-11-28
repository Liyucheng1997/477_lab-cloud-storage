// 业务逻辑与接口路由
const crypto = require('node:crypto');
const D = require('./db');
const { get, all, run, tx, now, nextNo, COUNTRIES } = D;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };

// ---------- 校验 ----------
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
function need(v, label, max = 200) {
  const s = str(v, max);
  if (!s) bad(`请填写${label}`);
  return s;
}
function int(v, label, min = 0, max = 1e7) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label}应为 ${min}–${max} 之间的整数`);
  return n;
}
function num(v, label, min = 0, max = 1e6) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) bad(`${label}应为 ${min}–${max} 之间的数字`);
  return n;
}
function oneOf(v, list, label) {
  if (!list.includes(v)) bad(`${label}不正确`);
  return v;
}
function paging(query) {
  const size = Math.min(500, Math.max(1, Number(query.size) || 20));
  const page = Math.max(1, Number(query.page) || 1);
  return { size, offset: (page - 1) * size, page };
}
const like = (s) => `%${String(s).replace(/[%_\\]/g, (c) => '\\' + c)}%`;

// ---------- 资金 ----------
// amount：正数入账，负数扣款。force 为真时允许扣成负数（仓储费等到期费用）
function charge(userId, type, amount, refNo, note, force = false) {
  const u = get('SELECT balance, credit_limit FROM users WHERE id = ?', userId);
  const after = u.balance + amount;
  if (amount < 0 && !force && after + u.credit_limit < 0) {
    bad(`账户余额不足：本次需扣 €${(-amount / 100).toFixed(2)}，当前余额 €${(u.balance / 100).toFixed(2)}，请先充值`, 402);
  }
  run('UPDATE users SET balance = ? WHERE id = ?', after, userId);
  run('INSERT INTO transactions(user_id,type,amount,balance_after,ref_no,note,created_at) VALUES(?,?,?,?,?,?,?)', userId, type, amount, after, refNo || '', note || '', now());
  return after;
}

// ---------- 库存 ----------
function stockRow(warehouseId, skuId) {
  let r = get('SELECT * FROM inventory WHERE warehouse_id = ? AND sku_id = ?', warehouseId, skuId);
  if (!r) {
    run('INSERT INTO inventory(warehouse_id, sku_id) VALUES(?, ?)', warehouseId, skuId);
    r = get('SELECT * FROM inventory WHERE warehouse_id = ? AND sku_id = ?', warehouseId, skuId);
  }
  return r;
}
function stockLog(warehouseId, skuId, userId, change, type, refNo, note) {
  run('INSERT INTO inventory_logs(warehouse_id,sku_id,user_id,change,type,ref_no,note,created_at) VALUES(?,?,?,?,?,?,?,?)', warehouseId, skuId, userId, change, type, refNo || '', note || '', now());
}

// ---------- 运费 ----------
// items: [{ weight_kg, length_cm, width_cm, height_cm, qty }]
function measure(items) {
  const f = D.fees();
  let actual = 0, volumeCm3 = 0, pcs = 0;
  for (const it of items) {
    actual += it.weight_kg * it.qty;
    volumeCm3 += it.length_cm * it.width_cm * it.height_cm * it.qty;
    pcs += it.qty;
  }
  const volumetric = volumeCm3 / f.volume_divisor;
  const chargeable = Math.max(0.5, Math.ceil(Math.max(actual, volumetric) * 2) / 2);
  const handling = pcs > 0 ? f.handling_first + f.handling_add * (pcs - 1) : 0;
  return { actual: Math.round(actual * 1000) / 1000, volumetric: Math.round(volumetric * 1000) / 1000, chargeable, pcs, handling };
}
function shippingOptions(warehouseId, country, m) {
  const rows = all(`SELECT c.id, c.code, c.name, c.carrier, c.max_weight_kg, r.base, r.per_kg, r.days_min, r.days_max
    FROM channels c JOIN channel_rates r ON r.channel_id = c.id
    WHERE c.warehouse_id = ? AND c.active = 1 AND r.country = ?`, warehouseId, country);
  return rows.filter((r) => m.actual <= r.max_weight_kg).map((r) => {
    const shipping = r.base + Math.round(r.per_kg * Math.max(0, m.chargeable - 1));
    return { channel_id: r.id, code: r.code, name: r.name, carrier: r.carrier, days: r.days_min === r.days_max ? `${r.days_min}` : `${r.days_min}–${r.days_max}`, shipping, handling: m.handling, total: shipping + m.handling };
  }).sort((a, b) => a.total - b.total);
}

// ---------- 订单 ----------
function addEvent(orderId, description, location = '') {
  run('INSERT INTO order_events(order_id, time, location, description) VALUES(?,?,?,?)', orderId, now(), location, description);
}

function createOrder(userId, b) {
  return tx(() => {
    const wh = get('SELECT * FROM warehouses WHERE id = ? AND active = 1', Number(b.warehouse_id)) || bad('请选择发货仓库');
    const country = oneOf(str(b.r_country, 2).toUpperCase(), Object.keys(COUNTRIES), '收货国家');
    if (!Array.isArray(b.items) || !b.items.length) bad('请至少添加一件商品');
    if (b.items.length > 50) bad('单个订单最多 50 种商品');
    const merged = new Map();
    for (const it of b.items) {
      const id = Number(it.sku_id);
      merged.set(id, (merged.get(id) || 0) + int(it.qty, '数量', 1, 9999));
    }
    const lines = [];
    for (const [skuId, qty] of merged) {
      const sku = get('SELECT * FROM skus WHERE id = ? AND user_id = ?', skuId, userId) || bad('商品不存在');
      const inv = stockRow(wh.id, sku.id);
      if (inv.available < qty) bad(`${sku.sku} 在${wh.name}的可用库存不足（可用 ${inv.available}，需要 ${qty}）`);
      lines.push({ ...sku, qty });
    }
    const m = measure(lines);
    const opt = shippingOptions(wh.id, country, m).find((o) => o.channel_id === Number(b.channel_id))
      || bad('所选渠道不支持该目的国或已超出限重，请重新选择');
    const no = nextNo('YC');
    const info = run(`INSERT INTO orders(no,user_id,warehouse_id,channel_id,platform,platform_order_no,r_name,r_phone,r_email,r_country,r_state,r_city,r_zip,r_address,weight_kg,shipping_fee,handling_fee,total_fee,note,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      no, userId, wh.id, opt.channel_id, str(b.platform, 40), str(b.platform_order_no, 80),
      need(b.r_name, '收件人'), str(b.r_phone, 40), str(b.r_email, 120), country, str(b.r_state, 80),
      need(b.r_city, '城市', 80), need(b.r_zip, '邮编', 20), need(b.r_address, '详细地址', 300),
      m.chargeable, opt.shipping, opt.handling, opt.total, str(b.note, 500), now());
    const orderId = Number(info.lastInsertRowid);
    for (const l of lines) {
      run('INSERT INTO order_items(order_id, sku_id, qty) VALUES(?,?,?)', orderId, l.id, l.qty);
      run('UPDATE inventory SET available = available - ?, reserved = reserved + ? WHERE warehouse_id = ? AND sku_id = ?', l.qty, l.qty, wh.id, l.id);
    }
    charge(userId, 'outbound_fee', -opt.total, no, `出库订单 ${no}：运费 + 操作费`);
    addEvent(orderId, '订单已创建，等待仓库审核', wh.city);
    return { id: orderId, no, total_fee: opt.total };
  });
}

function cancelOrder(order, by) {
  tx(() => {
    if (!['pending', 'picking'].includes(order.status)) bad('订单已发货，无法取消');
    for (const it of all('SELECT * FROM order_items WHERE order_id = ?', order.id)) {
      run('UPDATE inventory SET available = available + ?, reserved = reserved - ? WHERE warehouse_id = ? AND sku_id = ?', it.qty, it.qty, order.warehouse_id, it.sku_id);
    }
    run("UPDATE orders SET status = 'cancelled' WHERE id = ?", order.id);
    if (order.total_fee > 0) charge(order.user_id, 'refund', order.total_fee, order.no, `订单 ${order.no} 取消，费用退回`);
    addEvent(order.id, by === 'admin' ? '订单已由仓库取消，费用已退回' : '订单已取消，费用已退回');
  });
}

function orderDetail(order) {
  order.items = all(`SELECT oi.qty, s.sku, s.name, s.weight_kg FROM order_items oi JOIN skus s ON s.id = oi.sku_id WHERE oi.order_id = ?`, order.id);
  order.events = all('SELECT time, location, description FROM order_events WHERE order_id = ? ORDER BY id DESC', order.id);
  return order;
}

// ---------- 仓储费：按天结算 ----------
function runStorageBilling() {
  const today = new Date().toISOString().slice(0, 10);
  const last = D.getSetting('storage_billed_date', '');
  if (!last) return D.setSetting('storage_billed_date', today);
  if (last >= today) return;
  const days = Math.min(31, Math.round((Date.parse(today) - Date.parse(last)) / 86400000));
  const rate = D.fees().storage_per_cbm_day;
  tx(() => {
    const rows = all(`SELECT s.user_id, SUM((i.available + i.reserved) * s.length_cm * s.width_cm * s.height_cm) / 1000000.0 AS cbm
      FROM inventory i JOIN skus s ON s.id = i.sku_id GROUP BY s.user_id HAVING cbm > 0`);
    for (const r of rows) {
      const fee = Math.round(r.cbm * rate * days);
      if (fee > 0) charge(r.user_id, 'storage_fee', -fee, today, `仓储费 ${days} 天 × ${r.cbm.toFixed(3)} m³`, true);
    }
    D.setSetting('storage_billed_date', today);
  });
}

// ---------- 会话 ----------
const SESSION_MS = 7 * 86400000;
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token, user_id, expires_at) VALUES(?,?,?)', token, userId, Date.now() + SESSION_MS);
  return token;
}
function userByToken(token) {
  if (!token) return null;
  const s = get('SELECT * FROM sessions WHERE token = ?', token);
  if (!s || s.expires_at < Date.now()) return null;
  const u = get('SELECT * FROM users WHERE id = ?', s.user_id);
  return u && u.status === 'active' ? u : null;
}
const publicUser = (u) => ({ id: u.id, email: u.email, role: u.role, customer_code: u.customer_code, company: u.company, contact: u.contact, phone: u.phone, wechat: u.wechat, balance: u.balance, credit_limit: u.credit_limit });

const attempts = new Map();
function throttle(key, limit = 10, windowMs = 600000) {
  const t = Date.now();
  const list = (attempts.get(key) || []).filter((x) => t - x < windowMs);
  if (list.length >= limit) bad('尝试次数过多，请 10 分钟后再试', 429);
  list.push(t);
  attempts.set(key, list);
}

// ---------- 路由 ----------
const routes = [];
// role：null 公开，'user' 任意登录用户，'merchant' 商家，'admin' 管理员
function route(method, path, role, handler) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '(\\d+)'; }) + '$');
  routes.push({ method, re, keys, role, handler });
}
const isAdmin = (u) => u.role === 'admin';

// --- 账户 ---
route('POST', '/api/auth/register', null, ({ body, ip }) => {
  throttle('reg:' + ip, 5);
  const email = need(body.email, '邮箱', 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('邮箱格式不正确');
  const password = String(body.password || '');
  if (password.length < 8) bad('密码至少 8 位');
  const company = need(body.company, '公司名称');
  const contact = need(body.contact, '联系人', 60);
  const phone = need(body.phone, '手机号', 40);
  if (get('SELECT id FROM users WHERE email = ?', email)) bad('该邮箱已注册，请直接登录');
  const { hash, salt } = D.hashPassword(password);
  const id = tx(() => {
    const uid = Number(run("INSERT INTO users(email,password_hash,salt,role,company,contact,phone,wechat,created_at) VALUES(?,?,?,'merchant',?,?,?,?,?)", email, hash, salt, company, contact, phone, str(body.wechat, 60), now()).lastInsertRowid);
    run('UPDATE users SET customer_code = ? WHERE id = ?', 'C' + (10000 + uid), uid);
    return uid;
  });
  return { user: publicUser(get('SELECT * FROM users WHERE id = ?', id)), _session: createSession(id) };
});
route('POST', '/api/auth/login', null, ({ body, ip }) => {
  throttle('login:' + ip);
  const u = get('SELECT * FROM users WHERE email = ?', str(body.email, 120).toLowerCase());
  if (!u || !D.verifyPassword(String(body.password || ''), u.salt, u.password_hash)) bad('邮箱或密码不正确', 401);
  if (u.status !== 'active') bad('账户已停用，请联系客服', 403);
  return { user: publicUser(u), _session: createSession(u.id) };
});
route('POST', '/api/auth/demo', null, ({ ip }) => {
  throttle('demo:' + ip, 30);
  const u = get("SELECT * FROM users WHERE email = 'demo@yuncang.local' AND status = 'active'");
  if (!u || process.env.DEMO === '0') bad('演示账号未开启', 404);
  return { user: publicUser(u), _session: createSession(u.id) };
});
route('POST', '/api/auth/logout', null, ({ token }) => {
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  return { _session: '' };
});
route('GET', '/api/auth/me', 'user', ({ user }) => ({ user: publicUser(user) }));
route('PUT', '/api/profile', 'user', ({ user, body }) => {
  run('UPDATE users SET company = ?, contact = ?, phone = ?, wechat = ? WHERE id = ?', need(body.company, '公司名称'), need(body.contact, '联系人', 60), str(body.phone, 40), str(body.wechat, 60), user.id);
  return { user: publicUser(get('SELECT * FROM users WHERE id = ?', user.id)) };
});
route('POST', '/api/profile/password', 'user', ({ user, body, token }) => {
  if (user.email === 'demo@yuncang.local') bad('演示账号不能修改密码');
  if (!D.verifyPassword(String(body.old_password || ''), user.salt, user.password_hash)) bad('原密码不正确');
  if (String(body.new_password || '').length < 8) bad('新密码至少 8 位');
  const { hash, salt } = D.hashPassword(String(body.new_password));
  run('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?', hash, salt, user.id);
  run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', user.id, token);
  return { ok: true };
});

// --- 公开信息 ---
route('GET', '/api/public/meta', null, () => {
  const warehouses = all('SELECT id, code, name, country, city, address, area_sqm, intro FROM warehouses WHERE active = 1 ORDER BY id');
  const f = D.fees();
  return {
    warehouses, countries: COUNTRIES, fees: f,
    stats: {
      warehouses: warehouses.length,
      area: warehouses.reduce((s, w) => s + w.area_sqm, 0),
      countries: get('SELECT COUNT(DISTINCT r.country) c FROM channel_rates r JOIN channels c ON c.id = r.channel_id WHERE c.active = 1').c,
      carriers: get('SELECT COUNT(DISTINCT carrier) c FROM channels WHERE active = 1').c,
    },
    demo: process.env.DEMO !== '0',
  };
});
route('POST', '/api/public/quote', null, ({ body }) => {
  const country = oneOf(str(body.country, 2).toUpperCase(), Object.keys(COUNTRIES), '目的国');
  const item = {
    weight_kg: num(body.weight_kg, '重量', 0.01, 70), length_cm: num(body.length_cm || 0, '长', 0, 300),
    width_cm: num(body.width_cm || 0, '宽', 0, 300), height_cm: num(body.height_cm || 0, '高', 0, 300), qty: int(body.qty || 1, '件数', 1, 999),
  };
  const m = measure([item]);
  const whs = body.warehouse_id ? all('SELECT * FROM warehouses WHERE id = ? AND active = 1', Number(body.warehouse_id)) : all('SELECT * FROM warehouses WHERE active = 1');
  const options = [];
  for (const w of whs) for (const o of shippingOptions(w.id, country, m)) options.push({ ...o, warehouse: w.name, warehouse_id: w.id });
  options.sort((a, b) => a.total - b.total);
  return { measure: m, options };
});
route('GET', '/api/public/track', null, ({ query, ip }) => {
  throttle('track:' + ip, 60);
  const no = str(query.no, 80);
  if (!no) bad('请输入订单号或运单号');
  const o = get(`SELECT o.*, c.name channel, c.carrier, w.name warehouse FROM orders o JOIN channels c ON c.id = o.channel_id JOIN warehouses w ON w.id = o.warehouse_id
    WHERE o.no = ? OR (o.tracking_no <> '' AND o.tracking_no = ?) LIMIT 1`, no, no);
  if (!o) bad('没有查到这个单号，请核对后再试', 404);
  return {
    no: o.no, tracking_no: o.tracking_no, status: o.status, channel: o.channel, carrier: o.carrier, warehouse: o.warehouse,
    destination: `${COUNTRIES[o.r_country] || o.r_country} ${o.r_city}`, created_at: o.created_at,
    events: all('SELECT time, location, description FROM order_events WHERE order_id = ? ORDER BY id DESC', o.id),
  };
});
route('POST', '/api/public/leads', null, ({ body, ip }) => {
  throttle('lead:' + ip, 5);
  run('INSERT INTO leads(name, company, contact, volume, message, created_at) VALUES(?,?,?,?,?,?)', need(body.name, '称呼', 60), str(body.company), need(body.contact, '联系方式', 120), str(body.volume, 60), str(body.message, 1000), now());
  return { ok: true };
});

// --- 基础数据（登录后） ---
route('GET', '/api/meta', 'user', () => ({
  warehouses: all('SELECT id, code, name, country, city, address, active FROM warehouses ORDER BY id'),
  channels: all('SELECT id, code, name, carrier, warehouse_id, max_weight_kg, active FROM channels ORDER BY id'),
  countries: COUNTRIES, fees: D.fees(),
}));

// --- 概览 ---
route('GET', '/api/dashboard', 'user', ({ user }) => {
  const admin = isAdmin(user);
  const w = admin ? '' : 'AND user_id = ' + user.id;
  const count = (sql) => get(sql).c;
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const trendRows = all(`SELECT substr(created_at, 1, 10) d, COUNT(*) c FROM orders WHERE status <> 'cancelled' ${w} AND created_at >= ? GROUP BY d`, days[0]);
  const trendMap = Object.fromEntries(trendRows.map((r) => [r.d, r.c]));
  const out = {
    orders: Object.fromEntries(['pending', 'picking', 'shipped', 'delivered'].map((s) => [s, count(`SELECT COUNT(*) c FROM orders WHERE status = '${s}' ${w}`)])),
    inbound_open: count(`SELECT COUNT(*) c FROM inbounds WHERE status IN ('pending','shipped','arrived') ${w}`),
    returns_open: count(`SELECT COUNT(*) c FROM returns WHERE status = 'pending' ${w}`),
    trend: days.map((d) => ({ date: d, count: trendMap[d] || 0 })),
    by_country: all(`SELECT r_country country, COUNT(*) c FROM orders WHERE status <> 'cancelled' ${w} GROUP BY r_country ORDER BY c DESC LIMIT 6`).map((r) => ({ country: COUNTRIES[r.country] || r.country, count: r.c })),
    recent: all(`SELECT o.id, o.no, o.status, o.r_country, o.r_name, o.total_fee, o.created_at, u.company FROM orders o JOIN users u ON u.id = o.user_id WHERE 1=1 ${w.replace('user_id', 'o.user_id')} ORDER BY o.id DESC LIMIT 6`),
  };
  if (admin) {
    out.customers = count("SELECT COUNT(*) c FROM users WHERE role = 'merchant'");
    out.recharges_open = count("SELECT COUNT(*) c FROM recharges WHERE status = 'pending'");
    out.leads_open = count('SELECT COUNT(*) c FROM leads WHERE handled = 0');
    out.stock_pcs = get('SELECT COALESCE(SUM(available + reserved), 0) c FROM inventory').c;
  } else {
    out.balance = user.balance;
    out.sku_count = count('SELECT COUNT(*) c FROM skus WHERE user_id = ' + user.id);
    out.stock_pcs = get('SELECT COALESCE(SUM(i.available + i.reserved), 0) c FROM inventory i JOIN skus s ON s.id = i.sku_id WHERE s.user_id = ?', user.id).c;
    out.low_stock = all(`SELECT s.sku, s.name, w.name warehouse, i.available FROM inventory i JOIN skus s ON s.id = i.sku_id JOIN warehouses w ON w.id = i.warehouse_id
      WHERE s.user_id = ? AND i.available < 20 ORDER BY i.available LIMIT 5`, user.id);
  }
  return out;
});

// --- 商品 ---
function skuFields(b) {
  return [
    need(b.name, '商品名称'), str(b.name_en), str(b.barcode, 40), str(b.category, 40),
    num(b.weight_kg, '重量', 0.001, 70), num(b.length_cm, '长', 0.1, 300), num(b.width_cm, '宽', 0.1, 300), num(b.height_cm, '高', 0.1, 300),
    num(b.declared_value || 0, '申报价值', 0, 100000), str(b.hs_code, 20), b.battery ? 1 : 0,
  ];
}
route('GET', '/api/skus', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('s.user_id = ?'); p.push(user.id); }
  if (query.q) { cond.push("(s.sku LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\' OR s.barcode LIKE ? ESCAPE '\\')"); p.push(like(query.q), like(query.q), like(query.q)); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  return {
    total: get(`SELECT COUNT(*) c FROM skus s ${where}`, ...p).c,
    rows: all(`SELECT s.*, u.company, u.customer_code, (SELECT COALESCE(SUM(available + reserved), 0) FROM inventory WHERE sku_id = s.id) stock
      FROM skus s JOIN users u ON u.id = s.user_id ${where} ORDER BY s.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
route('POST', '/api/skus', 'merchant', ({ user, body }) => {
  const sku = need(body.sku, 'SKU 编码', 60);
  if (!/^[\w.\-]+$/.test(sku)) bad('SKU 编码只能用字母、数字、横线、下划线和点');
  if (get('SELECT id FROM skus WHERE user_id = ? AND sku = ?', user.id, sku)) bad('这个 SKU 编码已存在');
  const info = run('INSERT INTO skus(user_id,sku,name,name_en,barcode,category,weight_kg,length_cm,width_cm,height_cm,declared_value,hs_code,battery,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', user.id, sku, ...skuFields(body), now());
  return { id: Number(info.lastInsertRowid) };
});
route('PUT', '/api/skus/:id', 'merchant', ({ user, body, params }) => {
  if (!get('SELECT id FROM skus WHERE id = ? AND user_id = ?', params.id, user.id)) bad('商品不存在', 404);
  run('UPDATE skus SET name=?,name_en=?,barcode=?,category=?,weight_kg=?,length_cm=?,width_cm=?,height_cm=?,declared_value=?,hs_code=?,battery=? WHERE id = ?', ...skuFields(body), params.id);
  return { ok: true };
});
route('DELETE', '/api/skus/:id', 'merchant', ({ user, params }) => {
  if (!get('SELECT id FROM skus WHERE id = ? AND user_id = ?', params.id, user.id)) bad('商品不存在', 404);
  const used = get('SELECT (SELECT COUNT(*) FROM inbound_items WHERE sku_id = ?1) + (SELECT COUNT(*) FROM order_items WHERE sku_id = ?1) + (SELECT COUNT(*) FROM return_items WHERE sku_id = ?1) + (SELECT COUNT(*) FROM inventory WHERE sku_id = ?1 AND available + reserved > 0) c', params.id).c;
  if (used) bad('该商品已有库存或单据记录，不能删除');
  run('DELETE FROM inventory WHERE sku_id = ?', params.id);
  run('DELETE FROM skus WHERE id = ?', params.id);
  return { ok: true };
});

// --- 库存 ---
route('GET', '/api/inventory', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = ['(i.available + i.reserved) >= 0'], p = [];
  if (!isAdmin(user)) { cond.push('s.user_id = ?'); p.push(user.id); }
  if (query.warehouse_id) { cond.push('i.warehouse_id = ?'); p.push(Number(query.warehouse_id)); }
  if (query.q) { cond.push("(s.sku LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')"); p.push(like(query.q), like(query.q)); }
  const where = 'WHERE ' + cond.join(' AND ');
  const from = 'FROM inventory i JOIN skus s ON s.id = i.sku_id JOIN warehouses w ON w.id = i.warehouse_id JOIN users u ON u.id = s.user_id';
  return {
    total: get(`SELECT COUNT(*) c ${from} ${where}`, ...p).c,
    rows: all(`SELECT i.id, i.warehouse_id, i.sku_id, i.available, i.reserved, s.sku, s.name, s.length_cm * s.width_cm * s.height_cm / 1000000.0 * (i.available + i.reserved) cbm,
      w.name warehouse, u.company, u.customer_code,
      (SELECT COALESCE(SUM(ii.qty - ii.received_qty), 0) FROM inbound_items ii JOIN inbounds ib ON ib.id = ii.inbound_id WHERE ii.sku_id = i.sku_id AND ib.warehouse_id = i.warehouse_id AND ib.status IN ('pending','shipped','arrived')) incoming
      ${from} ${where} ORDER BY w.id, s.sku LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
route('GET', '/api/inventory/logs', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('l.user_id = ?'); p.push(user.id); }
  if (query.q) { cond.push("(s.sku LIKE ? ESCAPE '\\' OR l.ref_no LIKE ? ESCAPE '\\')"); p.push(like(query.q), like(query.q)); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const from = 'FROM inventory_logs l JOIN skus s ON s.id = l.sku_id JOIN warehouses w ON w.id = l.warehouse_id';
  return {
    total: get(`SELECT COUNT(*) c ${from} ${where}`, ...p).c,
    rows: all(`SELECT l.*, s.sku, s.name, w.name warehouse ${from} ${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
route('POST', '/api/admin/inventory/adjust', 'admin', ({ body }) => tx(() => {
  const inv = get('SELECT i.*, s.user_id FROM inventory i JOIN skus s ON s.id = i.sku_id WHERE i.id = ?', Number(body.id)) || bad('库存记录不存在', 404);
  const change = int(body.change, '调整数量', -1e6, 1e6);
  if (!change) bad('调整数量不能为 0');
  if (inv.available + change < 0) bad('调整后可用库存不能小于 0');
  run('UPDATE inventory SET available = available + ? WHERE id = ?', change, inv.id);
  stockLog(inv.warehouse_id, inv.sku_id, inv.user_id, change, 'adjust', '', need(body.note, '调整原因'));
  return { ok: true };
}));

// --- 入库 ---
const SHIP_METHODS = ['海运', '空运', '铁路', '卡航', '快递'];
route('GET', '/api/inbounds', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('b.user_id = ?'); p.push(user.id); }
  if (query.status) { cond.push('b.status = ?'); p.push(query.status); }
  if (query.q) { cond.push("(b.no LIKE ? ESCAPE '\\' OR b.tracking_no LIKE ? ESCAPE '\\')"); p.push(like(query.q), like(query.q)); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  return {
    total: get(`SELECT COUNT(*) c FROM inbounds b ${where}`, ...p).c,
    rows: all(`SELECT b.*, w.name warehouse, u.company, u.customer_code,
      (SELECT COUNT(*) FROM inbound_items WHERE inbound_id = b.id) sku_count,
      (SELECT COALESCE(SUM(qty), 0) FROM inbound_items WHERE inbound_id = b.id) qty,
      (SELECT COALESCE(SUM(received_qty), 0) FROM inbound_items WHERE inbound_id = b.id) received_qty
      FROM inbounds b JOIN warehouses w ON w.id = b.warehouse_id JOIN users u ON u.id = b.user_id ${where} ORDER BY b.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
function findInbound(user, id) {
  const b = get('SELECT b.*, w.name warehouse, w.address warehouse_address, u.company, u.customer_code FROM inbounds b JOIN warehouses w ON w.id = b.warehouse_id JOIN users u ON u.id = b.user_id WHERE b.id = ?', id);
  if (!b || (!isAdmin(user) && b.user_id !== user.id)) bad('入库单不存在', 404);
  return b;
}
route('GET', '/api/inbounds/:id', 'user', ({ user, params }) => {
  const b = findInbound(user, params.id);
  b.items = all('SELECT ii.id, ii.sku_id, ii.qty, ii.received_qty, s.sku, s.name FROM inbound_items ii JOIN skus s ON s.id = ii.sku_id WHERE ii.inbound_id = ?', b.id);
  return b;
});
route('POST', '/api/inbounds', 'merchant', ({ user, body }) => tx(() => {
  const wh = get('SELECT id FROM warehouses WHERE id = ? AND active = 1', Number(body.warehouse_id)) || bad('请选择目的仓库');
  if (!Array.isArray(body.items) || !body.items.length) bad('请至少添加一件商品');
  const no = nextNo('RK');
  const id = Number(run('INSERT INTO inbounds(no,user_id,warehouse_id,ship_method,tracking_no,cartons,eta,status,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    no, user.id, wh.id, oneOf(body.ship_method, SHIP_METHODS, '头程方式'), str(body.tracking_no, 80), int(body.cartons || 0, '箱数', 0, 99999), str(body.eta, 10),
    str(body.tracking_no) ? 'shipped' : 'pending', str(body.note, 500), now()).lastInsertRowid);
  const seen = new Set();
  for (const it of body.items) {
    const sku = get('SELECT id FROM skus WHERE id = ? AND user_id = ?', Number(it.sku_id), user.id) || bad('商品不存在');
    if (seen.has(sku.id)) bad('同一商品请合并成一行');
    seen.add(sku.id);
    run('INSERT INTO inbound_items(inbound_id, sku_id, qty) VALUES(?,?,?)', id, sku.id, int(it.qty, '数量', 1, 1e6));
  }
  return { id, no };
}));
route('POST', '/api/inbounds/:id/ship', 'merchant', ({ user, body, params }) => {
  const b = findInbound(user, params.id);
  if (!['pending', 'shipped'].includes(b.status)) bad('当前状态不能修改发货信息');
  run("UPDATE inbounds SET status = 'shipped', tracking_no = ?, eta = ? WHERE id = ?", need(body.tracking_no, '头程单号 / 柜号', 80), str(body.eta, 10), b.id);
  return { ok: true };
});
route('POST', '/api/inbounds/:id/cancel', 'merchant', ({ user, params }) => {
  const b = findInbound(user, params.id);
  if (b.status !== 'pending') bad('货物已发出，不能取消，请联系仓库');
  run("UPDATE inbounds SET status = 'cancelled' WHERE id = ?", b.id);
  return { ok: true };
});
route('POST', '/api/admin/inbounds/:id/arrive', 'admin', ({ user, params }) => {
  const b = findInbound(user, params.id);
  if (!['pending', 'shipped'].includes(b.status)) bad('当前状态不能签收');
  run("UPDATE inbounds SET status = 'arrived' WHERE id = ?", b.id);
  return { ok: true };
});
route('POST', '/api/admin/inbounds/:id/receive', 'admin', ({ user, body, params }) => tx(() => {
  const b = findInbound(user, params.id);
  if (!['pending', 'shipped', 'arrived'].includes(b.status)) bad('该入库单已处理');
  const items = all('SELECT * FROM inbound_items WHERE inbound_id = ?', b.id);
  const input = new Map((body.items || []).map((x) => [Number(x.id), x.received_qty]));
  let total = 0;
  for (const it of items) {
    const n = int(input.has(it.id) ? input.get(it.id) : it.qty, '实收数量', 0, 1e6);
    run('UPDATE inbound_items SET received_qty = ? WHERE id = ?', n, it.id);
    if (n > 0) {
      stockRow(b.warehouse_id, it.sku_id);
      run('UPDATE inventory SET available = available + ? WHERE warehouse_id = ? AND sku_id = ?', n, b.warehouse_id, it.sku_id);
      stockLog(b.warehouse_id, it.sku_id, b.user_id, n, 'inbound', b.no, n === it.qty ? '入库上架' : `入库上架（预报 ${it.qty}，实收 ${n}）`);
    }
    total += n;
  }
  const fee = total * D.fees().inbound_per_pc;
  run("UPDATE inbounds SET status = 'done', received_at = ?, fee = ? WHERE id = ?", now(), fee, b.id);
  if (fee > 0) charge(b.user_id, 'inbound_fee', -fee, b.no, `入库上架费 ${total} 件`, true);
  return { ok: true, received: total, fee };
}));

// --- 出库订单 ---
route('POST', '/api/orders/quote', 'merchant', ({ user, body }) => {
  const country = oneOf(str(body.r_country, 2).toUpperCase(), Object.keys(COUNTRIES), '收货国家');
  const lines = (body.items || []).filter((x) => x.sku_id && Number(x.qty) > 0).map((x) => {
    const sku = get('SELECT * FROM skus WHERE id = ? AND user_id = ?', Number(x.sku_id), user.id) || bad('商品不存在');
    return { ...sku, qty: int(x.qty, '数量', 1, 9999) };
  });
  if (!lines.length) return { measure: null, options: [] };
  const m = measure(lines);
  return { measure: m, options: shippingOptions(Number(body.warehouse_id), country, m) };
});
route('GET', '/api/orders', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('o.user_id = ?'); p.push(user.id); }
  if (query.status) { cond.push('o.status = ?'); p.push(query.status); }
  if (query.warehouse_id) { cond.push('o.warehouse_id = ?'); p.push(Number(query.warehouse_id)); }
  if (query.q) {
    cond.push("(o.no LIKE ? ESCAPE '\\' OR o.platform_order_no LIKE ? ESCAPE '\\' OR o.tracking_no LIKE ? ESCAPE '\\' OR o.r_name LIKE ? ESCAPE '\\')");
    p.push(like(query.q), like(query.q), like(query.q), like(query.q));
  }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const counts = Object.fromEntries(all(`SELECT status, COUNT(*) c FROM orders o ${isAdmin(user) ? '' : 'WHERE o.user_id = ' + user.id} GROUP BY status`).map((r) => [r.status, r.c]));
  return {
    total: get(`SELECT COUNT(*) c FROM orders o ${where}`, ...p).c, counts,
    rows: all(`SELECT o.*, w.name warehouse, c.name channel, c.carrier, u.company, u.customer_code,
      (SELECT COALESCE(SUM(qty), 0) FROM order_items WHERE order_id = o.id) qty,
      (SELECT group_concat(s.sku || ' ×' || oi.qty, '，') FROM order_items oi JOIN skus s ON s.id = oi.sku_id WHERE oi.order_id = o.id) summary
      FROM orders o JOIN warehouses w ON w.id = o.warehouse_id JOIN channels c ON c.id = o.channel_id JOIN users u ON u.id = o.user_id
      ${where} ORDER BY o.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
function findOrder(user, id) {
  const o = get(`SELECT o.*, w.name warehouse, w.city warehouse_city, c.name channel, c.carrier, u.company, u.customer_code
    FROM orders o JOIN warehouses w ON w.id = o.warehouse_id JOIN channels c ON c.id = o.channel_id JOIN users u ON u.id = o.user_id WHERE o.id = ?`, id);
  if (!o || (!isAdmin(user) && o.user_id !== user.id)) bad('订单不存在', 404);
  return o;
}
route('GET', '/api/orders/:id', 'user', ({ user, params }) => orderDetail(findOrder(user, params.id)));
route('POST', '/api/orders', 'merchant', ({ user, body }) => createOrder(user.id, body));
route('POST', '/api/orders/import', 'merchant', ({ user, body }) => {
  if (!Array.isArray(body.orders) || !body.orders.length) bad('没有可导入的订单');
  if (body.orders.length > 500) bad('一次最多导入 500 单');
  const results = [];
  for (const o of body.orders) {
    try {
      const wh = get('SELECT id FROM warehouses WHERE code = ?', str(o.warehouse_code, 20).toUpperCase()) || bad(`仓库代码 ${o.warehouse_code || '（空）'} 不存在`);
      const ch = get('SELECT id FROM channels WHERE code = ? AND warehouse_id = ?', str(o.channel_code, 30).toUpperCase(), wh.id) || bad(`渠道代码 ${o.channel_code || '（空）'} 不存在或不属于该仓库`);
      const items = (o.items || []).map((it) => {
        const s = get('SELECT id FROM skus WHERE user_id = ? AND sku = ?', user.id, str(it.sku, 60)) || bad(`SKU ${it.sku} 不存在`);
        return { sku_id: s.id, qty: it.qty };
      });
      const r = createOrder(user.id, { ...o, warehouse_id: wh.id, channel_id: ch.id, items });
      results.push({ ref: o.platform_order_no, ok: true, no: r.no });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      results.push({ ref: o.platform_order_no, ok: false, error: e.message });
    }
  }
  return { results, success: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
});
route('POST', '/api/orders/:id/cancel', 'user', ({ user, params }) => {
  const o = findOrder(user, params.id);
  if (!isAdmin(user) && o.status !== 'pending') bad('仓库已开始处理，如需取消请联系客服');
  cancelOrder(o, user.role);
  return { ok: true };
});
route('POST', '/api/admin/orders/:id/approve', 'admin', ({ user, params }) => {
  const o = findOrder(user, params.id);
  if (o.status !== 'pending') bad('订单不是待审核状态');
  run("UPDATE orders SET status = 'picking' WHERE id = ?", o.id);
  addEvent(o.id, '仓库已接单，正在拣货打包', o.warehouse_city);
  return { ok: true };
});
route('POST', '/api/admin/orders/:id/ship', 'admin', ({ user, body, params }) => tx(() => {
  const o = findOrder(user, params.id);
  if (!['pending', 'picking'].includes(o.status)) bad('订单当前状态不能发货');
  const tracking = str(body.tracking_no, 80) || o.no;
  for (const it of all('SELECT * FROM order_items WHERE order_id = ?', o.id)) {
    run('UPDATE inventory SET reserved = reserved - ? WHERE warehouse_id = ? AND sku_id = ?', it.qty, o.warehouse_id, it.sku_id);
    stockLog(o.warehouse_id, it.sku_id, o.user_id, -it.qty, 'outbound', o.no, '订单出库');
  }
  run("UPDATE orders SET status = 'shipped', tracking_no = ?, shipped_at = ? WHERE id = ?", tracking, now(), o.id);
  addEvent(o.id, `包裹已出库，交由 ${o.carrier} 承运，运单号 ${tracking}`, o.warehouse_city);
  return { ok: true, tracking_no: tracking };
}));
route('POST', '/api/admin/orders/:id/event', 'admin', ({ user, body, params }) => {
  const o = findOrder(user, params.id);
  if (!['shipped', 'delivered'].includes(o.status)) bad('订单发货后才能添加物流轨迹');
  addEvent(o.id, need(body.description, '轨迹内容', 300), str(body.location, 80));
  return { ok: true };
});
route('POST', '/api/admin/orders/:id/deliver', 'admin', ({ user, params }) => {
  const o = findOrder(user, params.id);
  if (o.status !== 'shipped') bad('订单不是已发货状态');
  run("UPDATE orders SET status = 'delivered', delivered_at = ? WHERE id = ?", now(), o.id);
  addEvent(o.id, '包裹已签收', o.r_city);
  return { ok: true };
});

// --- 退货 ---
route('GET', '/api/returns', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('r.user_id = ?'); p.push(user.id); }
  if (query.status) { cond.push('r.status = ?'); p.push(query.status); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const rows = all(`SELECT r.*, w.name warehouse, u.company, u.customer_code FROM returns r JOIN warehouses w ON w.id = r.warehouse_id JOIN users u ON u.id = r.user_id ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`, ...p, size, offset);
  for (const r of rows) r.items = all('SELECT ri.id, ri.qty, ri.good_qty, s.sku, s.name FROM return_items ri JOIN skus s ON s.id = ri.sku_id WHERE ri.return_id = ?', r.id);
  return { total: get(`SELECT COUNT(*) c FROM returns r ${where}`, ...p).c, rows };
});
route('POST', '/api/returns', 'merchant', ({ user, body }) => tx(() => {
  const wh = get('SELECT id FROM warehouses WHERE id = ? AND active = 1', Number(body.warehouse_id)) || bad('请选择退回仓库');
  if (!Array.isArray(body.items) || !body.items.length) bad('请至少添加一件商品');
  const no = nextNo('TH');
  const id = Number(run('INSERT INTO returns(no,user_id,warehouse_id,order_no,tracking_no,reason,handling,note,created_at) VALUES(?,?,?,?,?,?,?,?,?)', no, user.id, wh.id,
    str(body.order_no, 40), str(body.tracking_no, 80), str(body.reason, 100), oneOf(body.handling, ['restock', 'dispose'], '处理方式'), str(body.note, 500), now()).lastInsertRowid);
  for (const it of body.items) {
    const sku = get('SELECT id FROM skus WHERE id = ? AND user_id = ?', Number(it.sku_id), user.id) || bad('商品不存在');
    run('INSERT INTO return_items(return_id, sku_id, qty) VALUES(?,?,?)', id, sku.id, int(it.qty, '数量', 1, 99999));
  }
  return { id, no };
}));
route('POST', '/api/admin/returns/:id/process', 'admin', ({ body, params }) => tx(() => {
  const r = get('SELECT * FROM returns WHERE id = ?', params.id) || bad('退货单不存在', 404);
  if (r.status !== 'pending') bad('该退货单已处理');
  const input = new Map((body.items || []).map((x) => [Number(x.id), x.good_qty]));
  let total = 0, good = 0;
  for (const it of all('SELECT * FROM return_items WHERE return_id = ?', r.id)) {
    const g = r.handling === 'restock' ? int(input.has(it.id) ? input.get(it.id) : it.qty, '良品数量', 0, it.qty) : 0;
    run('UPDATE return_items SET good_qty = ? WHERE id = ?', g, it.id);
    if (g > 0) {
      stockRow(r.warehouse_id, it.sku_id);
      run('UPDATE inventory SET available = available + ? WHERE warehouse_id = ? AND sku_id = ?', g, r.warehouse_id, it.sku_id);
      stockLog(r.warehouse_id, it.sku_id, r.user_id, g, 'return', r.no, '退货质检合格，重新上架');
    }
    total += it.qty; good += g;
  }
  const fee = total * D.fees().return_per_pc;
  run('UPDATE returns SET status = ?, fee = ?, processed_at = ?, note = ? WHERE id = ?', r.handling === 'restock' ? 'restocked' : 'disposed', fee, now(), str(body.note, 500) || r.note, r.id);
  if (fee > 0) charge(r.user_id, 'return_fee', -fee, r.no, `退货处理费 ${total} 件`, true);
  return { ok: true, good, fee };
}));

// --- 财务 ---
route('GET', '/api/transactions', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const cond = [], p = [];
  if (!isAdmin(user)) { cond.push('t.user_id = ?'); p.push(user.id); }
  else if (query.user_id) { cond.push('t.user_id = ?'); p.push(Number(query.user_id)); }
  if (query.type) { cond.push('t.type = ?'); p.push(query.type); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  return {
    total: get(`SELECT COUNT(*) c FROM transactions t ${where}`, ...p).c,
    rows: all(`SELECT t.*, u.company, u.customer_code FROM transactions t JOIN users u ON u.id = t.user_id ${where} ORDER BY t.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
route('GET', '/api/recharges', 'user', ({ user, query }) => {
  const { size, offset } = paging(query);
  const where = isAdmin(user) ? (query.status ? `WHERE r.status = '${query.status === 'pending' ? 'pending' : query.status === 'confirmed' ? 'confirmed' : 'rejected'}'` : '') : 'WHERE r.user_id = ' + user.id;
  return {
    total: get(`SELECT COUNT(*) c FROM recharges r ${where}`).c,
    rows: all(`SELECT r.*, u.company, u.customer_code FROM recharges r JOIN users u ON u.id = r.user_id ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`, size, offset),
    bank: D.getSetting('bank_info', ''),
  };
});
route('POST', '/api/recharges', 'merchant', ({ user, body }) => {
  if (user.email === 'demo@yuncang.local') bad('演示账号不能提交充值，请注册正式账号');
  const amount = Math.round(num(body.amount, '充值金额', 10, 1000000) * 100);
  const no = tx(() => {
    const n = nextNo('CZ');
    run('INSERT INTO recharges(no,user_id,amount,method,payer_ref,created_at) VALUES(?,?,?,?,?,?)', n, user.id, amount, oneOf(body.method, ['对公转账', '支付宝', '微信', 'PayPal'], '付款方式'), need(body.payer_ref, '付款流水号 / 付款人', 120), now());
    return n;
  });
  return { no };
});
route('POST', '/api/admin/recharges/:id/handle', 'admin', ({ body, params }) => tx(() => {
  const r = get('SELECT * FROM recharges WHERE id = ?', params.id) || bad('充值单不存在', 404);
  if (r.status !== 'pending') bad('该充值单已处理');
  const ok = body.action === 'confirm';
  run('UPDATE recharges SET status = ?, handled_at = ? WHERE id = ?', ok ? 'confirmed' : 'rejected', now(), r.id);
  if (ok) charge(r.user_id, 'recharge', r.amount, r.no, `${r.method}充值到账`);
  return { ok: true };
}));

// --- 管理端：客户、线索、配置 ---
route('GET', '/api/admin/customers', 'admin', ({ query }) => {
  const { size, offset } = paging(query);
  const p = [];
  let where = "WHERE u.role = 'merchant'";
  if (query.q) { where += " AND (u.company LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.customer_code LIKE ? ESCAPE '\\')"; p.push(like(query.q), like(query.q), like(query.q)); }
  return {
    total: get(`SELECT COUNT(*) c FROM users u ${where}`, ...p).c,
    rows: all(`SELECT u.id, u.email, u.customer_code, u.company, u.contact, u.phone, u.wechat, u.balance, u.credit_limit, u.status, u.created_at,
      (SELECT COUNT(*) FROM orders WHERE user_id = u.id AND status <> 'cancelled') order_count,
      (SELECT COALESCE(SUM(i.available + i.reserved), 0) FROM inventory i JOIN skus s ON s.id = i.sku_id WHERE s.user_id = u.id) stock
      FROM users u ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...p, size, offset),
  };
});
route('PUT', '/api/admin/customers/:id', 'admin', ({ body, params }) => tx(() => {
  const u = get("SELECT * FROM users WHERE id = ? AND role = 'merchant'", params.id) || bad('客户不存在', 404);
  if (body.status) {
    run('UPDATE users SET status = ? WHERE id = ?', oneOf(body.status, ['active', 'disabled'], '状态'), u.id);
    if (body.status === 'disabled') run('DELETE FROM sessions WHERE user_id = ?', u.id);
  }
  if (body.credit_limit !== undefined) run('UPDATE users SET credit_limit = ? WHERE id = ?', Math.round(num(body.credit_limit, '信用额度', 0, 1e6) * 100), u.id);
  if (body.adjust) {
    const amt = Math.round(num(body.adjust, '调账金额', -1e6, 1e6) * 100);
    if (amt) charge(u.id, 'adjust', amt, '', need(body.note, '调账原因'), true);
  }
  return { ok: true };
}));
route('GET', '/api/admin/leads', 'admin', ({ query }) => {
  const { size, offset } = paging(query);
  return { total: get('SELECT COUNT(*) c FROM leads').c, rows: all('SELECT * FROM leads ORDER BY handled, id DESC LIMIT ? OFFSET ?', size, offset) };
});
route('POST', '/api/admin/leads/:id/handle', 'admin', ({ params }) => {
  run('UPDATE leads SET handled = 1 WHERE id = ?', params.id);
  return { ok: true };
});
route('GET', '/api/admin/config', 'admin', () => ({
  fees: D.fees(), bank: D.getSetting('bank_info', ''),
  warehouses: all('SELECT * FROM warehouses ORDER BY id'),
  channels: all('SELECT c.*, w.name warehouse FROM channels c JOIN warehouses w ON w.id = c.warehouse_id ORDER BY c.id'),
}));
route('PUT', '/api/admin/config', 'admin', ({ body }) => {
  for (const k of Object.keys(D.FEE_DEFAULTS)) {
    if (body.fees && body.fees[k] !== undefined) D.setSetting('fee_' + k, int(body.fees[k], '费率', k === 'volume_divisor' ? 1000 : 0, 100000));
  }
  if (body.bank !== undefined) D.setSetting('bank_info', str(body.bank, 1000));
  return { ok: true };
});
route('PUT', '/api/admin/warehouses/:id', 'admin', ({ body, params }) => {
  run('UPDATE warehouses SET name = ?, address = ?, intro = ?, area_sqm = ?, active = ? WHERE id = ?', need(body.name, '仓库名称'), str(body.address, 300), str(body.intro, 500), int(body.area_sqm || 0, '面积', 0, 1e7), body.active ? 1 : 0, params.id);
  return { ok: true };
});
route('PUT', '/api/admin/channels/:id', 'admin', ({ body, params }) => {
  run('UPDATE channels SET name = ?, max_weight_kg = ?, active = ? WHERE id = ?', need(body.name, '渠道名称'), num(body.max_weight_kg, '限重', 0.1, 1000), body.active ? 1 : 0, params.id);
  return { ok: true };
});
route('GET', '/api/admin/channels/:id', 'admin', ({ params }) => ({
  rates: all('SELECT * FROM channel_rates WHERE channel_id = ? ORDER BY base, country', params.id),
}));
route('PUT', '/api/admin/rates/:id', 'admin', ({ body, params }) => {
  const dmin = int(body.days_min, '最快时效', 1, 60), dmax = int(body.days_max, '最慢时效', dmin, 90);
  run('UPDATE channel_rates SET base = ?, per_kg = ?, days_min = ?, days_max = ? WHERE id = ?', Math.round(num(body.base, '首重价格', 0, 1000) * 100), Math.round(num(body.per_kg, '续重价格', 0, 1000) * 100), dmin, dmax, params.id);
  return { ok: true };
});

// ---------- 演示数据（走正式业务流程生成，保证账目与库存一致） ----------
function seedDemoFlow() {
  D.ensureDemo();
  const u = get("SELECT * FROM users WHERE email = 'demo@yuncang.local'");
  if (!u || get('SELECT id FROM orders WHERE user_id = ? LIMIT 1', u.id)) return;
  const admin = get("SELECT * FROM users WHERE role = 'admin' LIMIT 1");
  const wh = Object.fromEntries(all('SELECT id, code FROM warehouses').map((w) => [w.code, w.id]));
  const ch = Object.fromEntries(all('SELECT id, code FROM channels').map((c) => [c.code, c.id]));
  const sku = Object.fromEntries(all('SELECT id, sku FROM skus WHERE user_id = ?', u.id).map((s) => [s.sku, s.id]));
  const samples = [
    ['DE01', 'DE-DHL', 'Amazon', '302-1184532-9971', 'Lukas Schneider', 'DE', 'Berlin', '10115', 'Invalidenstraße 43', [['PET-BED-M', 1], ['PET-LEASH-01', 2]], 'delivered'],
    ['DE01', 'DE-DPD', 'Temu', 'PO-211-08847215', 'Sophie de Vries', 'NL', 'Utrecht', '3511 AB', 'Oudegracht 120', [['LED-STRIP-5M', 2]], 'delivered'],
    ['IT01', 'IT-BRT', 'AliExpress', '8201446712350098', 'Giulia Romano', 'IT', 'Bologna', '40121', 'Via dell\'Indipendenza 8', [['YOGA-MAT-6', 1]], 'shipped'],
    ['IT01', 'IT-POSTE', 'AliExpress', '8201446712350311', 'Marco Bianchi', 'IT', 'Napoli', '80133', 'Via Toledo 256', [['PET-BED-M', 1]], 'shipped'],
    ['ES01', 'ES-CORREOS', 'Miravia', 'MV-55210934', 'Lucía Fernández', 'ES', 'Valencia', '46002', 'Carrer de Colón 31', [['PHONE-CASE-15', 3]], 'shipped'],
    ['DE01', 'DE-GLS', 'Shein', 'GSH-7781200431', 'Camille Laurent', 'FR', 'Lyon', '69002', '14 Rue de la République', [['PET-LEASH-01', 1], ['PHONE-CASE-15', 2]], 'picking'],
    ['DE01', 'DE-DHL', 'Amazon', '302-7745100-3382', 'Jonas Weber', 'DE', 'München', '80331', 'Sendlinger Straße 12', [['LED-STRIP-5M', 1]], 'picking'],
    ['IT01', 'IT-GLS', 'TikTok Shop', 'TT-576001239847', 'Elena Ricci', 'IT', 'Torino', '10121', 'Via Roma 101', [['KITCHEN-SCALE', 2]], 'pending'],
    ['ES01', 'ES-GLS', 'Temu', 'PO-211-09913377', 'João Pereira', 'PT', 'Porto', '4000-322', 'Rua de Santa Catarina 210', [['LED-STRIP-5M', 1], ['PHONE-CASE-15', 1]], 'pending'],
  ];
  const call = (method, path, body) => dispatch(method, path, {}, body, admin);
  samples.forEach((s, i) => {
    const [w, c, platform, pno, name, country, city, zip, addr, items, target] = s;
    const o = createOrder(u.id, { warehouse_id: wh[w], channel_id: ch[c], platform, platform_order_no: pno, r_name: name, r_country: country, r_city: city, r_zip: zip, r_address: addr, r_phone: '', items: items.map(([k, q]) => ({ sku_id: sku[k], qty: q })) });
    // 把创建时间往前错开，让趋势图有内容
    const back = new Date(Date.now() - (samples.length - i) * 86400000 * 1.3).toISOString();
    run('UPDATE orders SET created_at = ? WHERE id = ?', back, o.id);
    if (target === 'pending') return;
    call('POST', `/api/admin/orders/${o.id}/approve`, {});
    if (target === 'picking') return;
    call('POST', `/api/admin/orders/${o.id}/ship`, { tracking_no: '' });
    if (target === 'delivered') call('POST', `/api/admin/orders/${o.id}/deliver`, {});
  });
  tx(() => {
    const no = nextNo('RK');
    const id = Number(run("INSERT INTO inbounds(no,user_id,warehouse_id,ship_method,tracking_no,cartons,eta,status,note,created_at) VALUES(?,?,?,'铁路','TCNU7745120',24,?,'shipped','中欧班列 西安—杜伊斯堡',?)", no, u.id, wh.DE01, new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10), now()).lastInsertRowid);
    run('INSERT INTO inbound_items(inbound_id, sku_id, qty) VALUES(?,?,?)', id, sku['KITCHEN-SCALE'], 600);
    run('INSERT INTO inbound_items(inbound_id, sku_id, qty) VALUES(?,?,?)', id, sku['YOGA-MAT-6'], 300);
  });
}

// ---------- 分发 ----------
function dispatch(method, pathname, query, body, user, extra = {}) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (!m) continue;
    if (r.role) {
      if (!user) bad('请先登录', 401);
      if (r.role === 'admin' && user.role !== 'admin') bad('没有权限', 403);
      if (r.role === 'merchant' && user.role !== 'merchant') bad('该操作仅限商家账号', 403);
    }
    const params = {};
    r.keys.forEach((k, i) => (params[k] = Number(m[i + 1])));
    return r.handler({ query, body: body || {}, user, params, ...extra });
  }
  bad('接口不存在', 404);
}

module.exports = { dispatch, userByToken, HttpError, runStorageBilling, seedDemoFlow, SESSION_MS };
