// 出入证云端登记：制作时拍持证人头像，单位/持证人/到期时间/头像存 Cloudflare KV（PATROL_KV，键 pass:<随机编号>）。
// 二维码只带随机编号 https://xunshijilu.pages.dev/?passid=编号，头像不进二维码。
// 写入/更新/作废须队内口令（请求头 x-team-code）；扫码读取凭随机编号（不可猜），不需口令，微信扫一扫也能看。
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
function cleanPhoto(p) {
  p = String(p || "");
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(p)) return "";
  if (p.length > 400000) return ""; // 前端已压缩到480px，正常远小于此
  return p;
}
function publicRec(id, r) {
  return {
    ok: true, found: true, id: id,
    unit: r.unit || "", who: r.who || "", expireDate: r.expireDate || "",
    photo: r.photo || "", revoked: !!r.revoked,
    createdAt: r.createdAt || 0, updatedAt: r.updatedAt || 0, revokedAt: r.revokedAt || 0
  };
}
async function loadPass(env, id) {
  const raw = await env.PATROL_KV.get("pass:" + id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

// 扫码读取：GET /api/pass?id=编号
export async function onRequestGet({ request, env }) {
  if (!env.PATROL_KV) return json({ error: "存储未绑定" }, 503);
  const u = new URL(request.url);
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
  if (body.length > 600000) return json({ error: "数据太大，头像请重新拍" }, 413);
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
    return json(publicRec(id, rec));
  }

  if (action === "create" || action === "update") {
    const unit = str(data.unit, 60), who = str(data.who, 40), exp = str(data.expireDate, 10);
    if (!unit || !who || !validDate(exp)) return json({ error: "请填全：单位、持证人、到期时间" }, 400);
    const photo = cleanPhoto(data.photo);
    if (data.photo && !photo) return json({ error: "头像照片不合格，请重新拍" }, 400);

    if (action === "update") {
      const id = str(data.id, 64);
      if (!validId(id)) return json({ error: "编号不对" }, 400);
      const rec = await loadPass(env, id);
      if (!rec) return json({ ok: false, found: false, error: "查不到这张出入证登记" }, 404);
      if (rec.revoked) return json({ error: "这张出入证已作废，请重新生成新证" }, 400);
      rec.unit = unit; rec.who = who; rec.expireDate = exp;
      if (photo) rec.photo = photo;
      if (!rec.photo) return json({ error: "请拍持证人头像" }, 400);
      rec.updatedAt = Date.now();
      await env.PATROL_KV.put("pass:" + id, JSON.stringify(rec), { expirationTtl: TTL });
      return json(publicRec(id, rec));
    }

    if (!photo) return json({ error: "请拍持证人头像" }, 400);
    const id = newId();
    const rec = {
      unit: unit, who: who, expireDate: exp, photo: photo,
      revoked: false, createdAt: Date.now(), updatedAt: Date.now(), revokedAt: 0
    };
    await env.PATROL_KV.put("pass:" + id, JSON.stringify(rec), { expirationTtl: TTL });
    return json(publicRec(id, rec));
  }

  return json({ error: "操作不对" }, 400);
}
