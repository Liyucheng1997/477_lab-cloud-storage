// 跨境云仓 · 服务入口（零依赖：Node 自带 http + sqlite）
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const api = require('./src/api');

const PORT = Number(process.env.PORT) || 3477;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.webp': 'image/webp' };
const PAGES = { '/': 'index.html', '/login': 'login.html', '/register': 'login.html', '/app': 'app.html' };

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) { reject(new api.HttpError(413, '提交的内容过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new api.HttpError(400, '请求格式不正确')); }
    });
    req.on('error', reject);
  });
}
function cookie(req, name) {
  const m = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
}

async function handleApi(req, res, url) {
  try {
    const token = cookie(req, 'sid');
    const user = api.userByToken(token);
    let body = {};
    if (req.method !== 'GET') {
      if (!(req.headers['content-type'] || '').includes('application/json')) throw new api.HttpError(415, '请求格式不正确');
      body = await readBody(req);
    }
    // 经本机反向代理进来的请求，用代理传来的真实访客 IP 做限流
    let ip = req.socket.remoteAddress || '';
    if (/^(::1|127\.|::ffff:127\.)/.test(ip)) ip = String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || ip);
    const result = api.dispatch(req.method, url.pathname, Object.fromEntries(url.searchParams), body, user, { ip, token }) || {};
    const headers = {};
    if (result._session !== undefined) {
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      headers['Set-Cookie'] = result._session
        ? `sid=${result._session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${api.SESSION_MS / 1000}${secure}`
        : 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
      delete result._session;
    }
    sendJson(res, 200, result, headers);
  } catch (e) {
    if (e instanceof api.HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    sendJson(res, 500, { error: '服务器开小差了，请稍后再试' });
  }
}

function handleStatic(req, res, url) {
  let rel = PAGES[url.pathname] || decodeURIComponent(url.pathname);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding:80px"><h2>页面不存在</h2><a href="/">返回首页</a>');
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'same-origin',
    });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  handleStatic(req, res, url);
});

api.seedDemoFlow();
api.runStorageBilling();
setInterval(() => { try { api.runStorageBilling(); } catch (e) { console.error(e); } }, 3600000).unref();

server.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`跨境云仓已启动： http://localhost:${PORT}`);
  console.log('管理员初始密码见 data/管理员初始密码.txt（首次启动时生成）');
});
