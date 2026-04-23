# DeepSeek API 性能监控（Deno Deploy 版）

部署到 [Deno Deploy](https://deno.com/deploy) 的无服务器版本。

- 🚀 **零运维** — Deno Deploy 全球边缘网络
- ⏰ **Deno Cron 调度** — 平台级 cron，无需后台进程
- 💾 **Deno KV 存储** — 内置键值数据库，免费额度 1GB
- 🌍 **浏览器时区** — 时间戳全部 UTC ISO 8601，前端按浏览器本地时区显示
- 🆓 **免费部署** — Deno Deploy 免费版可跑（cron + KV 都包含）

## 📦 文件结构

```
ds-benchmark-deploy/
├── deno.json          # Deno 配置
├── main.ts            # 入口（Deno.serve + Deno.cron）
├── core.ts            # 流式 API 调用 + 性能指标
├── kv.ts              # Deno KV 数据层
├── cron.ts            # 调度任务逻辑
├── static/
│   └── index.html     # 仪表盘前端
└── README.md
```

## 🚀 部署到 Deno Deploy

### 方式 A：通过 GitHub（推荐）

1. **推送代码到 GitHub**
   ```bash
   cd ds-benchmark-deploy
   git init
   git add .
   git commit -m "Initial deploy"
   git branch -M main
   git remote add origin https://github.com/YOUR_NAME/ds-benchmark-deploy.git
   git push -u origin main
   ```

2. **在 Deno Deploy 创建项目**
   - 打开 <https://dash.deno.com>
   - 点 "New Project" → 选 "Deploy from GitHub"
   - 选刚才的 repo
   - **Entrypoint**: `main.ts`
   - **Install Step**: 留空
   - 点 "Create & Deploy"

3. **配置环境变量**
   - 进入项目 → **Settings** → **Environment Variables**
   - 添加：
     - `DS_API_KEY` = `sk-你的key`
     - （可选）`CRON_SCHEDULE` = `*/10 * * * *`（cron 表达式）
     - （可选）`PARALLEL` = `3`
   - 保存后会自动重新部署

4. **首次手动触发测试（可选）**
   ```
   GET https://你的项目.deno.dev/api/run-now
   ```
   （否则要等到下个 cron 时间点才有数据）

5. **打开仪表盘**
   ```
   https://你的项目.deno.dev/
   ```

### 方式 B：通过 deployctl 命令行

```bash
deno install -A jsr:@deno/deployctl --global

cd ds-benchmark-deploy
deployctl deploy --project=ds-benchmark --prod main.ts

# 设置环境变量后会自动重新部署
```

## 🏃 本地开发

本地也能跑（Deno 1.40+），但要明白：
- **Deno KV 本地** = SQLite 文件 (`.deno/kv` 或临时目录)
- **Deno Cron 本地** = 本地 setTimeout 模拟

```bash
# 本地启动（需要先 export DS_API_KEY）
export DS_API_KEY=sk-xxxx
deno task dev   # 自动重启

# 打开 http://localhost:8000  (Deno.serve 默认端口)
```

## ⚙ 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `DS_API_KEY` | — | DeepSeek API Key（必需） |
| `CRON_SCHEDULE` | `*/10 * * * *` | Cron 表达式（[语法](https://crontab.guru/)） |
| `PARALLEL` | `3` | 每模型并行调用数 |

## 🌐 API 路由

| 路径 | 说明 |
|------|------|
| `GET /` | 仪表盘 HTML |
| `GET /api/run-now` | 手动触发一次测试（异步） |
| `GET /api/status` | 调度器状态 |
| `GET /api/latest` | 各模型最新一批结果 |
| `GET /api/batches?model=&limit=200` | 批次历史 |
| `GET /api/runs?batch_id=xxx` | 批次详情 |
| `GET /api/stats?model=&hours=24` | N 小时统计 |
| `GET /api/chart-data?hours=24` | 图表数据 |

## ⏰ Cron 表达式示例

| 表达式 | 含义 |
|--------|------|
| `*/10 * * * *` | 每 10 分钟（默认） |
| `*/5 * * * *` | 每 5 分钟 |
| `0 * * * *` | 每小时整点 |
| `0 */2 * * *` | 每 2 小时 |
| `0 0 * * *` | 每天 0 点 (UTC) |

> ⚠️ Deno Deploy 的 cron 用 **UTC 时区**。

## 💰 Deno Deploy 免费额度

| 资源 | 免费额度 |
|------|---------|
| 请求数 | 1,000,000/月 |
| Cron 调用 | 包含在请求数内 |
| KV 存储 | 1GB |
| KV 读取 | 15M/月 |
| KV 写入 | 1M/月 |

每 10 分钟跑一次测试 = 144 次/天 = 4,320 次/月，完全在免费范围内。

## 🆚 与其他版本对比

| 项 | Python (`ds-benchmark/`) | Deno 自托管 (`ds-benchmark-deno/`) | **Deno Deploy (`ds-benchmark-deploy/`)** |
|----|--------------------------|------------------------------------|----------------------------------------|
| 运行平台 | VPS | VPS | **Deno Deploy** |
| 数据库 | SQLite (本地) | SQLite (本地) | **Deno KV (云端)** |
| 调度器 | threading + sleep | setTimeout | **Deno.cron** |
| 部署 | tmux + python3 | tmux + deno | **git push** |
| 运维 | 自己管 | 自己管 | **零运维** |
| 持久化 | 文件 | 文件 | KV 全球复制 |

## 🐛 故障排查

**Q: 部署后没数据？**
A: cron 要等到下个时间点才会触发。可以先访问 `/api/run-now` 手动跑一次。

**Q: 报错 `DS_API_KEY 未设置`？**
A: 在 Deno Deploy Dashboard → Settings → Environment Variables 添加。

**Q: 时间显示不对？**
A: 数据全部用 UTC ISO 存储，前端 `fmtTime()` 会自动转浏览器本地时区。如果还有问题，清浏览器缓存。

**Q: Cron 没按时触发？**
A: 检查 cron 表达式是否合法（用 [crontab.guru](https://crontab.guru/) 验证）。Deno Deploy 用 UTC 时区。

**Q: KV 数据怎么清空？**
A: Deno Deploy Dashboard → 项目 → KV 标签页 → 可以浏览/删除。
