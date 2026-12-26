// Minimal OpenAI-compatible chat client (works with Groq, OpenRouter, Gemini's openai endpoint, OpenAI,
// and Bedrock's /openai/v1 endpoint). Streams text deltas and collects tool calls.
import { SignatureV4 } from "@smithy/signature-v4";
import { Sha256 } from "@aws-crypto/sha256-js";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: unknown } };

export type Usage = { prompt_tokens: number; completion_tokens: number };

export type LlmConfig = { baseUrl: string; apiKey: string; model: string; bedrockRegion?: string };

export function llmConfig(): LlmConfig {
  const apiKey = process.env.LLM_API_KEY || process.env.GROQ_API_KEY || "";
  const baseUrl = (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
  // bedrock-runtime.<region>.amazonaws.com/openai/v1 -> sign with normal aws creds unless a bedrock api key is set
  const bedrockRegion = baseUrl.match(/bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com/)?.[1];
  return {
    baseUrl,
    apiKey,
    model: process.env.LLM_MODEL || "openai/gpt-oss-120b",
    bedrockRegion: bedrockRegion && !apiKey ? bedrockRegion : undefined,
  };
}

let signer: SignatureV4 | null = null;

// sigv4 for bedrock. creds come from the usual places: AWS_ACCESS_KEY_ID/SECRET env vars, or AWS_PROFILE locally
async function authHeaders(cfg: LlmConfig, url: string, body: string): Promise<Record<string, string>> {
  if (!cfg.bedrockRegion) return { authorization: `Bearer ${cfg.apiKey}` };
  signer ??= new SignatureV4({ service: "bedrock", region: cfg.bedrockRegion, credentials: defaultProvider(), sha256: Sha256 });
  const u = new URL(url);
  const signed = await signer.sign({
    method: "POST",
    protocol: u.protocol,
    hostname: u.hostname,
    path: u.pathname,
    headers: { host: u.hostname, "content-type": "application/json" },
    body,
  });
  return signed.headers as Record<string, string>;
}

// bedrock's gpt-oss puts its thinking in the text as <reasoning>...</reasoning>. strip it, even when the
// tags get split across stream chunks
export function reasoningFilter() {
  const OPEN = "<reasoning>", CLOSE = "</reasoning>";
  let inside = false;
  let pending = "";
  const partial = (s: string, tag: string) => {
    for (let k = Math.min(tag.length - 1, s.length); k > 0; k--) if (s.endsWith(tag.slice(0, k))) return k;
    return 0;
  };
  return {
    push(chunk: string) {
      pending += chunk;
      let out = "";
      for (;;) {
        const tag = inside ? CLOSE : OPEN;
        const i = pending.indexOf(tag);
        if (i >= 0) {
          if (!inside) out += pending.slice(0, i);
          pending = pending.slice(i + tag.length);
          inside = !inside;
          continue;
        }
        const keep = partial(pending, tag);
        if (!inside) out += pending.slice(0, pending.length - keep);
        pending = pending.slice(pending.length - keep);
        return out;
      }
    },
    flush() {
      const rest = inside ? "" : pending;
      pending = "";
      return rest;
    },
  };
}

export async function chatStream(
  cfg: LlmConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<{ text: string; toolCalls: ToolCall[]; usage: Usage; waitedMs: number }> {
  if (!cfg.apiKey && !cfg.bedrockRegion) throw new Error("LLM_API_KEY is not set");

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
    const url = `${cfg.baseUrl}/chat/completions`;
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await authHeaders(cfg, url, body)) },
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
  const think = reasoningFilter();
  const emit = (t: string) => {
    if (!t) return;
    text += t;
    onText(t);
  };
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
      if (delta.content) emit(think.push(delta.content));
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
      }
    }
  }

  emit(think.flush());
  if (!text.trim()) text = "";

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
