// Minimal OpenAI-compatible chat client (works with Groq, OpenRouter, Gemini's openai endpoint, OpenAI...).
// Streams text deltas and collects tool calls.

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: unknown } };

export type Usage = { prompt_tokens: number; completion_tokens: number };

export type LlmConfig = { baseUrl: string; apiKey: string; model: string };

export function llmConfig(): LlmConfig {
  const apiKey = process.env.LLM_API_KEY || process.env.GROQ_API_KEY || "";
  return {
    baseUrl: (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, ""),
    apiKey,
    model: process.env.LLM_MODEL || "openai/gpt-oss-120b",
  };
}

export async function chatStream(
  cfg: LlmConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<{ text: string; toolCalls: ToolCall[]; usage: Usage; waitedMs: number }> {
  if (!cfg.apiKey) throw new Error("LLM_API_KEY is not set");

  const body = JSON.stringify({
    model: cfg.model,
    messages,
    tools: tools.length ? tools : undefined,
    tool_choice: tools.length ? "auto" : undefined,
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
    // reasoning models (gpt-oss etc) - keep thinking short, it's a chat app
    ...(reasoningEffort(cfg.model) ? { reasoning_effort: reasoningEffort(cfg.model) } : {}),
  });

  // free tiers rate limit hard (groq: tokens per minute), so wait and retry on 429
  let res: Response;
  let waitedMs = 0;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
      body,
      signal,
    });
    if (res.status !== 429 || attempt >= 5) break;
    const msg = await res.text();
    const hinted = Number(res.headers.get("retry-after")) || Number(msg.match(/try again in ([\d.]+)s/)?.[1]);
    const waitMs = Math.min(60_000, (hinted ? hinted * 1000 : 2 ** attempt * 2000) + 250);
    waitedMs += waitMs;
    await new Promise((r) => setTimeout(r, waitMs));
  }
  if (!res.ok || !res.body) {
    throw new Error(`LLM error ${res.status}: ${(await res.text()).slice(0, 500)}`);
  }

  let text = "";
  const calls: ToolCall[] = [];
  const usage: Usage = { prompt_tokens: 0, completion_tokens: 0 };

  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      const u = json.usage ?? json.x_groq?.usage;
      if (u) {
        usage.prompt_tokens = u.prompt_tokens ?? usage.prompt_tokens;
        usage.completion_tokens = u.completion_tokens ?? usage.completion_tokens;
      }
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        text += delta.content;
        onText(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
      }
    }
  }

  const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
  return { text, toolCalls, usage, waitedMs };
}

function reasoningEffort(model: string) {
  return process.env.LLM_REASONING_EFFORT || (model.includes("gpt-oss") ? "low" : undefined);
}

// rough $ per 1M tokens, override with env if you use a different model
export function costUsd(u: Usage) {
  const inP = Number(process.env.LLM_PRICE_IN ?? 0.33);
  const outP = Number(process.env.LLM_PRICE_OUT ?? 0.71);
  return (u.prompt_tokens * inP + u.completion_tokens * outP) / 1_000_000;
}
