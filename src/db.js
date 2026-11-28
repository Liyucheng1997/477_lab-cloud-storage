// 数据库：结构、初始数据、通用工具
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'yuncang.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'merchant',
  customer_code TEXT UNIQUE,
  company TEXT DEFAULT '',
  contact TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  wechat TEXT DEFAULT '',
  balance INTEGER NOT NULL DEFAULT 0,
  credit_limit INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT DEFAULT '',
  area_sqm INTEGER DEFAULT 0,
  intro TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS skus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  name_en TEXT DEFAULT '',
  barcode TEXT DEFAULT '',
  category TEXT DEFAULT '',
  weight_kg REAL NOT NULL DEFAULT 0,
  length_cm REAL NOT NULL DEFAULT 0,
  width_cm REAL NOT NULL DEFAULT 0,
  height_cm REAL NOT NULL DEFAULT 0,
  declared_value REAL NOT NULL DEFAULT 0,
  hs_code TEXT DEFAULT '',
  battery INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, sku)
);
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  sku_id INTEGER NOT NULL REFERENCES skus(id),
  available INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  UNIQUE(warehouse_id, sku_id)
);
CREATE TABLE IF NOT EXISTS inventory_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL,
  sku_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  change INTEGER NOT NULL,
  type TEXT NOT NULL,
  ref_no TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inbounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  ship_method TEXT NOT NULL,
  tracking_no TEXT DEFAULT '',
  cartons INTEGER NOT NULL DEFAULT 0,
  eta TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT DEFAULT '',
  fee INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  received_at TEXT
);
CREATE TABLE IF NOT EXISTS inbound_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_id INTEGER NOT NULL REFERENCES inbounds(id) ON DELETE CASCADE,
  sku_id INTEGER NOT NULL REFERENCES skus(id),
  qty INTEGER NOT NULL,
  received_qty INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  carrier TEXT NOT NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  max_weight_kg REAL NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS channel_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  country TEXT NOT NULL,
  base INTEGER NOT NULL,
  per_kg INTEGER NOT NULL,
  days_min INTEGER NOT NULL,
  days_max INTEGER NOT NULL,
  UNIQUE(channel_id, country)
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  platform TEXT DEFAULT '',
  platform_order_no TEXT DEFAULT '',
  r_name TEXT NOT NULL,
  r_phone TEXT DEFAULT '',
  r_email TEXT DEFAULT '',
  r_country TEXT NOT NULL,
  r_state TEXT DEFAULT '',
  r_city TEXT NOT NULL,
  r_zip TEXT NOT NULL,
  r_address TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  tracking_no TEXT DEFAULT '',
  weight_kg REAL NOT NULL DEFAULT 0,
  shipping_fee INTEGER NOT NULL DEFAULT 0,
  handling_fee INTEGER NOT NULL DEFAULT 0,
  total_fee INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  shipped_at TEXT,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_tracking ON orders(tracking_no);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sku_id INTEGER NOT NULL REFERENCES skus(id),
  qty INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  time TEXT NOT NULL,
  location TEXT DEFAULT '',
  description TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  order_no TEXT DEFAULT '',
  tracking_no TEXT DEFAULT '',
  reason TEXT DEFAULT '',
  handling TEXT NOT NULL DEFAULT 'restock',
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT DEFAULT '',
  fee INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE TABLE IF NOT EXISTS return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  sku_id INTEGER NOT NULL REFERENCES skus(id),
  qty INTEGER NOT NULL,
  good_qty INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  ref_no TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_user ON transactions(user_id, id);
CREATE TABLE IF NOT EXISTS recharges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  method TEXT NOT NULL,
  payer_ref TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  handled_at TEXT
);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  company TEXT DEFAULT '',
  contact TEXT NOT NULL,
  volume TEXT DEFAULT '',
  message TEXT DEFAULT '',
  handled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// ---------- 工具 ----------
const now = () => new Date().toISOString();
const q = (sql) => db.prepare(sql);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

let txDepth = 0;
function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}
function verifyPassword(password, salt, hash) {
  const h = crypto.scryptSync(password, salt, 64);
  const b = Buffer.from(hash, 'hex');
  return h.length === b.length && crypto.timingSafeEqual(h, b);
}

// 单号：前缀 + 年月日 + 4 位流水
function nextNo(prefix) {
  const d = new Date();
  const day = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const key = `seq_${prefix}_${day}`;
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  const n = row ? Number(row.value) + 1 : 1;
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(n));
  return `${prefix}${day}${String(n).padStart(4, '0')}`;
}

function getSetting(key, fallback) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
}

// 费率默认值（单位：欧分）
const FEE_DEFAULTS = {
  handling_first: 120, // 出库操作费：首件
  handling_add: 30, // 出库操作费：续件
  inbound_per_pc: 10, // 入库上架费：每件
  storage_per_cbm_day: 45, // 仓储费：每立方米每天
  return_per_pc: 80, // 退货处理费：每件
  volume_divisor: 5000, // 体积重除数
};
function fees() {
  const out = {};
  for (const [k, v] of Object.entries(FEE_DEFAULTS)) out[k] = Number(getSetting('fee_' + k, v));
  return out;
}

// 收货国家（欧盟主要目的国）
const COUNTRIES = {
  DE: '德国', FR: '法国', IT: '意大利', ES: '西班牙', NL: '荷兰', BE: '比利时', AT: '奥地利', PL: '波兰',
  CZ: '捷克', PT: '葡萄牙', SE: '瑞典', DK: '丹麦', IE: '爱尔兰', LU: '卢森堡', HU: '匈牙利', RO: '罗马尼亚',
  GR: '希腊', FI: '芬兰', SK: '斯洛伐克', SI: '斯洛文尼亚', HR: '克罗地亚', BG: '保加利亚', LT: '立陶宛', LV: '拉脱维亚', EE: '爱沙尼亚',
};

// ---------- 初始数据 ----------
function seed() {
  if (get('SELECT COUNT(*) c FROM warehouses').c > 0) return;
  tx(() => {
    const whs = [
      ['DE01', '德国杜伊斯堡仓', 'DE', '杜伊斯堡', 'Am Blumenkampshof 60, 47059 Duisburg', 12000, '中欧班列终点站，覆盖德国全境次日达，辐射荷比卢与奥地利。'],
      ['PL01', '波兰弗罗茨瓦夫仓', 'PL', '弗罗茨瓦夫', 'ul. Logistyczna 5, 55-040 Bielany Wrocławskie', 8000, '人工与仓租成本低，适合大件与慢销品，卡车 24 小时进入德国。'],
      ['FR01', '法国巴黎仓', 'FR', '巴黎', '12 Rue de la Belle Étoile, 95700 Roissy-en-France', 6000, '紧邻戴高乐机场，空运头程落地即入仓，法国本土 48 小时送达。'],
      ['ES01', '西班牙马德里仓', 'ES', '马德里', 'Av. de la Industria 18, 28823 Coslada, Madrid', 5000, '覆盖西班牙与葡萄牙，速卖通、Miravia 本地仓发货首选。'],
      ['IT01', '意大利米兰仓', 'IT', '米兰', 'Via Archimede 21, 20090 Segrate, Milano', 5000, '意大利北部物流枢纽，本土 24–72 小时送达，支持岛屿派送。'],
    ];
    const whId = {};
    for (const w of whs) whId[w[0]] = Number(run('INSERT INTO warehouses(code,name,country,city,address,area_sqm,intro) VALUES(?,?,?,?,?,?,?)', ...w).lastInsertRowid);

    // 邻近国家（一区），其余为二区
    const near = {
      DE: ['NL', 'BE', 'AT', 'LU', 'FR', 'PL', 'CZ', 'DK'],
      PL: ['DE', 'CZ', 'SK', 'LT', 'AT', 'HU'],
      FR: ['BE', 'LU', 'DE', 'NL', 'ES', 'IT'],
      ES: ['PT', 'FR'],
      IT: ['AT', 'FR', 'SI', 'DE'],
    };
    // [代码, 名称, 承运商, 仓, 限重, 仅本国, 本国首重, 本国续重, 时效]
    const chs = [
      ['DE-DHL', 'DHL Paket 德国本土', 'DHL', 'DE01', 31.5, 1, 399, 35, [1, 2]],
      ['DE-DPD', 'DPD Classic 欧洲', 'DPD', 'DE01', 31.5, 0, 429, 40, [1, 2]],
      ['DE-GLS', 'GLS EuroBusiness', 'GLS', 'DE01', 40, 0, 419, 38, [1, 2]],
      ['PL-INPOST', 'InPost 波兰本土', 'InPost', 'PL01', 25, 1, 249, 25, [1, 2]],
      ['PL-DPD', 'DPD Classic 欧洲', 'DPD', 'PL01', 31.5, 0, 299, 30, [1, 2]],
      ['FR-COLIS', 'Colissimo 法国本土', 'La Poste', 'FR01', 30, 1, 549, 45, [2, 3]],
      ['FR-GLS', 'GLS EuroBusiness', 'GLS', 'FR01', 40, 0, 579, 48, [1, 3]],
      ['ES-CORREOS', 'Correos Express 西班牙本土', 'Correos', 'ES01', 30, 1, 389, 35, [1, 3]],
      ['ES-GLS', 'GLS EuroBusiness', 'GLS', 'ES01', 40, 0, 429, 40, [1, 3]],
      ['IT-BRT', 'BRT 意大利本土', 'BRT', 'IT01', 30, 1, 469, 40, [1, 3]],
      ['IT-POSTE', 'Poste Delivery 意大利本土', 'Poste Italiane', 'IT01', 20, 1, 419, 45, [2, 4]],
      ['IT-GLS', 'GLS EuroBusiness', 'GLS', 'IT01', 40, 0, 499, 42, [1, 3]],
    ];
    for (const [code, name, carrier, wh, maxW, domesticOnly, base, perKg, days] of chs) {
      const home = wh.slice(0, 2);
      const cid = Number(run('INSERT INTO channels(code,name,carrier,warehouse_id,max_weight_kg) VALUES(?,?,?,?,?)', code, name, carrier, whId[wh], maxW).lastInsertRowid);
      run('INSERT INTO channel_rates(channel_id,country,base,per_kg,days_min,days_max) VALUES(?,?,?,?,?,?)', cid, home, base, perKg, days[0], days[1]);
      if (domesticOnly) continue;
      for (const c of Object.keys(COUNTRIES)) {
        if (c === home) continue;
        const z1 = near[home].includes(c);
        run('INSERT INTO channel_rates(channel_id,country,base,per_kg,days_min,days_max) VALUES(?,?,?,?,?,?)', cid, c,
          z1 ? base + 400 : base + 850, z1 ? perKg + 45 : perKg + 80, z1 ? 2 : 3, z1 ? 4 : 7);
      }
    }
  });
}

// 管理员：首次启动时创建，密码取环境变量 ADMIN_PASSWORD，否则随机生成并写入 data/管理员初始密码.txt
function ensureAdmin() {
  if (get("SELECT id FROM users WHERE role = 'admin'")) return;
  const email = process.env.ADMIN_EMAIL || 'admin@yuncang.local';
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const { hash, salt } = hashPassword(password);
  run("INSERT INTO users(email,password_hash,salt,role,company,contact,created_at) VALUES(?,?,?,'admin','仓库运营中心','管理员',?)", email, hash, salt, now());
  if (!process.env.ADMIN_PASSWORD) {
    fs.writeFileSync(path.join(DATA_DIR, '管理员初始密码.txt'), `管理端登录邮箱：${email}\n初始密码：${password}\n\n登录后请在「账户设置」里修改密码，然后删除本文件。\n`, 'utf8');
  }
}

// 演示商家：带一批示例商品、库存、订单，方便第一次打开就能看到完整流程
function ensureDemo() {
  if (process.env.DEMO === '0') return;
  if (get("SELECT id FROM users WHERE email = 'demo@yuncang.local'")) return;
  tx(() => {
    const { hash, salt } = hashPassword(crypto.randomBytes(12).toString('hex')); // 演示账号只能通过“一键体验”进入
    const uid = Number(run("INSERT INTO users(email,password_hash,salt,role,customer_code,company,contact,phone,wechat,balance,created_at) VALUES('demo@yuncang.local',?,?,'merchant','C10001','深圳市示例跨境电商有限公司','演示用户','13800000000','demo_wechat',0,?)", hash, salt, now()).lastInsertRowid);
    const skus = [
      ['PET-BED-M', '宠物窝 中号 灰色', 'Pet Bed M Grey', '6900000000011', '宠物用品', 0.85, 45, 35, 12, 12.5],
      ['PET-LEASH-01', '反光牵引绳 1.5m', 'Reflective Dog Leash 1.5m', '6900000000028', '宠物用品', 0.18, 18, 12, 4, 4.2],
      ['LED-STRIP-5M', 'LED 灯带 5 米 RGB', 'LED Strip 5m RGB', '6900000000035', '家居照明', 0.32, 16, 16, 6, 6.8],
      ['YOGA-MAT-6', '瑜伽垫 6mm 紫色', 'Yoga Mat 6mm Purple', '6900000000042', '运动户外', 1.1, 62, 14, 14, 9.9],
      ['PHONE-CASE-15', '手机壳 透明防摔', 'Clear Phone Case', '6900000000059', '手机配件', 0.05, 17, 9, 2, 1.8],
      ['KITCHEN-SCALE', '厨房电子秤 5kg', 'Kitchen Scale 5kg', '6900000000066', '厨房用品', 0.42, 22, 16, 4, 5.5],
    ];
    const skuId = {};
    for (const s of skus) skuId[s[0]] = Number(run('INSERT INTO skus(user_id,sku,name,name_en,barcode,category,weight_kg,length_cm,width_cm,height_cm,declared_value,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', uid, ...s, now()).lastInsertRowid);
    const wh = Object.fromEntries(all('SELECT id, code FROM warehouses').map((w) => [w.code, w.id]));
    const stock = [
      ['DE01', 'PET-BED-M', 320], ['DE01', 'PET-LEASH-01', 860], ['DE01', 'LED-STRIP-5M', 540], ['DE01', 'PHONE-CASE-15', 1500],
      ['IT01', 'PET-BED-M', 180], ['IT01', 'YOGA-MAT-6', 240], ['IT01', 'KITCHEN-SCALE', 12],
      ['ES01', 'LED-STRIP-5M', 260], ['ES01', 'PHONE-CASE-15', 700],
    ];
    for (const [w, s, n] of stock) {
      run('INSERT INTO inventory(warehouse_id,sku_id,available) VALUES(?,?,?)', wh[w], skuId[s], n);
      run("INSERT INTO inventory_logs(warehouse_id,sku_id,user_id,change,type,ref_no,note,created_at) VALUES(?,?,?,?,'inbound','演示数据','期初库存',?)", wh[w], skuId[s], uid, n, now());
    }
    run("INSERT INTO transactions(user_id,type,amount,balance_after,ref_no,note,created_at) VALUES(?,'recharge',200000,200000,'演示数据','演示账户初始余额',?)", uid, now());
    run('UPDATE users SET balance = 200000 WHERE id = ?', uid);
  });
}

seed();
ensureAdmin();

module.exports = { db, q, get, all, run, tx, now, hashPassword, verifyPassword, nextNo, getSetting, setSetting, fees, FEE_DEFAULTS, COUNTRIES, ensureDemo, DATA_DIR };
