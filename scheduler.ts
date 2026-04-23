/**
 * 定时调度器 - 每 N 分钟并行测试所有模型
 *
 * 移植自 Python 版 `ds-benchmark/scheduler.py`，逻辑保持一致：
 *   - 所有模型并行启动；每个模型内并行 N 次（默认 3）
 *   - 总并发 = 模型数 × N
 *   - 完成后聚合写入数据库
 */

import {
  ALL_MODELS,
  DEFAULT_PROMPT,
  getDefaultMaxTokens,
  metricsToRecord,
  streamChat,
} from "./core.ts";
import { initDb, saveBatchResult, saveTestRun } from "./database.ts";

// ─── 全局状态 ──────────────────────────────────────────────

export const schedulerStatus: {
  is_running: boolean;
  last_run_time: string | null;
  next_run_time: string | null;
  total_cycles: number;
  current_model: string | null;
} = {
  is_running: false,
  last_run_time: null,
  next_run_time: null,
  total_cycles: 0,
  current_model: null,
};

// ─── 时间格式化工具 ────────────────────────────────────────

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatTimestamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatBatchId(model: string, d: Date): string {
  const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  const hms = `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `${model}_${ymd}_${hms}`;
}

// ─── 单次 / 批次 / 周期 ──────────────────────────────────

/** 单次测试，永不抛异常 */
async function runSingleTest(
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number,
): Promise<Record<string, unknown>> {
  try {
    const metrics = await streamChat({ apiKey, prompt, model, maxTokens });
    return metricsToRecord(metrics);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ttft_ms: 0,
      content_ttft_ms: 0,
      thinking_duration_ms: 0,
      content_streaming_ms: 0,
      total_time_ms: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      reasoning_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      content_tps: 0,
      reasoning_tps: 0,
      overall_tps: 0,
      chunk_speed: 0,
      success: false,
      error_msg: msg,
    };
  }
}

/** 一个模型的批次：并行 parallel 次测试 → 写库 */
async function runBatch(
  apiKey: string,
  model: string,
  prompt: string,
  parallel: number,
): Promise<void> {
  const now = new Date();
  const batchId = formatBatchId(model, now);
  const timestamp = formatTimestamp(now);
  const maxTokens = getDefaultMaxTokens(model);

  console.log(`🚀 [${model}] 开始批次测试（并行 ${parallel} 次）...`);
  const t0 = performance.now();

  const runs = await Promise.all(
    Array.from({ length: parallel }, () => runSingleTest(apiKey, model, prompt, maxTokens)),
  );

  // 写入单条结果
  for (let i = 0; i < runs.length; i++) {
    try {
      saveTestRun(batchId, model, i, timestamp, runs[i]);
    } catch (err) {
      console.error(`⚠️  [${model}] 写入 test_run 失败:`, err);
    }
  }

  // 写入聚合
  try {
    saveBatchResult(batchId, model, timestamp, runs);
  } catch (err) {
    console.error(`⚠️  [${model}] 写入 batch_result 失败:`, err);
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  const successCount = runs.filter((r) => r.success !== false).length;
  const okRuns = runs.filter((r) => r.success !== false);
  const avgTtft = okRuns.length
    ? okRuns.reduce((s, r) => s + Number(r.ttft_ms ?? 0), 0) / okRuns.length
    : 0;
  const avgTps = okRuns.length
    ? okRuns.reduce((s, r) => s + Number(r.content_tps ?? 0), 0) / okRuns.length
    : 0;

  console.log(
    `✅ [${model}] 批次完成 ${successCount}/${parallel} 成功 | ` +
      `TTFT ${avgTtft.toFixed(0)}ms | TPS ${avgTps.toFixed(2)} | 耗时 ${elapsed}s`,
  );
}

/** 一个完整周期：所有模型并行 */
async function runCycle(apiKey: string, prompt: string, parallel: number): Promise<void> {
  const t0 = performance.now();
  console.log(`\n🔄 ===== 周期开始 ${formatTimestamp(new Date())} =====`);
  console.log(`📦 并行测试 ${ALL_MODELS.length} 个模型 × ${parallel} 次 = ${ALL_MODELS.length * parallel} 个并发请求`);

  schedulerStatus.current_model = "全部模型并行中";
  try {
    await Promise.all(ALL_MODELS.map((m) => runBatch(apiKey, m, prompt, parallel)));
  } finally {
    schedulerStatus.current_model = null;
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  console.log(`🏁 ===== 周期结束 总耗时 ${elapsed}s =====\n`);
}

// ─── 主循环 ────────────────────────────────────────────────

export interface SchedulerOptions {
  apiKey: string;
  prompt?: string;
  intervalMinutes?: number;
  runImmediately?: boolean;
  parallel?: number;
}

/** 启动调度器，返回停止函数 */
export function startScheduler(opts: SchedulerOptions): () => void {
  const prompt = opts.prompt ?? DEFAULT_PROMPT;
  const intervalMinutes = opts.intervalMinutes ?? 10;
  const runImmediately = opts.runImmediately ?? true;
  const parallel = opts.parallel ?? 3;
  const intervalMs = intervalMinutes * 60 * 1000;

  initDb();

  let running = true;
  let pendingTimer: number | null = null;

  schedulerStatus.is_running = true;
  console.log(`⏰ 调度器已启动：间隔 ${intervalMinutes} 分钟，每模型并行 ${parallel} 次`);

  const cycle = async () => {
    if (!running) return;

    schedulerStatus.last_run_time = formatTimestamp(new Date());
    schedulerStatus.next_run_time = formatTimestamp(new Date(Date.now() + intervalMs));
    schedulerStatus.total_cycles += 1;

    try {
      await runCycle(opts.apiKey, prompt, parallel);
    } catch (err) {
      console.error("❌ 周期执行异常（已忽略，循环继续）:", err);
    }

    if (!running) return;
    schedulerStatus.next_run_time = formatTimestamp(new Date(Date.now() + intervalMs));
    console.log(`💤 下一轮将在 ${schedulerStatus.next_run_time} 执行`);
    pendingTimer = setTimeout(cycle, intervalMs);
  };

  if (runImmediately) {
    // 立即异步触发
    pendingTimer = setTimeout(cycle, 0);
  } else {
    schedulerStatus.next_run_time = formatTimestamp(new Date(Date.now() + intervalMs));
    console.log(`💤 首轮将在 ${schedulerStatus.next_run_time} 执行`);
    pendingTimer = setTimeout(cycle, intervalMs);
  }

  return () => {
    running = false;
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    schedulerStatus.is_running = false;
    schedulerStatus.current_model = null;
    schedulerStatus.next_run_time = null;
    console.log("🛑 调度器已停止");
  };
}
