/**
 * Deno KV 数据层 - 替代 SQLite，适配 Deno Deploy
 *
 * Key 设计：
 *   ["batches", model, isoTimestamp]   → 批次聚合结果
 *   ["runs", batchId, runIndex]        → 单次测试详情
 *   ["meta", "scheduler"]              → 调度器状态
 *
 * 时间戳全部用 ISO 8601 (UTC)，保证 KV 按时间排序正确。
 */

let _kv: Deno.Kv | null = null;

async function getKv(): Promise<Deno.Kv> {
  if (!_kv) _kv = await Deno.openKv();
  return _kv;
}

// ─── 类型 ──────────────────────────────────────────────────

export interface RunRecord {
  ttft_ms: number;
  content_ttft_ms: number;
  thinking_duration_ms: number;
  content_streaming_ms: number;
  total_time_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  output_tokens: number;
  total_tokens: number;
  content_tps: number;
  reasoning_tps: number;
  overall_tps: number;
  chunk_speed: number;
  success: boolean;
  error_msg: string | null;
}

export interface BatchResult {
  batch_id: string;
  model: string;
  timestamp: string;  // ISO 8601 UTC
  // averages
  avg_ttft_ms: number | null;
  min_ttft_ms: number | null;
  max_ttft_ms: number | null;
  avg_content_ttft_ms: number | null;
  avg_thinking_duration_ms: number | null;
  avg_content_streaming_ms: number | null;
  avg_total_time_ms: number | null;
  avg_prompt_tokens: number | null;
  avg_completion_tokens: number | null;
  avg_reasoning_tokens: number | null;
  avg_output_tokens: number | null;
  avg_content_tps: number | null;
  min_content_tps: number | null;
  max_content_tps: number | null;
  avg_reasoning_tps: number | null;
  avg_overall_tps: number | null;
  avg_chunk_speed: number | null;
  success_count: number;
  total_count: number;
}

export interface SchedulerStatus {
  is_running: boolean;
  last_run_time: string | null;
  next_run_time: string | null;
  total_cycles: number;
  current_model: string | null;
}

// ─── 写入 ──────────────────────────────────────────────────

export async function saveTestRun(
  batchId: string,
  _model: string,
  runIndex: number,
  _timestamp: string,
  metrics: RunRecord,
): Promise<void> {
  const kv = await getKv();
  await kv.set(["runs", batchId, runIndex], metrics);
}

function safeAvg(vs: number[]): number | null {
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
}
function safeMin(vs: number[]): number | null {
  return vs.length ? Math.min(...vs) : null;
}
function safeMax(vs: number[]): number | null {
  return vs.length ? Math.max(...vs) : null;
}
function pickValid(runs: RunRecord[], key: keyof RunRecord): number[] {
  return runs
    .map((r) => r[key])
    .filter((v) => typeof v === "number" && !isNaN(v as number)) as number[];
}

export async function saveBatchResult(
  batchId: string,
  model: string,
  timestamp: string,
  runs: RunRecord[],
): Promise<void> {
  const kv = await getKv();
  const successful = runs.filter((r) => r.success !== false);

  const ttft = pickValid(successful, "ttft_ms");
  const contentTps = pickValid(successful, "content_tps");

  const result: BatchResult = {
    batch_id: batchId,
    model,
    timestamp,
    avg_ttft_ms: safeAvg(ttft),
    min_ttft_ms: safeMin(ttft),
    max_ttft_ms: safeMax(ttft),
    avg_content_ttft_ms: safeAvg(pickValid(successful, "content_ttft_ms")),
    avg_thinking_duration_ms: safeAvg(pickValid(successful, "thinking_duration_ms")),
    avg_content_streaming_ms: safeAvg(pickValid(successful, "content_streaming_ms")),
    avg_total_time_ms: safeAvg(pickValid(successful, "total_time_ms")),
    avg_prompt_tokens: safeAvg(pickValid(successful, "prompt_tokens")),
    avg_completion_tokens: safeAvg(pickValid(successful, "completion_tokens")),
    avg_reasoning_tokens: safeAvg(pickValid(successful, "reasoning_tokens")),
    avg_output_tokens: safeAvg(pickValid(successful, "output_tokens")),
    avg_content_tps: safeAvg(contentTps),
    min_content_tps: safeMin(contentTps),
    max_content_tps: safeMax(contentTps),
    avg_reasoning_tps: safeAvg(pickValid(successful, "reasoning_tps")),
    avg_overall_tps: safeAvg(pickValid(successful, "overall_tps")),
    avg_chunk_speed: safeAvg(pickValid(successful, "chunk_speed")),
    success_count: successful.length,
    total_count: runs.length,
  };

  await kv.set(["batches", model, timestamp], result);
}

// ─── 查询 ──────────────────────────────────────────────────

/** 列出某模型的批次（按时间倒序），可选时间范围过滤 */
export async function getBatchResults(
  model: string | null = null,
  limit: number = 200,
  sinceIso: string | null = null,
): Promise<BatchResult[]> {
  const kv = await getKv();
  const results: BatchResult[] = [];

  if (model) {
    // 单个模型：直接列 prefix
    const iter = kv.list<BatchResult>({ prefix: ["batches", model] }, { reverse: true });
    for await (const entry of iter) {
      const b = entry.value;
      if (sinceIso && b.timestamp < sinceIso) break;
      results.push(b);
      if (results.length >= limit) break;
    }
  } else {
    // 全部模型：合并 + 排序
    const iter = kv.list<BatchResult>({ prefix: ["batches"] }, { reverse: true });
    for await (const entry of iter) {
      const b = entry.value;
      if (sinceIso && b.timestamp < sinceIso) continue;
      results.push(b);
    }
    results.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
    return results.slice(0, limit);
  }

  return results;
}

/** 取某模型最新一条 */
export async function getLatestBatch(model: string): Promise<BatchResult | null> {
  const kv = await getKv();
  const iter = kv.list<BatchResult>({ prefix: ["batches", model] }, { reverse: true, limit: 1 });
  for await (const entry of iter) return entry.value;
  return null;
}

/** 取所有模型的最新一条 */
export async function getAllLatest(): Promise<Record<string, BatchResult>> {
  // 已知模型列表，避免遍历全部
  const models = ["deepseek-chat", "deepseek-reasoner"];
  const out: Record<string, BatchResult> = {};
  await Promise.all(models.map(async (m) => {
    const b = await getLatestBatch(m);
    if (b) out[m] = b;
  }));
  return out;
}

/** 取批次下所有单次测试 */
export async function getTestRuns(batchId: string): Promise<RunRecord[]> {
  const kv = await getKv();
  const map = new Map<number, RunRecord>();
  const iter = kv.list<RunRecord>({ prefix: ["runs", batchId] });
  for await (const entry of iter) {
    const idx = entry.key[entry.key.length - 1] as number;
    map.set(idx, entry.value);
  }
  return Array.from(map.entries()).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

/** 过去 N 小时统计 */
export async function getStats(model: string, hours: number = 24): Promise<Record<string, unknown> | null> {
  const sinceIso = new Date(Date.now() - hours * 3600_000).toISOString();
  const batches = await getBatchResults(model, 9999, sinceIso);
  if (batches.length === 0) return null;

  const pick = (k: keyof BatchResult): number[] =>
    batches.map((b) => b[k]).filter((v) => typeof v === "number" && !isNaN(v as number)) as number[];

  return {
    count: batches.length,
    avg_content_tps: safeAvg(pick("avg_content_tps")),
    min_content_tps: safeMin(pick("min_content_tps")),
    max_content_tps: safeMax(pick("max_content_tps")),
    avg_reasoning_tps: safeAvg(pick("avg_reasoning_tps")),
    avg_overall_tps: safeAvg(pick("avg_overall_tps")),
    avg_ttft_ms: safeAvg(pick("avg_ttft_ms")),
    min_ttft_ms: safeMin(pick("min_ttft_ms")),
    max_ttft_ms: safeMax(pick("max_ttft_ms")),
    avg_content_ttft_ms: safeAvg(pick("avg_content_ttft_ms")),
    avg_thinking_duration_ms: safeAvg(pick("avg_thinking_duration_ms")),
    avg_total_time_ms: safeAvg(pick("avg_total_time_ms")),
    avg_chunk_speed: safeAvg(pick("avg_chunk_speed")),
    avg_completion_tokens: safeAvg(pick("avg_completion_tokens")),
    total_success: batches.reduce((s, b) => s + b.success_count, 0),
    total_runs: batches.reduce((s, b) => s + b.total_count, 0),
  };
}

// ─── 调度器状态 ────────────────────────────────────────────

const STATUS_KEY = ["meta", "scheduler"];

export async function getSchedulerStatus(): Promise<SchedulerStatus> {
  const kv = await getKv();
  const r = await kv.get<SchedulerStatus>(STATUS_KEY);
  return r.value ?? {
    is_running: false,
    last_run_time: null,
    next_run_time: null,
    total_cycles: 0,
    current_model: null,
  };
}

export async function updateSchedulerStatus(patch: Partial<SchedulerStatus>): Promise<void> {
  const kv = await getKv();
  const cur = await getSchedulerStatus();
  await kv.set(STATUS_KEY, { ...cur, ...patch });
}
