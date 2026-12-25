# eval results

model `openai/gpt-oss-120b`, 2026-12-25, 3 intents

| metric | value |
|---|---|
| task success | 0/3 (0%) |
| constraint violations | 0 (in 0 intents) |
| avg tool calls / intent | 0 |
| avg latency / intent | 0.2s |
| cost | $0.0004 total, $0.00012 / intent |

| # | intent | result | tools | notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | **fail** | 0 | error: LLM error 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_01kbpv5m4xfebsj4xt1e2cwcge` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 5812, Requested 2649. Please try again in 3.4575s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}
 |
| 4 | something nice | **fail** | 0 | failed: asks_clarifying_question |
| 6 | order from Spice House 7, whatever they recommend | **fail** | 0 | error: LLM error 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_01kbpv5m4xfebsj4xt1e2cwcge` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 7378, Requested 1613. Please try again in 7.4325s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}
 |
