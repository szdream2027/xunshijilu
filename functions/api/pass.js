// 出入证云端登记：制作时拍持证人头像，单位/持证人/到期时间/头像/特种作业资格证（种类/有效期/照片）存 Cloudflare KV（PATROL_KV，键 pass:<随机编号>）。
// 二维码只带随机编号 https://xunshijilu.pages.dev/?passid=编号，头像不进二维码。
// 写入/更新/作废须队内口令（请求头 x-team-code）；扫码读取凭随机编号（不可猜），不需口令，微信扫一扫也能看。
// 台账索引键 pass:index：登记/更新/作废时同步写入，GET /api/pass?list=1（须队内口令）返回全部台账；旧登记不在索引时自动扫描补入。
// 部署位置：functions/api/pass.js
const TTL = 2 * 365 * 24 * 3600; // 保留2年，与交接班记录一致
function json(o, s) {
  return new Response(JSON.stringify(o), {
    status: s || 200,
    headers: { "content-type": "application/json;charset=utf-8", "cache-control": "no-store" }
  });
}
function auth(req, env) {
  return !!(env.PATROL_TEAM_CODE && req.headers.get("x-team-code") === env.PATROL_TEAM_CODE);
}
function str(x, n) { return String(x == null ? "" : x).trim().slice(0, n || 200); }
function validDate(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d || ""); }
function validId(id) { return /^[A-Za-z0-9_-]{16,64}$/.test(id || ""); }
function newId() {
  const b = new Uint8Array(18); // 144位随机，编号不可猜
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function cleanPhoto(p, max) {
  p = String(p || "");
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(p)) return "";
  if (p.length > (max || 400000)) return ""; // 头像前端压缩到480px、资格证照片最长边1000px，正常远小于上限
  return p;
}
function publicRec(id, r) {
  return {
    ok: true, found: true, id: id,
    unit: r.unit || "", who: r.who || "", reason: r.reason || "", expireDate: r.expireDate || "",
    photo: r.photo || "",
    certType: r.certType || "", certExpireDate: r.certExpireDate || "", certPhoto: r.certPhoto || "",
    revoked: !!r.revoked,
    createdAt: r.createdAt || 0, updatedAt: r.updatedAt || 0, revokedAt: r.revokedAt || 0
  };
}
async function loadPass(env, id) {
  const raw = await env.PATROL_KV.get("pass:" + id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}


function indexEntry(id, r) {
  return { id: id, unit: r.unit || "", who: r.who || "", reason: r.reason || "", expireDate: r.expireDate || "",
    certType: r.certType || "无", certExpireDate: r.certExpireDate || "",
    revoked: !!r.revoked, createdAt: r.createdAt || 0, updatedAt: r.updatedAt || 0 };
}
async function loadIndex(env) {
  const raw = await env.PATROL_KV.get("pass:index");
  if (!raw) return [];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
async function saveIndex(env, list) {
  await env.PATROL_KV.put("pass:index", JSON.stringify(list), { expirationTtl: TTL });
}
async function upsertIndex(env, id, rec) {
  const list = await loadIndex(env);
  const e = indexEntry(id, rec);
  const i = list.findIndex(x => x && x.id === id);
  if (i >= 0) list[i] = e; else list.push(e);
  await saveIndex(env, list);
}
// 台账列表：索引为准，扫描 pass: 键把索引外的旧登记补进来（现有登记一并进台账）
async function ledgerList(env) {
  let list = await loadIndex(env);
  const known = new Set(list.map(x => x && x.id));
  let changed = false, cursor = undefined;
  try {
    do {
      const page = await env.PATROL_KV.list({ prefix: "pass:", cursor: cursor });
      for (const k of page.keys) {
        const id = k.name.slice(5);
        if (id === "index" || known.has(id) || !validId(id)) continue;
        const rec = await loadPass(env, id);
        if (rec) { list.push(indexEntry(id, rec)); known.add(id); changed = true; }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  } catch (e) { /* KV list 不可用时只返回索引 */ }
  if (changed) await saveIndex(env, list);
  list.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  return list;
}

// 扫码读取：GET /api/pass?id=编号；台账：GET /api/pass?list=1（须队内口令）
export async function onRequestGet({ request, env }) {
  if (!env.PATROL_KV) return json({ error: "存储未绑定" }, 503);
  const u = new URL(request.url);
  if (u.searchParams.get("list")) {
    if (!auth(request, env)) return json({ error: "口令不对" }, 401);
    return json({ ok: true, passes: await ledgerList(env) });
  }
  const id = u.searchParams.get("id") || "";
  if (!validId(id)) return json({ ok: false, found: false, error: "编号不对" }, 400);
  const rec = await loadPass(env, id);
  if (!rec) return json({ ok: false, found: false, error: "查不到这张出入证登记" }, 404);
  return json(publicRec(id, rec));
}

// 写入：POST /api/pass  {action:"create"|"update"|"revoke", ...}，须队内口令
export async function onRequestPost({ request, env }) {
  if (!env.PATROL_KV) return json({ error: "存储未绑定" }, 503);
  if (!auth(request, env)) return json({ error: "口令不对" }, 401);
  const body = await request.text();
  if (body.length > 1400000) return json({ error: "数据太大，头像或资格证照片请重新导入" }, 413);
  let data;
  try { data = JSON.parse(body); } catch (e) { return json({ error: "格式不对" }, 400); }
  const action = str(data.action, 20) || "create";

  if (action === "revoke") {
    const id = str(data.id, 64);
    if (!validId(id)) return json({ error: "编号不对" }, 400);
    const rec = await loadPass(env, id);
    if (!rec) return json({ ok: false, found: false, error: "查不到这张出入证登记" }, 404);
    rec.revoked = true;
    rec.revokedAt = Date.now();
    rec.updatedAt = Date.now();
    await env.PATROL_KV.put("pass:" + id, JSON.stringify(rec), { expirationTtl: TTL });
    await upsertIndex(env, id, rec);
    return json(publicRec(id, rec));
  }

  if (action === "create" || action === "update") {
    const unit = str(data.unit, 60), who = str(data.who, 40), reason = str(data.reason, 60), exp = str(data.expireDate, 10);
    if (!unit || !who || !validDate(exp)) return json({ error: "请填全：单位、持证人、到期时间" }, 400);
    const photo = cleanPhoto(data.photo);
    if (data.photo && !photo) return json({ error: "头像照片不合格，请重新拍" }, 400);
    // 特种作业资格证：选「无」或留空可不填有效期、不导入照片；填了种类必须有有效期和照片（更新时可沿用已登记照片）
    const certType = str(data.certType, 60) || "无";
    const hasCert = certType !== "无";
    const certExpireDate = hasCert ? str(data.certExpireDate, 10) : "";
    if (hasCert && !validDate(certExpireDate)) return json({ error: "请填资格证有效期" }, 400);
    const certPhoto = hasCert ? cleanPhoto(data.certPhoto, 700000) : "";
    if (hasCert && data.certPhoto && !certPhoto) return json({ error: "资格证照片不合格，请重新导入" }, 400);

    if (action === "update") {
      const id = str(data.id, 64);
      if (!validId(id)) return json({ error: "编号不对" }, 400);
      const rec = await loadPass(env, id);
      if (!rec) return json({ ok: false, found: false, error: "查不到这张出入证登记" }, 404);
      if (rec.revoked) return json({ error: "这张出入证已作废，请重新生成新证" }, 400);
      rec.unit = unit; rec.who = who; rec.reason = reason || rec.reason || ""; rec.expireDate = exp;
      if (photo) rec.photo = photo;
      if (!rec.photo) return json({ error: "请拍持证人头像" }, 400);
      if (hasCert) {
        const keepPhoto = certPhoto || (rec.certType === certType ? (rec.certPhoto || "") : "");
        if (!keepPhoto) return json({ error: "请导入资格证照片" }, 400);
        rec.certType = certType; rec.certExpireDate = certExpireDate; rec.certPhoto = keepPhoto;
      } else {
        rec.certType = "无"; rec.certExpireDate = ""; rec.certPhoto = "";
      }
      rec.updatedAt = Date.now();
      await env.PATROL_KV.put("pass:" + id, JSON.stringify(rec), { expirationTtl: TTL });
      await upsertIndex(env, id, rec);
      return json(publicRec(id, rec));
    }

    if (!photo) return json({ error: "请拍持证人头像" }, 400);
    if (hasCert && !certPhoto) return json({ error: "请导入资格证照片" }, 400);
    const id = newId();
    const rec = {
      unit: unit, who: who, reason: reason, expireDate: exp, photo: photo,
      certType: certType, certExpireDate: certExpireDate, certPhoto: certPhoto,
      revoked: false, createdAt: Date.now(), updatedAt: Date.now(), revokedAt: 0
    };
    await env.PATROL_KV.put("pass:" + id, JSON.stringify(rec), { expirationTtl: TTL });
    await upsertIndex(env, id, rec);
    return json(publicRec(id, rec));
  }

  return json({ error: "操作不对" }, 400);
}
