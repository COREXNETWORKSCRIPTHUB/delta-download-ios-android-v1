const express = require('express');
const multer = require('multer');
const fs = require('fs');
const crypto = require('crypto');

const { GITHUB_TOKEN, GITHUB_REPO, ADMIN_PASSWORD = '', ADMIN_IP = '' } = process.env;
const app = express();
const upload = multer({ dest: '/tmp', limits: { fileSize: 500 * 1024 * 1024 } });
const allowed = ADMIN_IP.split(',').map(s => s.trim()).filter(Boolean);

// Render อยู่หลัง Cloudflare จึงอ่าน IP จริงจาก cf-connecting-ip
const ipOf = req => req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
const isOwnerIp = req => allowed.includes(ipOf(req));
const hash = s => crypto.createHash('sha256').update(String(s)).digest();

async function gh(path, options = {}) {
  const url = path.startsWith('http') ? path : `https://api.github.com/repos/${GITHUB_REPO}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', ...options.headers }
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${await res.text()}`);
  return res.status === 204 ? true : res.json();
}

let cache, cacheAt = 0;
async function latest() {
  if (cache && Date.now() - cacheAt < 60000) return cache;
  const data = {};
  for (const p of ['ios', 'android']) {
    const r = await gh(`/releases/tags/${p}`);
    const list = r ? r.assets.sort((a, b) => b.created_at.localeCompare(a.created_at)) : [];
    if (list.length) data[p] = {
      main: r.body,
      at: list[0].created_at,
      files: list.map(a => ({ version: a.label || a.name, url: a.browser_download_url }))
    };
  }
  cacheAt = Date.now();
  return (cache = data);
}

app.use(express.static('public'));
app.get('/api/latest', async (req, res) => {
  try { res.json(await latest()); }
  catch (e) { console.error(e); res.status(502).json({ error: 'โหลดข้อมูลไม่สำเร็จ' }); }
});
app.get('/api/me', (req, res) => res.json({ owner: isOwnerIp(req) }));
app.get('/myip', (req, res) => res.type('text').send(ipOf(req)));

let fails = 0;
setInterval(() => (fails = 0), 15 * 60000);
function guard(req, res, next) {
  if (!isOwnerIp(req)) return res.status(403).json({ error: 'IP นี้ไม่ได้รับอนุญาต' });
  if (fails >= 10) return res.status(429).json({ error: 'ลองผิดหลายครั้ง รอ 15 นาที' });
  if (!ADMIN_PASSWORD || !crypto.timingSafeEqual(hash(req.headers['x-password']), hash(ADMIN_PASSWORD))) {
    fails++;
    return res.status(401).json({ error: 'รหัสผ่านไม่ถูกต้อง' });
  }
  next();
}

app.post('/api/upload', guard, upload.single('file'), async (req, res) => {
  const file = req.file;
  try {
    const { platform, version, main } = req.body;
    const ext = { ios: '.ipa', android: '.apk' }[platform];
    if (!ext || !version || !main || !file || !file.originalname.toLowerCase().endsWith(ext))
      return res.status(400).json({ error: 'กรอกให้ครบ และใช้ไฟล์ .ipa (iOS) หรือ .apk (Android)' });

    const release = await gh(`/releases/tags/${platform}`) || await gh('/releases', {
      method: 'POST', body: JSON.stringify({ tag_name: platform, name: version })
    });
    const name = `delta-${platform}-${Date.now()}${ext}`;
    const uploadUrl = release.upload_url.split('{')[0] + `?name=${name}&label=${encodeURIComponent(version)}`;
    await gh(uploadUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: await fs.openAsBlob(file.path)
    });
    await gh(`/releases/${release.id}`, { method: 'PATCH', body: JSON.stringify({ body: main }) });
    cache = null;
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'อัปโหลดไป GitHub ไม่สำเร็จ ดู Logs ใน Render' });
  } finally {
    if (file) fs.unlink(file.path, () => {});
  }
});

app.listen(process.env.PORT || 3000);
