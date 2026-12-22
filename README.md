# twiggy genie

Order food from any MCP client (Claude Desktop, Cursor, Inspector...) or from Genie, our own chat UI.

Three parts:

- `server/` - commerce API (restaurants, menus, carts, orders + status simulator) and the MCP server at `/mcp`
- `web/` - Genie, the chat app (Next.js)
- `scripts/` - data fetch, seeding, evals

Still very much WIP.

## running locally

```
cp .env.example .env
npm install
./scripts/fetch-data.sh
npm run dev:server
npm run dev:web
```

API runs on :4000, web on :3000.

## test token

```
curl -X POST localhost:4000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token as `Authorization: Bearer <token>` against `/mcp`.

(not implemented yet)

## todo

- [ ] schema + seed from dataset
- [ ] auth (signup/login, profile)
- [ ] search w/ filters + ETA
- [ ] cart / orders / lifecycle simulator
- [ ] mcp tools
- [ ] genie agent + cart panel
- [ ] guardrails (allergens, diet, >2000 check, injection)
- [ ] evals
