/**
 * DeepSeek API 流式调用核心模块
 *  - stream_chat()   — 发起流式请求并测量性能指标
 *  - StreamMetrics   — 性能数据类型
 */

export const API_URL = "https://api.deepseek.com/chat/completions";

export const MODEL_MAX_TOKENS: Record<string, number> = {
  "deepseek-chat": 8192,
  "deepseek-reasoner": 65536,
};

export const ALL_MODELS = Object.keys(MODEL_MAX_TOKENS);

export const DEFAULT_PROMPT = `请以"时光的河流"为题，写一篇不少于3000字的散文。

要求：
1. 文章需要有深度的思考和细腻的情感表达
2. 结构完整，分为多个章节，每个章节有小标题
3. 融入对历史、人生、自然的思考
4. 运用丰富的修辞手法：比喻、拟人、排比、对比等
5. 结尾要有升华，给人以启迪
6. 请用优美的中文写作`;

export function getDefaultMaxTokens(model: string): number {
  for (const [key, val] of Object.entries(MODEL_MAX_TOKENS)) {
    if (model.includes(key)) return val;
  }
  return 8192;
}

// ─── 性能指标 ──────────────────────────────────────────────

export interface StreamMetrics {
  model: string;

  // 时间戳 (毫秒级 performance.now())
  request_start: number;
  first_chunk_time: number;
  first_reasoning_time: number;
  last_reasoning_time: number;
  first_content_time: number;
  last_chunk_time: number;
  request_end: number;

  // 计数
  chunk_count: number;
  reasoning_chunk_count: number;
  content_chunk_count: number;
  reasoning_char_count: number;
  content_char_count: number;

  // 时间戳数组
  reasoning_timestamps: number[];
  content_timestamps: number[];

  // API usage
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  prompt_cache_hit_tokens: number;
  prompt_cache_miss_tokens: number;

  // 完整内容
  full_reasoning: string;
  full_content: string;

  // 错误
  success: boolean;
  error_msg?: string;
}

function newMetrics(model: string): StreamMetrics {
  return {
    model,
    request_start: 0,
    first_chunk_time: 0,
    first_reasoning_time: 0,
    last_reasoning_time: 0,
    first_content_time: 0,
    last_chunk_time: 0,
    request_end: 0,
    chunk_count: 0,
    reasoning_chunk_count: 0,
    content_chunk_count: 0,
    reasoning_char_count: 0,
    content_char_count: 0,
    reasoning_timestamps: [],
    content_timestamps: [],
    prompt_tokens: 0,
    completion_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 0,
    full_reasoning: "",
    full_content: "",
    success: true,
  };
}

// ─── 派生指标计算 ───────────────────────────────────────────

export function ttftMs(m: StreamMetrics): number {
  const first = m.first_reasoning_time > 0 ? m.first_reasoning_time : m.first_content_time;
  return first > 0 ? first - m.request_start : 0;
}

export function ttftContentMs(m: StreamMetrics): number {
  return m.first_content_time > 0 ? m.first_content_time - m.request_start : 0;
}

export function thinkingDurationMs(m: StreamMetrics): number {
  return m.first_reasoning_time > 0 && m.last_reasoning_time > 0
    ? m.last_reasoning_time - m.first_reasoning_time
    : 0;
}

export function totalTimeMs(m: StreamMetrics): number {
  return m.request_end - m.request_start;
}

export function contentStreamingMs(m: StreamMetrics): number {
  return m.first_content_time > 0 && m.last_chunk_time > 0
    ? m.last_chunk_time - m.first_content_time
    : 0;
}

export function chunkSpeed(m: StreamMetrics): number {
  const d = contentStreamingMs(m) / 1000;
  return d > 0 && m.content_chunk_count > 1 ? (m.content_chunk_count - 1) / d : 0;
}

export function reasoningTps(m: StreamMetrics): number {
  const d = thinkingDurationMs(m) / 1000;
  return d > 0 && m.reasoning_tokens > 1 ? (m.reasoning_tokens - 1) / d : 0;
}

export function contentTps(m: StreamMetrics): number {
  const d = contentStreamingMs(m) / 1000;
  const ot = m.completion_tokens - m.reasoning_tokens;
  return d > 0 && ot > 1 ? (ot - 1) / d : 0;
}

export function tpsOverall(m: StreamMetrics): number {
  const d = totalTimeMs(m) / 1000;
  return d > 0 && m.completion_tokens > 0 ? m.completion_tokens / d : 0;
}

// ─── 请求构造 ──────────────────────────────────────────────

function buildBody(prompt: string, model: string, maxTokens: number): unknown {
  const body: Record<string, unknown> = {
    messages: [{ role: "user", content: prompt }],
    model,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (!model.includes("reasoner")) {
    body.thinking = { type: "disabled" };
    body.response_format = { type: "text" };
  }
  return body;
}

// ─── SSE 解析 ──────────────────────────────────────────────

function parseSseLine(line: string): Record<string, unknown> | null {
  const t = line.trim();
  if (!t || !t.startsWith("data:")) return null;
  const data = t.slice(5).trim();
  if (data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

// ─── 核心: stream_chat ─────────────────────────────────────

export interface StreamChatOptions {
  apiKey: string;
  prompt: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export async function streamChat(opts: StreamChatOptions): Promise<StreamMetrics> {
  const model = opts.model ?? "deepseek-chat";
  const maxTokens = opts.maxTokens ?? getDefaultMaxTokens(model);
  const timeoutMs = opts.timeoutMs ?? 600_000;

  const m = newMetrics(model);
  const body = buildBody(opts.prompt, model, maxTokens);

  const reasoningParts: string[] = [];
  const contentParts: string[] = [];

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  m.request_start = performance.now();

  try {
    const resp = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
        "Authorization": `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });

    if (!resp.ok || !resp.body) {
      const text = await resp.text().catch(() => "");
      m.success = false;
      m.error_msg = `HTTP ${resp.status}: ${text.slice(0, 200)}`;
      m.request_end = performance.now();
      return m;
    }

    const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;

      // 按行切分 (SSE 协议以 \n\n 分隔事件，但每条 data: 一行即可)
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const now = performance.now();
        const chunk = parseSseLine(line);
        if (!chunk) continue;

        m.chunk_count++;
        if (m.first_chunk_time === 0) m.first_chunk_time = now;

        // usage
        const usage = chunk.usage as Record<string, unknown> | undefined;
        if (usage) {
          m.prompt_tokens = (usage.prompt_tokens as number) ?? 0;
          m.completion_tokens = (usage.completion_tokens as number) ?? 0;
          m.total_tokens = (usage.total_tokens as number) ?? 0;
          m.prompt_cache_hit_tokens = (usage.prompt_cache_hit_tokens as number) ?? 0;
          m.prompt_cache_miss_tokens = (usage.prompt_cache_miss_tokens as number) ?? 0;
          const det = usage.completion_tokens_details as Record<string, unknown> | undefined;
          if (det) m.reasoning_tokens = (det.reasoning_tokens as number) ?? 0;
        }

        // delta
        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        if (!choices || choices.length === 0) continue;
        const delta = (choices[0].delta as Record<string, unknown>) ?? {};

        const reasoning = (delta.reasoning_content as string) ?? "";
        if (reasoning) {
          m.reasoning_chunk_count++;
          m.reasoning_char_count += reasoning.length;
          m.reasoning_timestamps.push(now);
          reasoningParts.push(reasoning);
          if (m.first_reasoning_time === 0) m.first_reasoning_time = now;
          m.last_reasoning_time = now;
        }

        const content = (delta.content as string) ?? "";
        if (content) {
          m.content_chunk_count++;
          m.content_char_count += content.length;
          m.content_timestamps.push(now);
          contentParts.push(content);
          if (m.first_content_time === 0) m.first_content_time = now;
          m.last_chunk_time = now;
        }
      }
    }
  } catch (err) {
    m.success = false;
    m.error_msg = err instanceof Error ? err.message : String(err);
  } finally {
    clearTimeout(timer);
    m.request_end = performance.now();
    m.full_reasoning = reasoningParts.join("");
    m.full_content = contentParts.join("");
  }

  return m;
}

// ─── 转换为数据库存储的扁平 dict ─────────────────────────────

export function metricsToRecord(m: StreamMetrics): Record<string, unknown> {
  return {
    ttft_ms: ttftMs(m),
    content_ttft_ms: ttftContentMs(m),
    thinking_duration_ms: thinkingDurationMs(m),
    content_streaming_ms: contentStreamingMs(m),
    total_time_ms: totalTimeMs(m),
    prompt_tokens: m.prompt_tokens,
    completion_tokens: m.completion_tokens,
    reasoning_tokens: m.reasoning_tokens,
    output_tokens: m.completion_tokens - m.reasoning_tokens,
    total_tokens: m.total_tokens,
    content_tps: contentTps(m),
    reasoning_tps: reasoningTps(m),
    overall_tps: tpsOverall(m),
    chunk_speed: chunkSpeed(m),
    success: m.success,
    error_msg: m.error_msg ?? null,
  };
}
