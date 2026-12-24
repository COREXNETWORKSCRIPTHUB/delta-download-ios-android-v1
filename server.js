const fields = upload.fields([{ name: 'ios', maxCount: 1 }, { name: 'android', maxCount: 1 }]);
app.post('/api/upload', guard, fields, async (req, res) => {
  const files = Object.values(req.files || {}).flat();
  try {
    const { version } = req.body;
    const exts = { ios: '.ipa', android: '.apk' };
    if (!version || !files.length || files.some(f => !f.originalname.toLowerCase().endsWith(exts[f.fieldname])))
      return res.status(400).json({ error: 'ใส่เวอร์ชั่น และไฟล์ .ipa หรือ .apk ให้ตรงช่อง' });

    for (const file of files) {
      const platform = file.fieldname;
      const release = await gh(`/releases/tags/${platform}`) || await gh('/releases', {
        method: 'POST', body: JSON.stringify({ tag_name: platform, name: platform })
      });
      const name = `delta-${platform}-${Date.now()}${exts[platform]}`;
      const uploadUrl = release.upload_url.split('{')[0] + `?name=${name}&label=${encodeURIComponent(version)}`;
      await gh(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: await fs.openAsBlob(file.path)
      });
      await gh(`/releases/${release.id}`, { method: 'PATCH', body: JSON.stringify({ body: version }) });
    }
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'อัปโหลดไป GitHub ไม่สำเร็จ ดู Logs ใน Render' });
  } finally {
    cache = null;
    for (const f of files) fs.unlink(f.path, () => {});
  }
});
