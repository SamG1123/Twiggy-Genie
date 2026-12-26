import express from "express";
import cors from "cors";
import api, { errorHandler } from "./routes/api.js";
import chat from "./routes/chat.js";
import { requireUser } from "./auth.js";
import { handleMcp } from "./mcp.js";

export function createApp() {
  const app = express();
  app.use(cors({ exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"] }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // people keep opening the api url in a browser, point them at the actual app
  app.get("/", (_req, res) => {
    res.json({
      name: "twiggy api",
      web: process.env.WEB_URL || "https://twiggy-genie-sigma-seven.vercel.app",
      mcp: "/mcp",
      health: "/health",
      test_token: "POST /api/eval/token",
    });
  });

  app.use("/api", chat);
  app.use("/api", api);

  app.post("/mcp", requireUser, handleMcp);
  // stateless server: no SSE stream or sessions to resume/close
  app.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  });

  app.use(errorHandler);
  return app;
}
