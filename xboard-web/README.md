# xboard-web 部署说明

官网、文档、定价页和管理后台（用户、连接、广告、访问统计、安装包发布）。独立 Vite + Node 项目，和桌面端共用同一套 MySQL。

Xboard Free 可以离线使用。桌面端开发环境默认连接 `http://localhost:5174`，发布版默认不连接后台。启用自建服务请在启动或构建桌面端前设置 `XB_API_BASE`。本分支关闭公开下单和兑换，保留原有订单与套餐记录。旧套餐配置不限制免费版连接。新部署无需配置支付网关。

---

## 架构

```
浏览器 ──► Nginx :443 ──► node server.mjs :8080
                              │
                              ├─ /api/*     管理接口（server/admin.ts）
                              ├─ /*         SPA 静态文件（dist/）
                              └─ MySQL      XB_DB_*（建议阿里云 RDS）
安装包文件保存在 data/releases/
```

生产环境一个 Node 进程同时提供静态站和 API，前面建议用 Nginx / 宝塔反代 HTTPS。

---

## 环境要求

- Node.js 18+
- 能访问的 MySQL 8（utf8mb4），库名建议 `xboard`
- 开放 80 / 443；Node 默认只监听本机或内网 `8080`

首次部署请先用 MySQL 客户端执行 [db/xboard.sql](../db/xboard.sql)，创建 `xboard` 库和表。若自定义库名，请同步修改脚本中的 `CREATE DATABASE`、`USE` 和 `.env` 中的 `XB_DB_NAME`。脚本可重复执行，已有表保持原样。

后台连接时要求数据库已存在。首次请求 API 时会补齐缺失的表、字段和默认配置。没有管理员时会创建 `admin` 账号，初始密码取自环境变量 `XB_ADMIN_INIT_PASS`（若未设置则随机生成并在服务端日志中打印一次）。

登录 `/admin` 后立刻改掉这个密码。全部必填环境变量示例见 [.env.example](.env.example)。

---

## 环境变量

本地开发时将 `.env.example` 复制为 `.env` 并填写数据库账号和密码。生产服务 `node server.mjs` 优先读取 `.env.production`，存在时不再混入开发配置。文件缺失时兼容原有的 `.env.local` 和 `.env`。系统环境变量始终优先。配置修改后请重启服务。生产部署时请设置自己的 `XB_PUBLIC_URL` 与 `XB_CORS_ORIGINS`，并按需配置邮件、支付和图床。飞书通知默认没有推送地址，启用时在管理后台填写自己的机器人 Webhook。已有部署请检查后台保存的地址。

也可以在运行目录导出环境变量，或写进 systemd / 宝塔环境配置。**不要把真实密码提交进 git。**

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `XB_PORT` / `PORT` | `8080` | 监听端口 |
| `XB_HOST` | `0.0.0.0` | 监听地址 |
| `XB_DIST_DIR` | `dist` | 前端构建目录 |
| `XB_RELEASE_DIR` | `data/releases` | 安装包落盘目录，需持久化 |
| `XB_DB_HOST` | `127.0.0.1` | MySQL 主机 |
| `XB_DB_PORT` | `3306` | MySQL 端口 |
| `XB_DB_USER` | 无 | 数据库用户，必填 |
| `XB_DB_PASS` | | 数据库密码，生产必须显式设置 |
| `XB_DB_NAME` | `xboard` | 库名 |
| `XB_IMG_KEY` | | 星云图服务端密钥，用于广告图和反馈截图。未设置时仍可提交文字反馈 |

---

## 本地开发

| 桌面端 | 配套后台 | 注册方式 |
| --- | --- | --- |
| `npm run tauri dev` | 本地 `npm run dev` | 邮箱、密码、确认密码，无需邮件服务 |
| `npm run tauri prod`、`npm run tauri pro` 或正式安装包 | 生产构建后运行 `npm start` | 邮箱、密码、4 位邮箱验证码 |

后台独立决定注册方式，两个注册接口都执行同样的校验。生产环境需配置 SMTP 并部署最新服务端，不能直接对外开放 Vite 开发服务。找回密码在两种环境下都需要邮箱验证码。若覆盖 `XB_API_BASE`，请确保客户端和目标后台的注册方式一致。

```bash
cd xboard-web
npm install
npm run dev
```

开发地址：`http://localhost:5174`。`/api` 由 Vite 插件转发到同一套 `admin.ts`。

预览生产包：

```bash
npm run build
npm run preview   # 4174，同样带 /api
```

---

## 生产构建与启动

在仓库的 `xboard-web/` 目录：

```bash
npm install
npm run build
```

`build` 会：

1. `vue-tsc` 类型检查
2. `vite build` 输出 `dist/`
3. 把 `server/prod.ts` 打成 `server.mjs`

启动：

```bash
export XB_DB_HOST=你的RDS主机
export XB_DB_PORT=3306
export XB_DB_USER=xboard
export XB_DB_PASS='强密码'
export XB_DB_NAME=xboard
export XB_PORT=8080

npm start
# 等价于：node server.mjs
```

看到类似输出即成功：

```
Xboard web 已启动 http://0.0.0.0:8080
静态目录 .../dist
```

本机先 `curl -I http://127.0.0.1:8080/` 确认 200，再配反代。

需要拷到服务器时，至少带上：

```
dist/
server.mjs
package.json
package-lock.json
node_modules/     # 或在服务器再 npm install --omit=dev
data/releases/    # 已有安装包时一起拷，避免丢发版文件
```

`server.mjs` 依赖 `mysql2`，服务器必须能 `require` / `import` 到它（完整 `npm install` 或带上 `node_modules`）。

---

## systemd 常驻（推荐）

`/etc/systemd/system/xboard-web.service`：

```ini
[Unit]
Description=Xboard website and admin
After=network.target

[Service]
Type=simple
User=www
WorkingDirectory=/opt/xboard-web
Environment=NODE_ENV=production
Environment=XB_PORT=8080
Environment=XB_HOST=127.0.0.1
Environment=XB_DIST_DIR=dist
Environment=XB_RELEASE_DIR=data/releases
Environment=XB_DB_HOST=rm-xxxx.mysql.rds.aliyuncs.com
Environment=XB_DB_PORT=3306
Environment=XB_DB_USER=xboard
Environment=XB_DB_PASS=请改成真实密码
Environment=XB_DB_NAME=xboard
ExecStart=/usr/bin/node server.mjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now xboard-web
sudo journalctl -u xboard-web -f
```

宝塔可用「Node 项目」指向 `server.mjs`，启动文件选 `server.mjs`，运行目录选站点根，环境变量按上表填写。不要用 `npm run dev` 跑生产。

---

## Nginx 反代

Node 只监听 `127.0.0.1:8080`，证书和域名交给 Nginx：

```nginx
server {
    listen 80;
    server_name xboard.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name xboard.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`client_max_body_size` 要够大，后台上传 dmg / exe 才会过。

SPA 路由（`/pricing`、`/admin` 等）由 Node 回退到 `index.html`，Nginx **不要**再单独 `try_files` 到静态目录，一律反代即可。

---

## 数据与发版文件

| 路径 | 是否进 git | 说明 |
| --- | --- | --- |
| `dist/` | 否 | 每次 `npm run build` 生成 |
| `server.mjs` | 否（根 `.gitignore` 已忽略） | 每次 build 生成 |
| `data/releases/` | 否 | 后台上传的安装包，**更新代码时不要删** |
| MySQL | 远程 | 用户、广告、访问、发版元数据 |

更新站点建议流程：

```bash
cd /opt/xboard-web
git pull          # 或 rsync 新代码
npm install
npm run build
sudo systemctl restart xboard-web
```

只替换 `dist/` 和 `server.mjs` 也可以，只要 `data/releases/` 和数据库不动。

---

## 后台入口

- 官网：`https://你的域名/`
- 管理后台：`https://你的域名/admin/login`

管理员账号见上文。`xb_users.role = admin` 才能进后台。

---

## 常见问题

**页面 502 / 打不开**  
先看 `journalctl -u xboard-web`。多半是 Node 没起来，或 Nginx 反代端口不是 `8080`。

**接口报连接云端 / 连接数据库失败**  
检查 `XB_DB_*`、RDS 白名单是否包含这台服务器出口 IP。

**刷新 `/admin` 或 `/docs` 404**  
确认流量都进了 Node，而不是 Nginx 直接指到某个静态目录。

**发版后下载 404**  
`XB_RELEASE_DIR` 指向的目录里没有对应文件，或更新时把 `data/` 覆盖掉了。

**桌面端仍能登录，但官网挂了**  
正常。客户端不经过本服务。反过来：本服务起来了，桌面端仍直连 RDS，两边库要是同一套。

## 问题反馈

官网页脚和使用文档中的「问题反馈」可匿名提交。服务端初始化时自动创建 MySQL 表 `xb_feedback`，保存正文、可选联系方式、截图链接与提交时间。管理员登录后可在 `/admin/feedback` 分页查看。

每条反馈可附一张不超过 5 MB 的 PNG、JPEG 或 WebP 图片。请在服务端配置 `XB_IMG_KEY` 并重启服务。截图由服务端转发至星云图，反向代理需允许至少 7 MB 的 JSON 请求体。

## 官网社区设置

管理员登录后打开 `/admin/community`，填写 GitHub 和码云的 HTTPS 仓库地址，例如 `https://github.com/组织名/仓库名`。官网通过 GitHub 公开接口加载 Star 数和贡献者，接口不可用时仍能打开仓库。

在同一页添加 QQ 群或微信群，可填写中英文群名、QQ 群号、HTTPS 邀请链接或二维码。上传的 PNG、JPEG、WebP 图片每张最多 512 KB，随配置存入 MySQL 的 `xb_community` 表。调整顺序或隐藏群后保存，刷新官网 `/community` 即可查看。首次初始化使用现有的 `/wechat-group.jpg`，微信群二维码过期后请及时更换。

## 贡献者证书与反馈

官网 `/contributors` 从社区设置读取 GitHub 仓库。公开统计和名单无需登录。要启用证书，请在 GitHub 创建 OAuth App，在服务端环境或 xboard-web/.env.production 配置以下变量，并重启服务。不要把密钥写入前端变量或提交到仓库。

- `XB_GITHUB_CLIENT_ID` 和 `XB_GITHUB_CLIENT_SECRET` 对应 OAuth App 的客户端 ID 和密钥。
- `XB_GITHUB_CALLBACK` 默认为 `https://xboard.com.cn/api/contributors/callback`，必须与 OAuth App 回调地址一致。本地调试可用 `http://localhost:5174/api/contributors/callback`。

验证成功且 GitHub 能查到本人的提交或已合并 PR 时，可在 15 分钟内打印证书或保存 PDF。提交数取自 GitHub 默认分支。GitHub API 限流时部分统计可能暂不可用。

官网 `/feedback` 提交的问题可在 `/admin/feedback` 管理。

## 许可证

Xboard 采用 **MIT + NO CLAUDE License (MITNC-1.0)** 发布。完整文本见 [LICENSE](../LICENSE)，SPDX 标识符为 `LicenseRef-MITNC-1.0`。
