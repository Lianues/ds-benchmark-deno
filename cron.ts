/**
 * 调度任务 - 用 Deno.cron 替代 setTimeout 循环
 *
 * Deno.cron 在 Deno Deploy 上是平台级 trigger，
 * 即使没有 HTTP 请求也会按 cron 表达式触发。
 */

import {
  ALL_MODELS,
  DEFAULT_PROMPT,
  getDefaultMaxTokens,
  metricsToRecord,
  streamChat,
} from "./core.ts";
import {
  getSchedulerStatus,
  type RunRecord,
  saveBatchResult,
  saveTestRun,
  updateSchedulerStatus,
} from "./kv.ts";

/** 单次测试，永不抛异常 */
async function runSingleTest(
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number,
): Promise<RunRecord> {
  try {
    const m = await streamChat({ apiKey, prompt, model, maxTokens });
    return metricsToRecord(m) as unknown as RunRecord;
  } catch (err) {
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
      error_msg: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 一个模型的批次：并行 N 次 → 写 KV */
async function runBatch(
  apiKey: string,
  model: string,
  prompt: string,
  parallel: number,
): Promise<void> {
  const now = new Date();
  const timestamp = now.toISOString();              // UTC ISO 8601
  const batchId = `${model}_${timestamp}`;          // 全局唯一
  const maxTokens = getDefaultMaxTokens(model);

  console.log(`🚀 [${model}] 批次开始 (并行 ${parallel} 次)`);
  const t0 = performance.now();

  const runs = await Promise.all(
    Array.from({ length: parallel }, () => runSingleTest(apiKey, model, prompt, maxTokens)),
  );

  await Promise.all(runs.map((r, i) => saveTestRun(batchId, model, i, timestamp, r)));
  await saveBatchResult(batchId, model, timestamp, runs);

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  const ok = runs.filter((r) => r.success !== false);
  const avgTtft = ok.length ? ok.reduce((s, r) => s + r.ttft_ms, 0) / ok.length : 0;
  const avgTps = ok.length ? ok.reduce((s, r) => s + r.content_tps, 0) / ok.length : 0;

  console.log(
    `✅ [${model}] ${ok.length}/${parallel} 成功 | TTFT=${avgTtft.toFixed(0)}ms | ` +
      `TPS=${avgTps.toFixed(2)} | ${elapsed}s`,
  );
}

/** 一个完整周期：所有模型并行 */
export async function runCycle(apiKey: string, prompt = DEFAULT_PROMPT, parallel = 3): Promise<void> {
  const t0 = performance.now();
  const startedAt = new Date().toISOString();
  console.log(`\n🔄 ===== 周期开始 ${startedAt} =====`);
  console.log(`📦 ${ALL_MODELS.length} 模型 × ${parallel} 并发 = ${ALL_MODELS.length * parallel} 个请求`);

  // 写入开始状态（异步，不阻塞）
  await updateSchedulerStatus({
    is_running: true,
    current_model: "全部模型并行中",
    last_run_time: startedAt,
  });

  try {
    await Promise.all(ALL_MODELS.map((m) => runBatch(apiKey, m, prompt, parallel)));
  } finally {
    const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
    console.log(`🏁 ===== 周期结束 总耗时 ${elapsed}s =====\n`);

    const cur = await getSchedulerStatus();
    await updateSchedulerStatus({
      is_running: false,
      current_model: null,
      total_cycles: cur.total_cycles + 1,
    });
  }
}
