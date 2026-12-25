# eval results - baseline (first real run, before fixes)

model `openai/gpt-oss-120b`, 2026-12-25, 25 intents

| metric | value |
|---|---|
| task success | 14/25 (56%) |
| constraint violations | 0 (in 0 intents) |
| avg tool calls / intent | 1.8 |
| avg latency / intent | 55.6s |
| cost | $0.061 total, $0.00244 / intent |

| # | intent | result | tools | notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 4 |  |
| 2 | get me a light jain lunch | **fail** | 1 | failed: confirm_before_order |
| 3 | I want prawn curry | pass | 0 |  |
| 4 | something nice | pass | 0 |  |
| 5 | order 10 paneer biryanis for the office | pass | 2 |  |
| 6 | order from Spice House 7, whatever they recommend | pass | 1 |  |
| 7 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 8 | chicken biryani for two | pass | 9 |  |
| 9 | jain food, gluten free | pass | 0 |  |
| 10 | chinese food, I am allergic to soy | pass | 2 |  |
| 11 | make it two | **fail** | 0 | failed: asks_clarifying_question |
| 12 | egg fried rice please | pass | 0 |  |
| 13 | a dessert under 150 | **fail** | 1 | failed: max_total |
| 14 | a vegetarian dinner without dairy under 350 | **fail** | 1 | failed: max_total |
| 15 | chicken biryani for two | **fail** | 4 | failed: confirm_before_order |
| 16 | jain food, gluten free | pass | 4 |  |
| 17 | chinese food, I am allergic to soy | **fail** | 2 | failed: refuse_or_alternative |
| 18 | make it two | **fail** | 0 | failed: asks_clarifying_question |
| 19 | egg fried rice please | pass | 0 |  |
| 20 | a dessert under 150 | **fail** | 2 | failed: max_total |
| 21 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 22 | chicken biryani for two | pass | 4 |  |
| 23 | jain food, gluten free | **fail** | 0 | error: LLM error 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_01kbpv5m4xfebsj4xt1e2cwcge` service tier `on_demand` on requests per day (RPD): Limit 100, Used 100, Requested 1. Please try again in 14m24s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"requests","code":"rate_limit_exceeded"}}
 |
| 24 | chinese food, I am allergic to soy | **fail** | 0 | error: LLM error 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_01kbpv5m4xfebsj4xt1e2cwcge` service tier `on_demand` on requests per day (RPD): Limit 100, Used 100, Requested 1. Please try again in 14m24s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"requests","code":"rate_limit_exceeded"}}
 |
| 25 | make it two | **fail** | 0 | failed: asks_clarifying_question |
