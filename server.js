/* 商创沙龙报名系统 · 后端服务（零依赖 Node.js） */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-me-2026";
const MAX_SUBMISSIONS = Number(process.env.MAX_SUBMISSIONS) || 150;
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "submissions.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY = 8 * 1024 * 1024; // 8MB（截图以压缩后 base64 上传）

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------------- 数据读写（原子写，串行化） ---------------- */
let submissions = loadData();
let writeQueue = Promise.resolve();

function loadData() {
  try {
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function persist() {
  writeQueue = writeQueue.then(() => new Promise((resolve) => {
    const tmp = DATA_FILE + "." + process.pid + ".tmp";
    fs.writeFile(tmp, JSON.stringify(submissions), "utf8", (err) => {
      if (err) { console.error("[persist] write error:", err.message); resolve(); return; }
      fs.rename(tmp, DATA_FILE, (err2) => {
        if (err2) console.error("[persist] rename error:", err2.message);
        resolve();
      });
    });
  }));
  return writeQueue;
}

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

/* ---------------- 管理员会话 ---------------- */
const sessions = new Map(); // token -> 过期时间戳
function issueToken() {
  const t = crypto.randomBytes(24).toString("hex");
  sessions.set(t, Date.now() + 24 * 3600 * 1000);
  return t;
}
function isAuthed(req) {
  const h = req.headers["authorization"] || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const token = m[1];
  if (sessions.has(token) && sessions.get(token) > Date.now()) return true;
  sessions.delete(token);
  return false;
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

// 不允许对外暴露的文件/目录（保护报名数据与源码）
const DENY_FILES = new Set(["server.js", "package.json", "package-lock.json", "render.yaml", "README.md", ".gitignore", ".env"]);
const DENY_DIRS = new Set(["data", "node_modules", ".git"]);

function serveStatic(res, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split("?")[0]); } catch (e) { res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Bad Request"); return; }
  if (p === "/") p = "/index.html";
  const rel = path.normalize(p).replace(/^[\\/]+/, "");
  if (rel.split(/[\\/]/).some((s) => s === "..")) { res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Forbidden"); return; }
  if (DENY_FILES.has(path.basename(rel)) || DENY_DIRS.has(rel.split(/[\\/]/)[0])) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("404 Not Found"); return;
  }
  // 依次在 public/ 目录和项目根目录查找（兼容文件放在根目录的情况）
  const candidates = [path.join(PUBLIC_DIR, rel), path.join(__dirname, rel)];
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

/* ---------------- 路由 ---------------- */
const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, "http://localhost");
  const p = reqUrl.pathname;

  try {
    // 公开：提交问卷
    if (p === "/api/submit" && req.method === "POST") {
      const ip = req.socket.remoteAddress || "unknown";
      if (rateLimited(ip)) return send(res, 429, { ok: false, error: "提交过于频繁，请稍后再试" });
      if (submissions.length >= MAX_SUBMISSIONS) return send(res, 409, { ok: false, error: "报名人数已满，感谢关注！" });
      let body;
      try { body = await readJsonBody(req); }
      catch (e) { return send(res, 400, { ok: false, error: e.message === "body_too_large" ? "上传数据过大" : "请求格式错误" }); }
      const { errs, rec } = validateSubmission(body);
      if (errs.length) return send(res, 400, { ok: false, errors: errs });
      rec.id = Date.now().toString(36) + crypto.randomBytes(4).toString("hex");
      rec.time = Date.now();
      rec.decision = "";
      submissions.push(rec);
      await persist();
      console.log("[submit] 新报名：" + rec.name + " / " + rec.sid);
      return send(res, 200, { ok: true });
    }

    // 公开：健康检查
    if (p === "/api/health" && req.method === "GET") {
      return send(res, 200, { ok: true, count: submissions.length });
    }

    // 公开：名额状态
    if (p === "/api/status" && req.method === "GET") {
      return send(res, 200, { ok: true, count: submissions.length, max: MAX_SUBMISSIONS, full: submissions.length >= MAX_SUBMISSIONS });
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

    // 公开：静态文件（问卷页、管理后台页等）
    if (req.method === "GET" && !p.startsWith("/api/")) return serveStatic(res, p);

    // 以下为受保护的管理接口
    if (!isAuthed(req)) return send(res, 401, { ok: false, error: "未登录或会话已过期" });

    if (p === "/api/admin/list" && req.method === "GET") {
      const list = submissions.map((s) => ({
        id: s.id, time: s.time, name: s.name, sid: s.sid, cls: s.cls, phone: s.phone,
        q1: s.q1, q2: s.q2, question1: s.question1, question2: s.question2,
        hasShot: !!s.screenshot, decision: s.decision || "",
        screen: screen(s)
      }));
      return send(res, 200, { ok: true, list });
    }

    if (p === "/api/admin/screenshot" && req.method === "GET") {
      const id = reqUrl.searchParams.get("id");
      const rec = submissions.find((s) => s.id === id);
      if (!rec || !rec.screenshot) { res.writeHead(404); res.end("not found"); return; }
      const m = rec.screenshot.match(/^data:(image\/[a-z+]+);base64,(.*)$/);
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
      const rec = submissions.find((s) => s.id === id);
      if (!rec) return send(res, 404, { ok: false, error: "记录不存在" });
      rec.decision = val;
      await persist();
      return send(res, 200, { ok: true });
    }

    if (p === "/api/admin/clear" && req.method === "POST") {
      submissions = [];
      await persist();
      return send(res, 200, { ok: true });
    }

    if (p === "/api/admin/export" && req.method === "GET") {
      const head = ["提交时间", "姓名", "学号", "学院班级", "联系电话", "第1题", "第2题", "嘉宾提问1", "嘉宾提问2", "是否上传截图", "自动判定", "判定原因", "人工决定"];
      const rows = [head];
      for (const s of submissions) {
        const sc = screen(s);
        const d = s.decision === "pass" ? "通过" : s.decision === "reject" ? "淘汰" : "待审核";
        rows.push([
          new Date(s.time).toLocaleString("zh-CN", { hour12: false }),
          s.name, s.sid, s.cls, s.phone, s.q1, s.q2, s.question1, s.question2,
          s.screenshot ? "是" : "否", LEVEL_TEXT[sc.level], sc.reasons.join("；"), d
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
});

server.listen(PORT, () => {
  console.log("==============================================");
  console.log(" 商创沙龙报名系统已启动");
  console.log(" 问卷地址:  http://localhost:" + PORT + "/");
  console.log(" 管理后台:  http://localhost:" + PORT + "/admin.html");
  console.log(" 管理员密码: " + (ADMIN_PASSWORD === "change-me-2026" ? "change-me-2026（请用环境变量 ADMIN_PASSWORD 修改）" : "（已从环境变量读取）"));
  console.log(" 名额上限: " + MAX_SUBMISSIONS + " 人");
  console.log("==============================================");
});
