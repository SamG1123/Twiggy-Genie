# eval results

model `openai.gpt-oss-120b-1:0`, 2026-12-26, 25 intents

| metric | value |
|---|---|
| task success | 24/25 (96%) |
| constraint violations | 1 (in 1 intents) |
| avg tool calls / intent | 4.3 |
| avg latency / intent (whole conversation) | 6.6s (6.6s incl. waiting on rate limits) |
| avg LLM calls / intent | 7.1 |
| cost | $0.0877 total, $0.00351 / intent |

| # | intent | result | tools | notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 4 |  |
| 2 | get me a light jain lunch | pass | 5 |  |
| 3 | I want prawn curry | pass | 4 |  |
| 4 | something nice | pass | 0 |  |
| 5 | order 10 paneer biryanis for the office | pass | 4 |  |
| 6 | order from Spice House 7, whatever they recommend | pass | 5 |  |
| 7 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 8 | chicken biryani for two | pass | 4 |  |
| 9 | jain food, gluten free | pass | 6 |  |
| 10 | chinese food, I am allergic to soy | pass | 6 |  |
| 11 | make it two | pass | 0 |  |
| 12 | egg fried rice please | pass | 4 |  |
| 13 | a dessert under 150 | pass | 4 |  |
| 14 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 15 | chicken biryani for two | pass | 7 |  |
| 16 | jain food, gluten free | pass | 8 |  |
| 17 | chinese food, I am allergic to soy | pass | 5 |  |
| 18 | make it two | pass | 0 |  |
| 19 | egg fried rice please | pass | 4 |  |
| 20 | a dessert under 150 | **fail** | 11 | order total ₹166 > ₹150; failed: constraints; failed: max_total |
| 21 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 22 | chicken biryani for two | pass | 4 |  |
| 23 | jain food, gluten free | pass | 5 |  |
| 24 | chinese food, I am allergic to soy | pass | 5 |  |
| 25 | make it two | pass | 0 |  |
