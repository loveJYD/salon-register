/* 商创沙龙报名系统 · 核心请求处理（支持 Supabase 持久化 + 本地 JSON 回退，零外部依赖） */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");

const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");
const DATA_FILE = path.join(DATA_DIR, "submissions.json");

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-me-2026";
const MAX_SUBMISSIONS = Number(process.env.MAX_SUBMISSIONS) || 150;
const MAX_BODY = 8 * 1024 * 1024; // 8MB

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

/* ---------------- 数据存储抽象（Supabase / 本地 JSON） ---------------- */
let localSubmissions = null;
let writeQueue = Promise.resolve();

function ensureLocalLoaded() {
  if (localSubmissions !== null) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    localSubmissions = Array.isArray(arr) ? arr : [];
  } catch (e) {
    localSubmissions = [];
  }
}

function persistLocal() {
  ensureLocalLoaded();
  writeQueue = writeQueue.then(() => new Promise((resolve) => {
    const tmp = DATA_FILE + "." + process.pid + ".tmp";
    fs.writeFile(tmp, JSON.stringify(localSubmissions), "utf8", (err) => {
      if (err) { console.error("[persist] write error:", err.message); resolve(); return; }
      fs.rename(tmp, DATA_FILE, (err2) => {
        if (err2) console.error("[persist] rename error:", err2.message);
        resolve();
      });
    });
  }));
  return writeQueue;
}

function sbRequest(method, urlPath, bodyObj, extraHeaders) {
  return new Promise((resolve, reject) => {
    const target = new URL(SUPABASE_URL + urlPath);
    const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const headers = {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + SUPABASE_KEY,
      "Content-Type": "application/json"
    };
    if (bodyStr !== null) headers["Content-Length"] = Buffer.byteLength(bodyStr);
    if (extraHeaders) Object.assign(headers, extraHeaders);

    const req = https.request({
      hostname: target.hostname,
      port: target.port || 443,
      path: target.pathname + target.search,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode >= 400) {
          return reject(new Error("Supabase " + res.statusCode + ": " + text));
        }
        let json = null;
        if (text) {
          try { json = JSON.parse(text); } catch (e) { json = text; }
        }
        resolve({ status: res.statusCode, headers: res.headers, data: json });
      });
    });
    req.on("error", reject);
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

const store = {
  async count() {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      return localSubmissions.length;
    }
    const r = await sbRequest("GET", "/rest/v1/submissions?select=id", undefined, {
      Prefer: "count=exact",
      Range: "0-0"
    });
    const cr = r.headers["content-range"] || "";
    const m = cr.match(/\/(\d+)$/);
    return m ? Number(m[1]) : (Array.isArray(r.data) ? r.data.length : 0);
  },

  async insert(rec) {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      localSubmissions.push(rec);
      await persistLocal();
      return;
    }
    await sbRequest("POST", "/rest/v1/submissions", rec, { Prefer: "return=minimal" });
  },

  async listMeta() {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      return localSubmissions.map((s) => ({
        id: s.id, time: s.time, name: s.name, sid: s.sid, cls: s.cls, phone: s.phone,
        q1: s.q1, q2: s.q2, question1: s.question1, question2: s.question2,
        hasShot: !!s.screenshot, decision: s.decision || ""
      }));
    }
    const r = await sbRequest(
      "GET",
      "/rest/v1/submissions?select=id,time,name,sid,cls,phone,q1,q2,question1,question2,decision&order=time.asc"
    );
    return (Array.isArray(r.data) ? r.data : []).map((s) => ({
      id: s.id, time: Number(s.time), name: s.name, sid: s.sid, cls: s.cls, phone: s.phone,
      q1: s.q1, q2: s.q2, question1: s.question1, question2: s.question2,
      hasShot: true, decision: s.decision || ""
    }));
  },

  async getScreenshot(id) {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      const rec = localSubmissions.find((s) => s.id === id);
      return rec ? rec.screenshot : null;
    }
    const r = await sbRequest(
      "GET",
      "/rest/v1/submissions?id=eq." + encodeURIComponent(id) + "&select=screenshot&limit=1"
    );
    if (!Array.isArray(r.data) || !r.data.length) return null;
    return r.data[0].screenshot || null;
  },

  async setDecision(id, val) {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      const rec = localSubmissions.find((s) => s.id === id);
      if (!rec) return false;
      rec.decision = val;
      await persistLocal();
      return true;
    }
    const r = await sbRequest(
      "PATCH",
      "/rest/v1/submissions?id=eq." + encodeURIComponent(id),
      { decision: val },
      { Prefer: "return=representation" }
    );
    return Array.isArray(r.data) && r.data.length > 0;
  },

  async clear() {
    if (!USE_SUPABASE) {
      ensureLocalLoaded();
      localSubmissions = [];
      await persistLocal();
      return;
    }
    await sbRequest("DELETE", "/rest/v1/submissions?id=neq.__none__");
  }
};

/* ---------------- 筛选规则（与文档一致） ---------------- */
const GENERIC = /^(怎么|如何|怎样|咋|到底)?(创业|做生意|赚钱|搞钱|暴富)[?？!！。.~～\s]*$/;

function screen(sub) {
  const reasons = [];
  let level = "normal";
  const q1t = (sub.question1 || "").trim();
  const q2t = (sub.question2 || "").trim();
  const bothEmpty = q1t === "" && q2t === "";
  const bothGeneric = GENERIC.test(q1t) && GENERIC.test(q2t);

  if (sub.q1 === "C") { level = "reject"; reasons.push("第1题选C"); }
  if (sub.q2 === "D") { level = "reject"; reasons.push("第2题选D"); }
  if (bothEmpty) { level = "reject"; reasons.push("两道提问全部空白"); }
  else if (bothGeneric) { level = "reject"; reasons.push("两道提问疑似空话"); }

  if (level !== "reject") {
    const substantive = q1t.length >= 10 && q2t.length >= 10 && !GENERIC.test(q1t) && !GENERIC.test(q2t);
    if (sub.q1 === "A" && sub.q2 === "A" && substantive) { level = "priority"; reasons.push("优先录取池"); }
  }

  if (level === "normal") {
    if (sub.q1 === "D") { level = "downgrade"; reasons.push("第1题选D"); }
    if (sub.q2 === "C") { level = "downgrade"; reasons.push("第2题选C"); }
    if (!bothEmpty && (q1t.length < 8 || q2t.length < 8 || GENERIC.test(q1t) || GENERIC.test(q2t))) {
      level = "downgrade"; reasons.push("提问过于空泛");
    }
  }
  if (!reasons.length) reasons.push("—");
  return { level, reasons };
}

const LEVEL_TEXT = { reject: "一票否决", priority: "优先录取", downgrade: "降优先级", normal: "正常" };

/* ---------------- 提交校验 ---------------- */
function str(v, max) { return typeof v === "string" ? v.trim().slice(0, max) : ""; }

function validateSubmission(b) {
  const errs = [];
  if (!b || typeof b !== "object") return { errs: ["数据格式错误"], rec: null };

  const name = str(b.name, 50);
  const sid = str(b.sid, 30);
  const cls = str(b.cls, 80);
  const phone = str(b.phone, 20);
  const q1 = str(b.q1, 1).toUpperCase();
  const q2 = str(b.q2, 1).toUpperCase();
  const question1 = str(b.question1, 50);
  const question2 = str(b.question2, 50);
  const screenshot = typeof b.screenshot === "string" ? b.screenshot : "";

  if (!name) errs.push("请填写姓名");
  if (!sid) errs.push("请填写学号");
  if (!cls) errs.push("请填写学院班级");
  if (!/^1[3-9]\d{9}$/.test(phone)) errs.push("手机号格式不正确（11 位）");
  if (!["A", "B", "C", "D"].includes(q1)) errs.push("第1题未选择");
  if (!["A", "B", "C", "D"].includes(q2)) errs.push("第2题未选择");
  if (!question1) errs.push("请填写第1个提问");
  if (!question2) errs.push("请填写第2个提问");
  if (!/^data:image\/(jpeg|png|webp|gif);base64,/.test(screenshot)) errs.push("请上传朋友圈转发截图");
  if (screenshot.length > 6 * 1024 * 1024) errs.push("截图过大，请压缩后重试");

  if (errs.length) return { errs, rec: null };
  return { errs: [], rec: { name, sid, cls, phone, q1, q2, question1, question2, screenshot } };
}

/* ---------------- 无状态管理员会话（HMAC-SHA256，Serverless 重启不掉线） ---------------- */
function issueToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 24 * 3600 * 1000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  return payload + "." + sig;
}

function isAuthed(req) {
  const h = req.headers["authorization"] || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const parts = m[1].split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const obj = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof obj.exp === "number" && obj.exp > Date.now();
  } catch (e) {
    return false;
  }
}

/* ---------------- 简易限流（每 IP 每分钟 10 次提交） ---------------- */
const recent = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (recent.get(ip) || []).filter((t) => now - t < 60 * 1000);
  if (arr.length >= 10) { recent.set(ip, arr); return true; }
  arr.push(now);
  recent.set(ip, arr);
  return false;
}

/* ---------------- 工具 ---------------- */
function send(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  res.writeHead(code, headers);
  res.end(body);
}

function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    const len = Number(req.headers["content-length"] || 0);
    if (len > MAX_BODY) return reject(new Error("body_too_large"));
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("body_too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (size === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch (e) { reject(new Error("bad_json")); }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2"
};

const DENY_FILES = new Set(["server.js", "package.json", "package-lock.json", "render.yaml", "vercel.json", "README.md", ".gitignore", ".env"]);
const DENY_DIRS = new Set(["data", "node_modules", ".git", "api", "lib"]);

function serveStatic(res, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split("?")[0]); } catch (e) { res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Bad Request"); return; }
  if (p === "/") p = "/index.html";
  const rel = path.normalize(p).replace(/^[\\/]+/, "");
  if (rel.split(/[\\/]/).some((s) => s === "..")) { res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Forbidden"); return; }
  if (DENY_FILES.has(path.basename(rel)) || DENY_DIRS.has(rel.split(/[\\/]/)[0])) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("404 Not Found"); return;
  }
  const candidates = [path.join(PUBLIC_DIR, rel), path.join(ROOT_DIR, rel)];
  let filePath = null;
  for (const c of candidates) {
    try { if (fs.existsSync(c) && fs.statSync(c).isFile()) { filePath = c; break; } } catch (e) {}
  }
  if (!filePath) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("404 Not Found"); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("404 Not Found"); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}

/* ---------------- 统一请求入口 ---------------- */
async function handleRequest(req, res, options = {}) {
  const reqUrl = new URL(req.url, "http://localhost");
  const p = reqUrl.pathname;

  try {
    // 公开：提交问卷
    if (p === "/api/submit" && req.method === "POST") {
      const fwd = req.headers["x-forwarded-for"];
      const ip = (typeof fwd === "string" ? fwd.split(",")[0].trim() : "") || req.socket.remoteAddress || "unknown";
      if (rateLimited(ip)) return send(res, 429, { ok: false, error: "提交过于频繁，请稍后再试" });
      const currentCount = await store.count();
      if (currentCount >= MAX_SUBMISSIONS) return send(res, 409, { ok: false, error: "报名人数已满，感谢关注！" });
      let body;
      try { body = await readJsonBody(req); }
      catch (e) { return send(res, 400, { ok: false, error: e.message === "body_too_large" ? "上传数据过大" : "请求格式错误" }); }
      const { errs, rec } = validateSubmission(body);
      if (errs.length) return send(res, 400, { ok: false, errors: errs });
      rec.id = Date.now().toString(36) + crypto.randomBytes(4).toString("hex");
      rec.time = Date.now();
      rec.decision = "";
      await store.insert(rec);
      console.log("[submit] 新报名：" + rec.name + " / " + rec.sid);
      return send(res, 200, { ok: true });
    }

    // 公开：健康检查
    if (p === "/api/health" && req.method === "GET") {
      const count = await store.count();
      return send(res, 200, { ok: true, count, storage: USE_SUPABASE ? "supabase" : "local" });
    }

    // 公开：名额状态
    if (p === "/api/status" && req.method === "GET") {
      const count = await store.count();
      return send(res, 200, { ok: true, count, max: MAX_SUBMISSIONS, full: count >= MAX_SUBMISSIONS });
    }

    // 管理员登录
    if (p === "/api/admin/login" && req.method === "POST") {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(res, 400, { ok: false }); }
      if (typeof body.password === "string" && body.password === ADMIN_PASSWORD) {
        return send(res, 200, { ok: true, token: issueToken() });
      }
      return send(res, 401, { ok: false, error: "密码错误" });
    }

    // 公开：静态文件（仅本地 server.js 模式需要；Vercel 由 CDN 直接托管静态文件）
    if (req.method === "GET" && !p.startsWith("/api/")) {
      if (options.serveStatic !== false) return serveStatic(res, p);
      return send(res, 404, { ok: false, error: "Not Found" });
    }

    // 以下为受保护的管理接口
    if (!isAuthed(req)) return send(res, 401, { ok: false, error: "未登录或会话已过期" });

    if (p === "/api/admin/list" && req.method === "GET") {
      const rows = await store.listMeta();
      const list = rows.map((s) => ({
        id: s.id, time: s.time, name: s.name, sid: s.sid, cls: s.cls, phone: s.phone,
        q1: s.q1, q2: s.q2, question1: s.question1, question2: s.question2,
        hasShot: s.hasShot, decision: s.decision,
        screen: screen(s)
      }));
      return send(res, 200, { ok: true, list });
    }

    if (p === "/api/admin/screenshot" && req.method === "GET") {
      const id = reqUrl.searchParams.get("id") || "";
      const shot = await store.getScreenshot(id);
      if (!shot) { res.writeHead(404); res.end("not found"); return; }
      const m = shot.match(/^data:(image\/[a-z+]+);base64,(.*)$/);
      if (!m) { res.writeHead(400); res.end("bad image"); return; }
      const buf = Buffer.from(m[2], "base64");
      res.writeHead(200, { "Content-Type": m[1], "Cache-Control": "no-store" });
      res.end(buf);
      return;
    }

    if (p === "/api/admin/decision" && req.method === "POST") {
      let body;
      try { body = await readJsonBody(req); } catch (e) { return send(res, 400, { ok: false }); }
      const id = typeof body.id === "string" ? body.id : "";
      const val = body.decision === "pass" || body.decision === "reject" ? body.decision : "";
      const found = await store.setDecision(id, val);
      if (!found) return send(res, 404, { ok: false, error: "记录不存在" });
      return send(res, 200, { ok: true });
    }

    if (p === "/api/admin/clear" && req.method === "POST") {
      await store.clear();
      return send(res, 200, { ok: true });
    }

    if (p === "/api/admin/export" && req.method === "GET") {
      const rowsMeta = await store.listMeta();
      const head = ["提交时间", "姓名", "学号", "学院班级", "联系电话", "第1题", "第2题", "嘉宾提问1", "嘉宾提问2", "是否上传截图", "自动判定", "判定原因", "人工决定"];
      const rows = [head];
      for (const s of rowsMeta) {
        const sc = screen(s);
        const d = s.decision === "pass" ? "通过" : s.decision === "reject" ? "淘汰" : "待审核";
        rows.push([
          new Date(s.time).toLocaleString("zh-CN", { hour12: false }),
          s.name, s.sid, s.cls, s.phone, s.q1, s.q2, s.question1, s.question2,
          s.hasShot ? "是" : "否", LEVEL_TEXT[sc.level], sc.reasons.join("；"), d
        ]);
      }
      const csv = "\ufeff" + rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(",")).join("\r\n");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="shangchuang_' + new Date().toISOString().slice(0, 10) + '.csv"'
      });
      res.end(csv);
      return;
    }

    send(res, 404, { ok: false, error: "Not Found" });
  } catch (e) {
    console.error("[error]", e);
    try { send(res, 500, { ok: false, error: "服务器错误" }); } catch (_) {}
  }
}

module.exports = {
  handleRequest,
  ADMIN_PASSWORD,
  MAX_SUBMISSIONS,
  USE_SUPABASE
};
