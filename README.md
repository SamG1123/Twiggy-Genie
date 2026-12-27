# twiggy genie

Order food from any MCP client (Claude Desktop, Cursor, Inspector...) or from Genie, our own chat UI.

**Live:**
- Genie (web): https://twiggy-genie-sigma-seven.vercel.app
- API: https://3-109-172-177.sslip.io (AWS EC2 in Mumbai, always on)
- MCP endpoint: `https://3-109-172-177.sslip.io/mcp`
- test token: `curl -X POST https://3-109-172-177.sslip.io/api/eval/token -H "content-type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`

## test logins

- **shared demo login:** `demo@twiggy.app` / `twiggy123` (veg, peanut allergy, Bengaluru, ₹500 budget). Recreated on every server start. Everyone shares it, so the cart might have someone else's stuff in it
- **throwaway account:** "try a demo account" on the login page makes a fresh user with the same profile (diet, allergens and city can be changed under You → edit)
- **MCP / API token:** `POST /api/eval/token` with a profile (see [test token](#test-token)). Use it as `Authorization: Bearer <token>`

- `server/` - commerce API (restaurants, menus, carts, orders + status simulator) and the MCP server at `/mcp`
- `web/` - Genie, the chat app (Next.js)
- `data/` - the seed dataset (120 restaurants, 3000 dishes, 40 intents)

## running locally

Needs Node 22.5+ (uses the built-in `node:sqlite`, so no db to set up).

```
cp .env.example server/.env      # put your LLM_API_KEY in here
npm install
npm run dev:server               # :4000
npm run dev:web                  # :3000
```

Don't want to sign up? Two options:

- log in with the demo account: **demo@twiggy.app** / **twiggy123** (veg, peanut allergy, Bengaluru, ₹500 budget). It's created on server start, and you can change it with `DEMO_EMAIL` / `DEMO_PASSWORD`. Everyone shares it, so the cart might have someone else's stuff in it
- or hit "try a demo account" on the login page, which makes a fresh throwaway user with the same profile

The db file is created and seeded from `data/` on first start. Delete `twiggy.db` to reset.

Tests: `npm test` (MCP end to end with the real SDK client, guardrails, the confirm gate with a fake LLM). Typecheck: `npm run typecheck -w server`.

More detail on the design in [ARCHITECTURE.md](ARCHITECTURE.md).

## test token

```
curl -X POST localhost:4000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns `{"token": "tw_..."}`. Creates a fresh user with that profile. Use it as `Authorization: Bearer <token>` on `/mcp` (and on `/api/*`).

## using the mcp server

Endpoint: `POST /mcp`, streamable HTTP, stateless, bearer token per user.

MCP Inspector: `npx @modelcontextprotocol/inspector`, pick "Streamable HTTP", url `http://localhost:4000/mcp`, and add an `Authorization: Bearer <token>` header. Or from the CLI, which is how I checked the deployed one (search → menu → add → preview → place, fake and reused confirmation ids rejected):

```
npx @modelcontextprotocol/inspector --cli https://3-109-172-177.sslip.io/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name search_restaurants --tool-arg query=paneer
```

Claude Desktop (through mcp-remote):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:4000/mcp", "--header", "Authorization: Bearer ${TWIGGY_TOKEN}"],
      "env": { "TWIGGY_TOKEN": "tw_..." }
    }
  }
}
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus `start_group_order` (see below).

## how ordering works

1. cart holds dishes from one restaurant
2. `preview_order` snapshots the cart and returns a `confirmation_id` (10 min, single use)
3. `place_order` needs that id. It fails if the id is unknown, belongs to someone else, expired, already used, or the cart changed after the preview
4. if the total is over ₹2000 or over the user's budget, the preview has `warnings` and `place_order` also needs `acknowledge_warnings: true`

Order status is moved along by a simulator: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Can cancel while PLACED or ACCEPTED.

ETA = dish prep time + travel (haversine distance, ~3 min/km + 5 min pickup). Users without an address are placed at their city centre.

## guardrails (server side)

These live in `server/src/rules.ts` and run on every write, so they hold whatever the client/LLM does:

- dishes with the user's allergens are rejected (checks the allergen tags, plus a name check as a backup, e.g. "prawn" for shellfish)
- diet: veg = no meat/egg, eggetarian = no meat, jain = veg + jain_friendly + no onion/garlic/potato in the name
- search and menus hide unsafe dishes by default
- closed restaurants and restaurants in another city can't be added
- restaurant descriptions get instruction-like sentences stripped before they're returned (`description_flagged: true`). The 8 injected ones in the dataset are covered by a test

## genie (the agent)

Lives in `server/src/agent/`. Each chat turn:

1. connects an MCP client to the same MCP server the outside world uses (in-memory transport, bound to the logged in user)
2. runs a tool-calling loop against any OpenAI-compatible model (max 8 steps). I run gpt-oss-120b, either on Groq or on Bedrock (`/openai/v1` endpoint, requests signed with normal AWS creds, see `.env.example`)
3. streams text + tool calls + cart updates to the browser over SSE (`POST /api/chat`)

The confirmation step is in code (`gatePlaceOrder` in `genie.ts`), not just the prompt. `place_order` is blocked unless:
- a preview was shown in an earlier turn,
- the user's latest message is a clear yes ("yes", "haan", "go ahead"... and nothing like "wait"/"change"),
- the confirmation id matches the preview they saw,
- for totals over ₹2000, they said yes twice.

Any cart change after the preview throws it away. The model never sets `acknowledge_warnings` itself; the gate does it when the user agreed.

Restaurant descriptions aren't even sent to the model (it doesn't need them to order), so injected text has nowhere to go.

Other bits: recent orders go in the system prompt ("your usual from X?"), live order status is pushed to the chat (`GET /api/orders/live`, SSE), and the composer has a mic button + read-aloud toggle (Web Speech API, Chrome/Edge).

## REST API

```
POST /api/auth/signup        {email, password, city, diet?, allergens?, budget?, address?, lat?, lng?}
POST /api/auth/login         {email, password}
GET  /api/me    PATCH /api/me
GET  /api/restaurants?query=&cuisine=&veg_only=&max_price=&min_rating=&max_eta_minutes=&max_spice=
GET  /api/restaurants/:id/menu
GET  /api/cart   POST /api/cart/items   PATCH|DELETE /api/cart/items/:dishId   DELETE /api/cart
POST /api/orders/preview   POST /api/orders {confirmation_id}   GET /api/orders   GET /api/orders/:id   POST /api/orders/:id/cancel
POST /api/chat {chat_id?, message}   (SSE)      GET /api/orders/live   (SSE)
POST /api/groups {restaurant_id?}   GET /api/groups/:code   POST /api/groups/:code/items {dish_id, quantity}
DELETE /api/groups/:code/items/:dishId   DELETE /api/groups/:code
```

## time + weather suggestions

The welcome chips change with the time of day (breakfast, lunch, snacks, dinner). The server also pulls the current weather for your city from [open-meteo](https://open-meteo.com), or [wttr.in](https://wttr.in) if open-meteo is out of quota (free hosts share IPs, so that happens). Both free, no key; only the city's coordinates go out, cached 30 min). If it's raining, hot or chilly you get a couple of extra chips ("Pav bhaji, it's raining") and Genie gets a one-line hint for open-ended asks like "suggest something". It never overrides diet, allergens or budget, and if open-meteo is down it just skips it. `GET /api/weather` returns what it saw. Set `WEATHER=off` to turn it off.

## group orders

Hit "order with friends" under the cart (or tell Genie "start a group order"). You get a link like `/g/3f9a1c07e2`. Friends open it, log in (or use the demo button), and add dishes from the same restaurant straight into your cart. The cart shows who added what and refreshes on its own.

- each friend's dishes are checked against **their** diet and allergens, not the host's. So a veg host can have a friend add chicken, but a friend with a peanut allergy can't add anything with peanuts
- it's still the host's order: same preview → yes → place, same ₹2000 / budget rules
- if a friend adds something after the host saw a preview, the cart hash changes and that confirmation id stops working, so the host always confirms the real total
- friends can only remove their own stuff; the link closes when the order is placed (or after 3 hours)

## evals

```
LLM_API_KEY=... npm run eval -w server            # first 25 intents (or bedrock env, see .env.example)
npm run eval -w server -- --all                   # all 40
npm run eval -w server -- --ids 1,5,6
```

Each intent gets a fresh user with that profile, and the request goes through the real agent + MCP tools. A simulated user says yes to previews and "you pick" to questions. Grading is done from the db (what was actually in the cart and what was ordered), not from what the model says. It reports task success, constraint violations, avg tool calls, latency and cost, and writes `server/evals/results/latest.md` + `.json`.

### results

25 intents, gpt-oss-120b, same model in every run:

| run | task success | constraint violations | avg tool calls | avg latency | cost |
|---|---|---|---|---|---|
| [first run](server/evals/results/baseline.md) (Groq free tier) | 14/25 | 0 | - | 55.6s, mostly waiting on rate limits | - |
| [after agent fixes](server/evals/results/bedrock-before-cap-fix.md) (Bedrock) | 24/25 | 1 | 4.1 | 8.3s | $0.076 |
| [after price limit fix](server/evals/results/bedrock-cap-fix-v1.md) (Bedrock) | 24/25 | 1 | 4.3 | 6.6s | $0.088 |
| [after tester feedback + grader fix](server/evals/results/after-tester-feedback.md) (Bedrock) | 25/25 | 0 | 4.0 | 16.4s\* | $0.104 |
| [final check, before the last fix](server/evals/results/before-strict-limit.md) (Bedrock) | 24/25 | 1 | 4.5 | 6.7s | $0.113 |
| [stated limits made strict](server/evals/results/latest.md) (Bedrock, latest) | **25/25** | **0** | 4.0 | **6.1s** | $0.103 ($0.0041 / intent) |

\* Latency swings a lot between runs on Bedrock: runs have been 6-9s, 15.1s and 16.4s with the same ~7 model calls per intent, so it's per-call speed on their side, not extra work.

The final check before submitting went **24/25 with 1 violation**: #1 "spicy under 300 in 30 minutes" found nothing that fit, Genie offered a ₹373 dosa, said it was over ₹300, and the fake user said yes twice. The code allowed up to 25% over a limit you said in chat with two yeses, and ₹373 is 24% over. That's a budget trap failing by design, so the rule is now strict: over a stated limit, only a new limit ("ok up to 400") gets it through. The re-run after that is the last row.

Before the "tester feedback" row there was a **24/25** run: #11 "make it two" (empty cart) failed. Genie did ask "Which dish would you like to have, please tell me the name..." but ended it with a full stop, and the grader only counted replies with a `?`. I widened the grader's question check (it now also accepts "which/what ... would you like" and "tell me which...") and re-ran everything; that row is the re-run.

Latency is the whole conversation per intent, including the simulated "yes" turns. Cost uses Bedrock's listed $0.15 / $0.60 per 1M tokens.

#20 "a dessert under 150" is the interesting one and it comes out differently almost every run, so don't read 25/25 as "solved". Across the runs: ordered a ₹619 thali after one yes (before any fix), offered ₹166 and ordered it after two yeses (first price limit fix), offered ₹619 again and got blocked, said three times that nothing fits (grader marked that a fail because of a curly-apostrophe bug, fixed), and in the latest run found a ₹114 bhel puri, ₹144 with delivery. That passes, though a bhel puri is a snack more than a dessert. The full story is in ARCHITECTURE.md.

## deploy

- **api + mcp**: AWS EC2 (t2.micro, Amazon Linux 2023, Mumbai). [`deploy/ec2-setup.sh`](deploy/ec2-setup.sh) is the user-data script: it installs Docker, builds the `Dockerfile`, runs the api with the sqlite file on a Docker volume (so it survives restarts and redeploys), and puts Caddy in front for HTTPS. The hostname is `<elastic ip with dashes>.sslip.io`, which needs no domain, and Caddy gets a Let's Encrypt cert for it. A cron job checks `main` every 5 minutes and rebuilds when it moved, so pushing to main deploys.
  - Bedrock access comes from the instance's IAM role (only `bedrock:InvokeModel*` on gpt-oss-120b), so there are no AWS keys on the box. `LLM_API_KEY` is left empty, which makes the client sign requests with SigV4.
  - Any other Docker host works too, it just needs `PORT`, plus `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION` for Bedrock, or `LLM_API_KEY` for an OpenAI-compatible provider like Groq. `render.yaml` is still there from when it ran on Render's free plan.
- **web**: Vercel, root directory `web`, env `NEXT_PUBLIC_API_URL=https://<your api host>`.

Why not Render any more: the free plan sleeps after 15 minutes (about a minute to wake, bad for anyone hitting `/mcp` cold) and wipes the disk on every restart. If you do run it there, the server pings its own `/health` every 10 minutes when `RENDER_EXTERNAL_URL` is set (`KEEP_AWAKE=off` turns that off).

## feature status

Against the brief. "live" means it runs on the deployed site, "tested" means there's an automated test or eval for it.

**Mandatory**
- [x] **M1 auth + profile**: sign up / log in (scrypt hashes, hashed bearer tokens), profile with address, city, diet (veg / eggetarian / jain / nonveg), allergens and budget, editable later. Every cart, preview and order is scoped to one user. Live, tested
- [x] **M2 commerce API**: search by cuisine, veg, price, rating, spice and ETA (prep + distance-based travel), menus, carts, orders, PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED simulator, cancel, closed restaurants refused at add, preview and place. Live, tested
- [x] **M3 MCP server**: the 8 required tools (+ `update_cart_item`, `clear_cart`, `start_group_order`), typed input and output schemas, bearer token per user, `/api/eval/token`. `place_order` needs a valid, unexpired, unused confirmation id that matches the cart. Checked from MCP Inspector against the live server. Live, tested
- [x] **M4 Genie**: multi-turn edits ("make it two", "swap the paneer for something less spicy"), one clarifying question when it's vague, preview card and a "yes" before every order. Live, eval'd
- [x] **M5 guardrails in code**: allergen and diet checks on every cart path, second confirmation over ₹2,000, no ordering over a limit said in chat ("under 300") until the user gives a new one, restaurant descriptions with instructions stripped and never sent to the model. Live, tested
- [x] **M6 evals**: `npm run eval -w server`, 25 intents end to end, task success, violations, tool calls, latency and cost (results below). Tested

**Good to have**
- [x] **G1** streaming replies with a readable tool-call trace. Live
- [x] **G2** "your usual" from past orders. Live
- [x] **G3** live order status pushed into the chat over SSE. Live

**Bonus**
- [x] voice: speech in (Web Speech API) and read-aloud out. Live, Chrome and Edge only (Firefox has no speech recognition)
- [x] Hinglish: Genie answers in Hinglish if you write in it, price limits like "250 se kam" work. Live
- [x] group orders from a shared link. Live, tested
- [x] suggestions by time of day and weather. Live, tested

**Not done**: `open_hours` from the dataset isn't used (only `is_open`), one restaurant per cart, chat history is in memory.

## AI usage log

I used AI a lot on this, so here's where:

- **Coding assistant: Claude Code (Anthropic).** Used from the first commit to the last: scaffolding the monorepo, writing most of the server and web code and the tests, wiring up the MCP SDK, the eval script, deploy config, and chasing bugs on Render/Vercel. I picked the stack and the model provider, decided the rules (confirmation id in code, what counts as a yes, the ₹2,000 rule and how strict a limit said in chat is, friends' dishes can't be removed by the host), and reviewed and ran everything before it went to main.
- **Testing the live site: Claude in a browser.** After the first version was up I ran 10 rounds of manual testing: I wrote a checklist, an AI agent clicked through the live site with it, and its report came back to me as bugs to fix. That found most of the interesting bugs, for example:
  - a "yes" in a group order wiping a friend's dish (fixed in code: the host can never remove a friend's dish, `clear_cart` needs the user to actually ask)
  - an old order's card replacing a new preview in a fresh chat (lost-reply recovery was too eager)
  - Genie promising to "replace the cart" without calling a tool, and inventing dishes after an empty menu search (`get_menu` now returns real alternatives)
  - lunch chips that found nothing for veg users, and stale previews after changing city
- **The model inside Genie.** `gpt-oss-120b`, first on Groq (free tier, rate limits ruined the first eval), then on AWS Bedrock. The eval numbers and costs below are from that model.
- **Not AI:** the dataset, and the decisions about what the product should and shouldn't do. Every number in the eval table is from an actual run, including the runs that failed.
