// HTTP server using Deno.serve()
import {
  getAllLatest,
  getBatchResults,
  getStats,
  getTestRuns,
} from "./database.ts";
import { schedulerStatus } from "./scheduler.ts";

// ─── 响应工具 ──────────────────────────────────────────────

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function jsonError(msg: string, status = 500): Response {
  return new Response(JSON.stringify({ success: false, error: msg }), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function htmlResponse(content: string): Response {
  return new Response(content, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// ─── chart-data 实现 ──────────────────────────────────────

interface ChartSeriesBase {
  timestamps: string[];
  ttft_ms: number[];
  content_tps: number[];
  overall_tps: number[];
  total_time_ms: number[];
  content_streaming_ms: number[];
  completion_tokens: number[];
}

interface ReasonerChartSeries extends ChartSeriesBase {
  thinking_duration_ms: number[];
  reasoning_tps: number[];
}

function num(v: unknown): number {
  return typeof v === "number" ? v : Number(v ?? 0);
}

function buildChartData(hours: number): Record<string, ChartSeriesBase | ReasonerChartSeries> {
  const cutoff = hours > 0 ? new Date(Date.now() - hours * 3600_000) : new Date(0);
  const result: Record<string, ChartSeriesBase | ReasonerChartSeries> = {};

  for (const model of ["deepseek-chat", "deepseek-reasoner"]) {
    const rows = getBatchResults(model, 9999).slice().reverse();
    const isReasoner = model === "deepseek-reasoner";

    const series: ReasonerChartSeries = {
      timestamps: [],
      ttft_ms: [],
      content_tps: [],
      overall_tps: [],
      total_time_ms: [],
      content_streaming_ms: [],
      completion_tokens: [],
      thinking_duration_ms: [],
      reasoning_tps: [],
    };

    for (const r of rows) {
      const b = r as Record<string, unknown>;
      const tsStr = String(b.timestamp ?? "");
      if (!tsStr) continue;
      const ts = new Date(tsStr.replace(" ", "T"));
      if (isNaN(ts.getTime()) || ts < cutoff) continue;

      series.timestamps.push(tsStr.slice(0, 16));
      series.ttft_ms.push(num(b.avg_ttft_ms ?? b.ttft_ms));
      series.content_tps.push(num(b.avg_content_tps ?? b.content_tps));
      series.overall_tps.push(num(b.avg_overall_tps ?? b.overall_tps));
      series.total_time_ms.push(num(b.avg_total_time_ms ?? b.total_time_ms));
      series.content_streaming_ms.push(
        num(b.avg_content_streaming_ms ?? b.content_streaming_ms),
      );
      series.completion_tokens.push(
        num(b.avg_completion_tokens ?? b.completion_tokens),
      );
      if (isReasoner) {
        series.thinking_duration_ms.push(
          num(b.avg_thinking_duration_ms ?? b.thinking_duration_ms),
        );
        series.reasoning_tps.push(num(b.avg_reasoning_tps ?? b.reasoning_tps));
      }
    }

    if (isReasoner) {
      result[model] = series;
    } else {
      const { thinking_duration_ms: _t, reasoning_tps: _r, ...rest } = series;
      result[model] = rest;
    }
  }

  return result;
}

// ─── 路由处理 ──────────────────────────────────────────────

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const sp = url.searchParams;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "GET") {
    return jsonError("Method not allowed", 405);
  }

  if (path === "/") {
    const html = await Deno.readTextFile(
      `${import.meta.dirname}/static/index.html`,
    );
    return htmlResponse(html);
  }

  if (path === "/api/status") {
    return jsonOk(schedulerStatus);
  }

  if (path === "/api/latest") {
    return jsonOk(getAllLatest());
  }

  if (path === "/api/batches") {
    const model = sp.get("model") ?? undefined;
    const limit = Number(sp.get("limit") ?? 200);
    return jsonOk(getBatchResults(model, limit));
  }

  if (path === "/api/runs") {
    const batchId = sp.get("batch_id");
    if (!batchId) return jsonError("Missing batch_id", 400);
    return jsonOk(getTestRuns(batchId));
  }

  if (path === "/api/stats") {
    const model = sp.get("model") ?? "";
    const hours = Number(sp.get("hours") ?? 24);
    if (!model) return jsonError("Missing model", 400);
    return jsonOk(getStats(model, hours));
  }

  if (path === "/api/chart-data") {
    const hours = Number(sp.get("hours") ?? 24);
    return jsonOk(buildChartData(hours));
  }

  return jsonError("Not found", 404);
}

// ─── 启动 ─────────────────────────────────────────────────

export function startServer(
  port = 8088,
): { server: Deno.HttpServer; shutdown: () => Promise<void> } {
  const server = Deno.serve({ port, hostname: "0.0.0.0" }, async (req) => {
    const url = new URL(req.url);
    let resp: Response;
    try {
      resp = await handle(req);
    } catch (e) {
      console.error("[server] error:", e);
      resp = jsonError(e instanceof Error ? e.message : String(e), 500);
    }
    console.log(`[server] ${req.method} ${url.pathname} ${resp.status}`);
    return resp;
  });

  console.log(`[server] Listening on http://0.0.0.0:${port}`);

  return {
    server,
    shutdown: async () => {
      await server.shutdown();
    },
  };
}
