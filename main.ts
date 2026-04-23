/**
 * Deno Deploy 入口
 *
 *   - Deno.cron("benchmark", "*/10 * * * *", ...)  — 每 10 分钟自动跑测试
 *   - Deno.serve(...)                              — 提供仪表盘 + REST API
 *
 * 环境变量（在 Deno Deploy Dashboard 配置）:
 *   DS_API_KEY  — DeepSeek API Key (必需)
 *   CRON_SCHEDULE — 可选，自定义 cron 表达式（默认 "*/10 * * * *"，每 10 分钟）
 *   PARALLEL    — 可选，每模型并行调用数（默认 3）
 */

import { runCycle } from "./cron.ts";
import {
  getAllLatest,
  getBatchResults,
  getSchedulerStatus,
  getStats,
  getTestRuns,
  updateSchedulerStatus,
} from "./kv.ts";

// ─── 配置 ──────────────────────────────────────────────────

const API_KEY = Deno.env.get("DS_API_KEY") ?? "";
const CRON_SCHEDULE = Deno.env.get("CRON_SCHEDULE") ?? "*/10 * * * *";
const PARALLEL = Number(Deno.env.get("PARALLEL") ?? 3);

if (!API_KEY) {
  console.error("⚠️  DS_API_KEY 未设置！请在 Deno Deploy 控制台 Settings > Environment Variables 添加");
}

// ─── Cron 注册 ────────────────────────────────────────────
// 即使没有 HTTP 请求也会按时触发

if (API_KEY) {
  Deno.cron("ds-benchmark", CRON_SCHEDULE, async () => {
    console.log(`⏰ Cron 触发 (${CRON_SCHEDULE})`);
    try {
      // 计算下次运行时间（粗略，10 分钟后）
      const nextMs = Date.now() + 10 * 60_000;
      await updateSchedulerStatus({ next_run_time: new Date(nextMs).toISOString() });
      await runCycle(API_KEY, undefined, PARALLEL);
    } catch (err) {
      console.error("❌ Cron 任务失败:", err);
    }
  });
  console.log(`✅ Cron 已注册: ${CRON_SCHEDULE}`);
}

// ─── HTTP 路由 ────────────────────────────────────────────

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function jsonErr(msg: string, status = 500): Response {
  return new Response(JSON.stringify({ success: false, error: msg }), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

async function handleChartData(hours: number): Promise<unknown> {
  const cutoffIso = hours > 0 ? new Date(Date.now() - hours * 3600_000).toISOString() : null;
  const models = ["deepseek-chat", "deepseek-reasoner"];
  const out: Record<string, Record<string, unknown[]>> = {};

  for (const model of models) {
    const isReasoner = model.includes("reasoner");
    const batches = (await getBatchResults(model, 9999, cutoffIso)).reverse();  // 时间升序

    const series: Record<string, unknown[]> = {
      timestamps: [],
      ttft_ms: [],
      content_tps: [],
      overall_tps: [],
      total_time_ms: [],
      content_streaming_ms: [],
      completion_tokens: [],
    };
    if (isReasoner) {
      series.thinking_duration_ms = [];
      series.reasoning_tps = [];
    }

    for (const b of batches) {
      // 时间标签：直接传 ISO 给前端，让浏览器按本地时区显示
      series.timestamps.push(b.timestamp);
      series.ttft_ms.push(b.avg_ttft_ms);
      series.content_tps.push(b.avg_content_tps);
      series.overall_tps.push(b.avg_overall_tps);
      series.total_time_ms.push(b.avg_total_time_ms);
      series.content_streaming_ms.push(b.avg_content_streaming_ms);
      series.completion_tokens.push(b.avg_completion_tokens);
      if (isReasoner) {
        series.thinking_duration_ms.push(b.avg_thinking_duration_ms);
        series.reasoning_tps.push(b.avg_reasoning_tps);
      }
    }

    out[model] = series;
  }
  return out;
}

async function handleRequest(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(req.url);
  const path = url.pathname;
  const sp = url.searchParams;

  try {
    // 静态文件
    if (path === "/" || path === "/index.html") {
      const html = await Deno.readTextFile(`${import.meta.dirname}/static/index.html`);
      return new Response(html, {
        status: 200,
        headers: { ...CORS, "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // 手动触发测试（GET /api/run-now，方便首次部署验证）
    if (path === "/api/run-now") {
      if (!API_KEY) return jsonErr("DS_API_KEY 未设置", 500);
      // 异步触发，不等待完成
      runCycle(API_KEY, undefined, PARALLEL).catch((e) => console.error("manual run failed:", e));
      return jsonOk({ message: "已触发，请稍后查看结果" });
    }

    // 状态
    if (path === "/api/status") {
      return jsonOk(await getSchedulerStatus());
    }

    if (path === "/api/latest") {
      return jsonOk(await getAllLatest());
    }

    if (path === "/api/batches") {
      const model = sp.get("model");
      const limit = Number(sp.get("limit") ?? 200);
      return jsonOk(await getBatchResults(model, limit));
    }

    if (path === "/api/runs") {
      const batchId = sp.get("batch_id");
      if (!batchId) return jsonErr("Missing batch_id", 400);
      return jsonOk(await getTestRuns(batchId));
    }

    if (path === "/api/stats") {
      const model = sp.get("model");
      const hours = Number(sp.get("hours") ?? 24);
      if (!model) return jsonErr("Missing model", 400);
      return jsonOk(await getStats(model, hours));
    }

    if (path === "/api/chart-data") {
      const hours = Number(sp.get("hours") ?? 24);
      return jsonOk(await handleChartData(hours));
    }

    return jsonErr("Not found", 404);
  } catch (err) {
    console.error("[server] error:", err);
    return jsonErr(err instanceof Error ? err.message : String(err), 500);
  }
}

// ─── 启动 ─────────────────────────────────────────────────

Deno.serve(handleRequest);
console.log("🚀 DeepSeek API Benchmark (Deno Deploy) ready");
