/**
 * SQLite 数据库操作模块 - 存储基准测试结果
 *
 * 这是 Python 版 `ds-benchmark/database.py` 的 TypeScript 移植，
 * 表结构、字段、查询逻辑均与之严格保持一致。
 */

import { Database } from "@db/sqlite";

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

/** 来自 core.ts metricsToRecord() 的指标记录 */
export type Metrics = Record<string, unknown>;

/** batch_results 表的一行 */
export type BatchResult = Record<string, unknown>;

// ---------------------------------------------------------------------------
// 路径与单例连接
// ---------------------------------------------------------------------------

const _MODULE_DIR = import.meta.dirname ?? new URL(".", import.meta.url).pathname;
const _DB_DIR = `${_MODULE_DIR}/data`;
const _DB_PATH = `${_DB_DIR}/benchmark.db`;

/** 返回数据库文件路径 */
export function getDbPath(): string {
  return _DB_PATH;
}

// 在模块首次加载时确保 data 目录存在，再打开连接（单例复用）。
try {
  Deno.mkdirSync(_DB_DIR, { recursive: true });
} catch (e) {
  if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
}

const _db: Database = new Database(_DB_PATH);
_db.exec("PRAGMA journal_mode=WAL");
_db.exec("PRAGMA foreign_keys=ON");

// ---------------------------------------------------------------------------
// 初始化
// ---------------------------------------------------------------------------

/** 初始化数据库：创建目录和表/索引 */
export function initDb(): void {
  try {
    Deno.mkdirSync(_DB_DIR, { recursive: true });
  } catch (e) {
    if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
  }

  _db.exec(`
    CREATE TABLE IF NOT EXISTS test_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      model TEXT NOT NULL,
      run_index INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      ttft_ms REAL,
      content_ttft_ms REAL,
      thinking_duration_ms REAL,
      content_streaming_ms REAL,
      total_time_ms REAL,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      reasoning_tokens INTEGER,
      output_tokens INTEGER,
      total_tokens INTEGER,
      content_tps REAL,
      reasoning_tps REAL,
      overall_tps REAL,
      chunk_speed REAL,
      success INTEGER DEFAULT 1,
      error_msg TEXT
    );
  `);
  _db.exec(`CREATE INDEX IF NOT EXISTS idx_test_runs_batch_id ON test_runs(batch_id);`);
  _db.exec(`CREATE INDEX IF NOT EXISTS idx_test_runs_model ON test_runs(model);`);

  _db.exec(`
    CREATE TABLE IF NOT EXISTS batch_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT UNIQUE NOT NULL,
      model TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      avg_ttft_ms REAL,
      min_ttft_ms REAL,
      max_ttft_ms REAL,
      avg_content_ttft_ms REAL,
      avg_thinking_duration_ms REAL,
      avg_content_streaming_ms REAL,
      avg_total_time_ms REAL,
      avg_prompt_tokens REAL,
      avg_completion_tokens REAL,
      avg_reasoning_tokens REAL,
      avg_output_tokens REAL,
      avg_content_tps REAL,
      min_content_tps REAL,
      max_content_tps REAL,
      avg_reasoning_tps REAL,
      avg_overall_tps REAL,
      avg_chunk_speed REAL,
      success_count INTEGER DEFAULT 0,
      total_count INTEGER DEFAULT 3
    );
  `);
  _db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_results_model ON batch_results(model);`);
  _db.exec(
    `CREATE INDEX IF NOT EXISTS idx_batch_results_timestamp ON batch_results(timestamp);`,
  );
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

/** 取 metrics 中字段值，转换为 number 或 null（用于绑定 REAL/INTEGER 列） */
function _num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "bigint") return Number(v);
  return null;
}

/** 取 metrics 中字段值，转换为 string 或 null */
function _str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return String(v);
}

/** 从 runs 列表中提取指定 key 的非 null/undefined 数值 */
function _safeValues(runs: Metrics[], key: string): number[] {
  const out: number[] = [];
  for (const r of runs) {
    const v = r[key];
    if (v === null || v === undefined) continue;
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
    else if (typeof v === "bigint") out.push(Number(v));
  }
  return out;
}

function _safeAvg(vals: number[]): number | null {
  if (vals.length === 0) return null;
  let s = 0;
  for (const v of vals) s += v;
  return s / vals.length;
}

function _safeMin(vals: number[]): number | null {
  return vals.length ? Math.min(...vals) : null;
}

function _safeMax(vals: number[]): number | null {
  return vals.length ? Math.max(...vals) : null;
}

// ---------------------------------------------------------------------------
// 写入接口
// ---------------------------------------------------------------------------

/**
 * 保存单次测试结果到 test_runs 表。
 * @param batchId   批次 ID
 * @param model     模型名称
 * @param runIndex  本批次中的运行索引（0, 1, 2）
 * @param timestamp 时间戳字符串（"YYYY-MM-DD HH:MM:SS"）
 * @param metrics   指标对象，包含 ttft_ms, content_tps 等字段
 */
export function saveTestRun(
  batchId: string,
  model: string,
  runIndex: number,
  timestamp: string,
  metrics: Metrics,
): void {
  const stmt = _db.prepare(`
    INSERT INTO test_runs (
      batch_id, model, run_index, timestamp,
      ttft_ms, content_ttft_ms, thinking_duration_ms,
      content_streaming_ms, total_time_ms,
      prompt_tokens, completion_tokens, reasoning_tokens,
      output_tokens, total_tokens,
      content_tps, reasoning_tps, overall_tps, chunk_speed,
      success, error_msg
    ) VALUES (
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?,
      ?, ?, ?,
      ?, ?,
      ?, ?, ?, ?,
      ?, ?
    )
  `);

  stmt.run(
    batchId,
    model,
    runIndex,
    timestamp,
    _num(metrics.ttft_ms),
    _num(metrics.content_ttft_ms),
    _num(metrics.thinking_duration_ms),
    _num(metrics.content_streaming_ms),
    _num(metrics.total_time_ms),
    _num(metrics.prompt_tokens),
    _num(metrics.completion_tokens),
    _num(metrics.reasoning_tokens),
    _num(metrics.output_tokens),
    _num(metrics.total_tokens),
    _num(metrics.content_tps),
    _num(metrics.reasoning_tps),
    _num(metrics.overall_tps),
    _num(metrics.chunk_speed),
    metrics.success !== false ? 1 : 0,
    _str(metrics.error_msg),
  );
}

/**
 * 从多次测试结果计算平均值并保存到 batch_results 表。
 * 仅成功的 runs（`success !== false`）参与统计；空数组则写入全 NULL 行。
 */
export function saveBatchResult(
  batchId: string,
  model: string,
  timestamp: string,
  runs: Metrics[],
): void {
  const insertSql = `
    INSERT OR REPLACE INTO batch_results (
      batch_id, model, timestamp,
      avg_ttft_ms, min_ttft_ms, max_ttft_ms,
      avg_content_ttft_ms, avg_thinking_duration_ms,
      avg_content_streaming_ms, avg_total_time_ms,
      avg_prompt_tokens, avg_completion_tokens,
      avg_reasoning_tokens, avg_output_tokens,
      avg_content_tps, min_content_tps, max_content_tps,
      avg_reasoning_tps, avg_overall_tps, avg_chunk_speed,
      success_count, total_count
    ) VALUES (
      ?, ?, ?,
      ?, ?, ?,
      ?, ?,
      ?, ?,
      ?, ?,
      ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?
    )
  `;

  if (!runs || runs.length === 0) {
    _db.prepare(insertSql).run(
      batchId, model, timestamp,
      null, null, null,
      null, null,
      null, null,
      null, null,
      null, null,
      null, null, null,
      null, null, null,
      0, 0,
    );
    return;
  }

  const successful = runs.filter((r) => r.success !== false);

  const ttft = _safeValues(successful, "ttft_ms");
  const contentTps = _safeValues(successful, "content_tps");

  _db.prepare(insertSql).run(
    batchId,
    model,
    timestamp,
    _safeAvg(ttft),
    _safeMin(ttft),
    _safeMax(ttft),
    _safeAvg(_safeValues(successful, "content_ttft_ms")),
    _safeAvg(_safeValues(successful, "thinking_duration_ms")),
    _safeAvg(_safeValues(successful, "content_streaming_ms")),
    _safeAvg(_safeValues(successful, "total_time_ms")),
    _safeAvg(_safeValues(successful, "prompt_tokens")),
    _safeAvg(_safeValues(successful, "completion_tokens")),
    _safeAvg(_safeValues(successful, "reasoning_tokens")),
    _safeAvg(_safeValues(successful, "output_tokens")),
    _safeAvg(contentTps),
    _safeMin(contentTps),
    _safeMax(contentTps),
    _safeAvg(_safeValues(successful, "reasoning_tps")),
    _safeAvg(_safeValues(successful, "overall_tps")),
    _safeAvg(_safeValues(successful, "chunk_speed")),
    successful.length,
    runs.length,
  );
}

// ---------------------------------------------------------------------------
// 查询接口
// ---------------------------------------------------------------------------

/**
 * 查询批次结果，按时间倒序返回。
 * @param model  模型名称（null/undefined 则查询全部）
 * @param limit  返回数量上限（默认 200）
 * @param offset 偏移量（默认 0）
 */
export function getBatchResults(
  model?: string | null,
  limit: number = 200,
  offset: number = 0,
): BatchResult[] {
  if (model) {
    return _db.prepare(
      "SELECT * FROM batch_results WHERE model = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?",
    ).all(model, limit, offset) as BatchResult[];
  }
  return _db.prepare(
    "SELECT * FROM batch_results ORDER BY timestamp DESC LIMIT ? OFFSET ?",
  ).all(limit, offset) as BatchResult[];
}

/**
 * 获取指定模型最新的一批结果，无结果返回 null。
 */
export function getLatestBatch(model: string): BatchResult | null {
  const row = _db.prepare(
    "SELECT * FROM batch_results WHERE model = ? ORDER BY timestamp DESC LIMIT 1",
  ).get(model);
  return (row ?? null) as BatchResult | null;
}

/**
 * 获取批次下的所有单次测试结果，按 run_index 排序。
 */
export function getTestRuns(batchId: string): Record<string, unknown>[] {
  return _db.prepare(
    "SELECT * FROM test_runs WHERE batch_id = ? ORDER BY run_index",
  ).all(batchId) as Record<string, unknown>[];
}

/**
 * 获取所有模型各自最新的批次结果。
 * @returns 以模型名为 key 的对象映射
 */
export function getAllLatest(): Record<string, BatchResult> {
  const rows = _db.prepare(`
    SELECT b.* FROM batch_results b
    INNER JOIN (
      SELECT model, MAX(timestamp) AS max_ts
      FROM batch_results
      GROUP BY model
    ) latest ON b.model = latest.model
            AND b.timestamp = latest.max_ts
  `).all() as BatchResult[];

  const out: Record<string, BatchResult> = {};
  for (const row of rows) {
    out[String(row.model)] = row;
  }
  return out;
}

/**
 * 获取过去 N 小时（默认 24）的统计摘要；无数据返回 null。
 */
export function getStats(
  model: string,
  hours: number = 24,
): Record<string, unknown> | null {
  const offset = `${-Math.abs(hours)} hours`;
  const row = _db.prepare(`
    SELECT
      COUNT(*) AS batch_count,
      AVG(avg_content_tps) AS avg_content_tps,
      MIN(min_content_tps) AS min_content_tps,
      MAX(max_content_tps) AS max_content_tps,
      AVG(avg_reasoning_tps) AS avg_reasoning_tps,
      AVG(avg_overall_tps) AS avg_overall_tps,
      AVG(avg_ttft_ms) AS avg_ttft_ms,
      MIN(min_ttft_ms) AS min_ttft_ms,
      MAX(max_ttft_ms) AS max_ttft_ms,
      AVG(avg_content_ttft_ms) AS avg_content_ttft_ms,
      AVG(avg_thinking_duration_ms) AS avg_thinking_duration_ms,
      AVG(avg_total_time_ms) AS avg_total_time_ms,
      AVG(avg_chunk_speed) AS avg_chunk_speed,
      SUM(success_count) AS total_success,
      SUM(total_count) AS total_runs
    FROM batch_results
    WHERE model = ?
      AND timestamp >= datetime('now', ?)
  `).get(model, offset) as Record<string, unknown> | undefined;

  if (!row || !row.batch_count || Number(row.batch_count) === 0) return null;
  return row;
}
