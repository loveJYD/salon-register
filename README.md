# 商创沙龙报名系统

浙工商创协「商创沙龙报名」问卷网站：前端问卷 + 后端服务 + 带密码的管理后台。数据集中保存在服务器，报名者通过公开链接填写，答案统一汇总。

## 技术特点

- **零依赖**：仅用 Node.js 内置模块，无需 `npm install`，无需编译任何原生包。
- 数据保存在服务器本地 `data/submissions.json`（原子写入，避免损坏）。
- 内置报名筛选规则（一票否决 / 降优先级 / 优先录取池）。
- 管理后台带密码保护，支持查看截图、人工标记、导出 CSV（Excel 可打开）。

## 目录结构

```
salon-survey/
├── server.js          后端服务（入口）
├── package.json
├── public/
│   ├── index.html     报名问卷页（前端）
│   └── admin.html     管理后台页
└── data/              报名数据（首次运行自动生成）
    └── submissions.json
```

## 本地运行

需要已安装 Node.js 16 及以上版本。

```bash
cd salon-survey
node server.js
```

然后浏览器打开：

- 问卷页：<http://localhost:3000/>
- 管理后台：<http://localhost:3000/admin.html>
- 默认管理员密码：`change-me-2026`（务必修改，见下）

## 修改管理员密码

通过环境变量设置（推荐，避免密码写死在代码里）：

```bash
# Windows (PowerShell)
$env:ADMIN_PASSWORD="你的强密码"; node server.js

# Linux / macOS
ADMIN_PASSWORD=你的强密码 node server.js
```

也可修改端口：`PORT=8080 node server.js`（默认 3000）。

## 部署到公网（获得公开链接）

问卷要能被外网访问，需要把它部署到一台有公网地址的服务器。任选其一：

### 方案 A：云托管平台（推荐，最省事）

把整个 `salon-survey` 目录上传到一个支持 Node.js 的平台，并设置环境变量 `ADMIN_PASSWORD`。

- **Render**：新建 Web Service → 连接仓库或上传 → Build Command 留空 / `npm start`，Start Command `node server.js`，环境变量加 `ADMIN_PASSWORD`。免费额度即可。
- **Railway**：同理，选择 Node 环境，设置 `ADMIN_PASSWORD`。
- 部署完成后平台会给你一个 `https://xxx.onrender.com` 之类的公开链接，把 `/` 发给报名者、`/admin.html` 自己用即可。

### 方案 B：自购云服务器（VPS）

1. 把目录上传到服务器（如通过 Git、scp）。
2. 服务器安装 Node.js 16+。
3. 运行：`ADMIN_PASSWORD=强密码 PORT=3000 node server.js`
4. 用反向代理（Nginx / Caddy）把 80/443 端口转发到 3000，并配置域名 + HTTPS（HTTPS 必须，否则微信内打开会提示不安全）。

示例 Nginx 关键配置：

```nginx
server {
    listen 80;
    server_name your-domain.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        client_max_body_size 10m;
    }
}
```

> 提示：截图以 base64 上传，单次请求可达几 MB，务必设置 `client_max_body_size`（默认 1m 会拒绝大图）。

## 常见问题

- **报名数据在哪？** 服务器 `data/submissions.json`。备份/迁移直接复制这个文件即可。
- **如何备份？** 管理后台点「导出 CSV」；或直接复制 `data/submissions.json`。
- **忘记管理员密码？** 密码是启动时环境变量 `ADMIN_PASSWORD`，重新用正确密码启动即可；不是存在数据里的。
- **清空数据？** 管理后台「清空全部数据」按钮。

## 安全说明

- 本项目为轻量内部报名工具，管理后台仅有「密码 + 会话令牌」保护，未做复杂权限体系。
- 请务必修改默认密码，并优先使用 HTTPS 部署。
- 若面向大量公网用户，建议再加验证码 / 网关限流等防护。
