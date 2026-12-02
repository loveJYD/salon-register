/* 商创沙龙报名系统 · 本地 / 传统 Node.js 入口（零依赖） */
"use strict";

const http = require("http");
const { handleRequest, ADMIN_PASSWORD, MAX_SUBMISSIONS, USE_SUPABASE } = require("./lib/app");

const PORT = Number(process.env.PORT) || 3000;

const server = http.createServer((req, res) => {
  handleRequest(req, res, { serveStatic: true });
});

server.listen(PORT, () => {
  console.log("==============================================");
  console.log(" 商创沙龙报名系统已启动");
  console.log(" 问卷地址:  http://localhost:" + PORT + "/");
  console.log(" 管理后台:  http://localhost:" + PORT + "/admin.html");
  console.log(" 数据存储:  " + (USE_SUPABASE ? "Supabase（云端持久化）" : "本地 JSON 文件（data/submissions.json）"));
  console.log(" 管理员密码: " + (ADMIN_PASSWORD === "change-me-2026" ? "change-me-2026（请用环境变量 ADMIN_PASSWORD 修改）" : "（已从环境变量读取）"));
  console.log(" 名额上限: " + MAX_SUBMISSIONS + " 人");
  console.log("==============================================");
});
