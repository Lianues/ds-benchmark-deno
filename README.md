# DeepSeek API 性能监控（Deno 版）

> **同等功能的 Python 项目在 `../ds-benchmark/`**
>
> 这是用 TypeScript + Deno 重写的版本，零依赖管理（不用 pip/venv），单文件可执行部署。

## ✨ 特性

- ⚡ **零依赖管理** — Deno 原生支持 TypeScript、`fetch`、`Deno.serve`，全部内置
- 🚀 **流式 API 测量** — 真实测量首字时间 (TTFT)、内容 TPS、思维链 TPS
- 📊 **可视化仪表盘** — 4 个图表 + 卡片 + 24h 统计 + 历史表格
- 🔄 **定时并发测试** — 默认每 10 分钟，两个模型并行各 3 次（共 6 个并发请求）
- 💾 **SQLite 持久化** — 数据本地存储，重启不丢
- 🎨 **明暗主题自适应** — 跟随系统

## 📦 文件结构

```
ds-benchmark-deno/
├── deno.json          # Deno 配置 + 任务
├── main.ts            # 入口
├── core.ts            # 流式 API 调用 + 性能指标计算
├── database.ts        # SQLite 操作（@db/sqlite）
├── scheduler.ts       # 定时调度器
├── server.ts          # HTTP 服务器（Deno.serve）
├── static/
│   └── index.html     # 仪表盘前端
├── data/
│   └── benchmark.db   # SQLite 数据库（自动创建）
├── .env.example
└── README.md
```

## 🛠 安装 Deno

```bash
# Windows (PowerShell)
irm https://deno.land/install.ps1 | iex

# macOS / Linux
curl -fsSL https://deno.land/install.sh | sh
```

要求 **Deno 1.40+**（用了 `--env-file` 和 `import.meta.dirname`）。

## 🚀 启动

```bash
cd ds-benchmark-deno

# 1. 配置 API Key
cp .env.example .env
# 编辑 .env: DS_API_KEY=sk-xxxxxxxx

# 2. 启动
deno task start
```

打开 <http://localhost:8088> 查看仪表盘。

## 🔧 命令

```bash
# 默认启动
deno task start

# 自定义参数
deno task start --port 8080 --interval 5

# 不立即测试（等下个周期）
deno task start --no-immediate

# 只测一次，不开 web（开发用）
deno task start --port 0  # 端口为 0 ... 不支持，请用 Python 版

# 开发模式（文件改动自动重启）
deno task dev
```

## ⚙ 命令行选项

| 选项 | 默认 | 说明 |
|------|------|------|
| `-k, --api-key` | 从 `.env` 读 | DeepSeek API Key |
| `-p, --port` | 8088 | Web 端口 |
| `-i, --interval` | 10 | 测试间隔（分钟） |
| `--parallel` | 3 | 每模型并行调用数 |
| `--no-immediate` | false | 启动时不立即测试 |
| `--prompt` | 内置散文 prompt | 自定义测试 prompt |
| `-h, --help` | — | 显示帮助 |

## 🌐 部署到 VPS

```bash
# 1. 上传代码
scp -r ds-benchmark-deno user@vps:~/

# 2. SSH 到 VPS，安装 Deno（如未装）
curl -fsSL https://deno.land/install.sh | sh

# 3. 配置
cd ~/ds-benchmark-deno
cp .env.example .env
nano .env  # 填 DS_API_KEY

# 4. 用 tmux 后台运行
tmux new -s ds-benchmark
deno task start
# Ctrl+B 然后 D 离开 tmux 不停止服务
# tmux attach -t ds-benchmark 重新进入
```

或者用 systemd / pm2 / docker 等方式管理。

## 🔐 权限说明

`deno task start` 实际执行：

```
deno run \
  --allow-net \           # 访问 DeepSeek API + 监听端口
  --allow-read \          # 读静态文件 + 数据库
  --allow-write \         # 写数据库
  --allow-env \           # 读环境变量
  --allow-ffi \           # SQLite native binding
  --env-file=.env \       # 加载 .env
  main.ts
```

如果不想给那么宽的权限，可以收紧：
- `--allow-net=api.deepseek.com,0.0.0.0:8088`
- `--allow-read=./static,./data,./.env`
- `--allow-write=./data`

## 🆚 与 Python 版的差异

| 项 | Python 版 | Deno 版 |
|----|----------|---------|
| 运行时 | Python 3.9+ | Deno 1.40+ |
| 依赖 | `pip install httpx rich` | 零（@db/sqlite 自动下载） |
| HTTP 客户端 | httpx (流式) | 原生 fetch + ReadableStream |
| HTTP 服务器 | http.server (ThreadingMixIn) | Deno.serve |
| 数据库 | sqlite3 (标准库) | @db/sqlite (jsr) |
| 调度器 | threading + ThreadPoolExecutor | setTimeout + Promise.all |
| 并发模型 | 多线程 | 单线程事件循环 |
| 数据库文件 | 100% 兼容（同 schema） | 100% 兼容（同 schema） |

✅ 两个版本可以共用同一个 `benchmark.db` 数据库（仅切换运行时）。

## 🐛 故障排查

**Q: 启动报 `Module not found "@db/sqlite"`**
A: 第一次运行 Deno 会自动下载，需要联网。如果在墙内可设代理：
```bash
export HTTPS_PROXY=http://127.0.0.1:7890
deno task start
```

**Q: SQLite 报权限错误**
A: 确保 `data/` 目录可写。

**Q: Ctrl+C 卡住**
A: 正常情况下应该 1 秒内退出。如果卡住，可强制 `kill -9`。

## 📝 License

MIT
