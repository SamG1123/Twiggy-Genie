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
    model: process.env.LLM_MODEL || "llama-3.3-70b-versatile",
  };
}

export async function chatStream(
  cfg: LlmConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<{ text: string; toolCalls: ToolCall[]; usage: Usage }> {
  if (!cfg.apiKey) throw new Error("LLM_API_KEY is not set");

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal,
  });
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
  return { text, toolCalls, usage };
}

// rough $ per 1M tokens, override with env if you use a different model
export function costUsd(u: Usage) {
  const inP = Number(process.env.LLM_PRICE_IN ?? 0.59);
  const outP = Number(process.env.LLM_PRICE_OUT ?? 0.79);
  return (u.prompt_tokens * inP + u.completion_tokens * outP) / 1_000_000;
}
