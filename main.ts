/**
 * DeepSeek API 性能监控服务 - 主入口
 *
 * 启动后:
 *   1. 后台每 N 分钟对 deepseek-chat 和 deepseek-reasoner 各并行测试 K 次
 *   2. 结果存入 SQLite
 *   3. 启动 Web 仪表盘 (默认 8088)
 *
 * 用法:
 *   deno task start                                  # 默认端口 8088, 间隔 10 分钟
 *   deno task start --port 8080 --interval 5
 *   deno task start --no-immediate                   # 启动时不立即测试
 *
 * 环境变量:
 *   DS_API_KEY  — DeepSeek API Key (也可从 .env 读取)
 */

import { parseArgs } from "jsr:@std/cli@^1/parse-args";
import { initDb, getDbPath } from "./database.ts";
import { startScheduler } from "./scheduler.ts";
import { startServer } from "./server.ts";

function getEnv(key: string): string {
  // Deno 1.40+ 的 --env-file=.env 已经把 .env 加载到 Deno.env
  return Deno.env.get(key) ?? "";
}

async function main() {
  const args = parseArgs(Deno.args, {
    string: ["api-key", "prompt"],
    boolean: ["no-immediate"],
    default: {
      port: 8088,
      interval: 10,
      parallel: 3,
      "no-immediate": false,
    },
    alias: {
      "k": "api-key",
      "p": "port",
      "i": "interval",
      "h": "help",
    },
  });

  if (args.help) {
    console.log(`
DeepSeek API 性能监控服务 (Deno 版)

用法:
  deno task start [选项]

选项:
  -k, --api-key <key>     DeepSeek API Key (默认从 DS_API_KEY 环境变量读取)
  -p, --port <port>       Web 端口 (默认 8088)
  -i, --interval <min>    测试间隔分钟 (默认 10)
      --parallel <n>      每模型并行调用数 (默认 3)
      --no-immediate      启动时不立即测试
      --prompt <text>     自定义测试 prompt

示例:
  deno task start                          # 用 .env 中的 DS_API_KEY
  deno task start -k sk-xxx -p 8080 -i 5
`);
    Deno.exit(0);
  }

  // ── API Key ──
  const apiKey = (args["api-key"] as string) || getEnv("DS_API_KEY");
  if (!apiKey) {
    console.error("❌ 请提供 API Key:");
    console.error("   方式 1: deno task start -k sk-xxxx");
    console.error("   方式 2: 在 .env 文件中写入 DS_API_KEY=sk-xxxx");
    console.error("   方式 3: 环境变量 DS_API_KEY=sk-xxxx");
    Deno.exit(1);
  }

  const port = Number(args.port);
  const interval = Number(args.interval);
  const parallel = Number(args.parallel);
  const runImmediately = !args["no-immediate"];
  const prompt = (args.prompt as string) || undefined;

  // ── 初始化 ──
  initDb();

  // ── 启动信息 ──
  console.log();
  console.log("╔══════════════════════════════════════════════════════════╗");
  console.log("║         🚀 DeepSeek API 性能监控服务 (Deno)              ║");
  console.log("╠══════════════════════════════════════════════════════════╣");
  console.log(`║  📊 仪表盘   : http://localhost:${port}`.padEnd(60) + "║");
  console.log(`║  ⏱  测试间隔 : 每 ${interval} 分钟`.padEnd(60) + "║");
  console.log(`║  🔄 并行调用 : 每模型 ${parallel} 次`.padEnd(60) + "║");
  console.log(`║  💾 数据库   : ${getDbPath()}`.padEnd(60) + "║");
  console.log(`║  🏁 立即测试 : ${runImmediately ? "是" : "否"}`.padEnd(60) + "║");
  console.log("╚══════════════════════════════════════════════════════════╝");
  console.log();
  console.log("  按 Ctrl+C 停止服务");
  console.log();

  // ── 启动调度器 ──
  const stopScheduler = startScheduler({
    apiKey,
    prompt,
    intervalMinutes: interval,
    runImmediately,
    parallel,
  });

  // ── 启动 Web 服务器 ──
  const { server, shutdown } = startServer(port);

  // ── 优雅退出 ──
  const handleShutdown = async () => {
    console.log("\n⏹  正在停止服务...");
    stopScheduler();
    try {
      await shutdown();
    } catch {
      // ignore
    }
    console.log("✅ 服务已停止");
    Deno.exit(0);
  };

  Deno.addSignalListener("SIGINT", handleShutdown);
  if (Deno.build.os !== "windows") {
    Deno.addSignalListener("SIGTERM", handleShutdown);
  }

  // 等待服务器结束（永远阻塞除非被 shutdown）
  await server.finished;
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("❌ 致命错误:", err);
    Deno.exit(1);
  });
}
