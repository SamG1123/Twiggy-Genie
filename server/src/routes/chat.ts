import { Router, type Response } from "express";
import { z } from "zod";
import { requireUser } from "../auth.js";
import { getSession, resetSession, runTurn, type GenieEvent } from "../agent/genie.js";
import { orderEvents, getOrder } from "../services/orders.js";

const router = Router();

function sse(res: Response) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  return (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
}

// one chat turn, streamed back as server-sent events
router.post("/chat", requireUser, async (req, res) => {
  const body = z.object({ chat_id: z.string().max(100).optional(), message: z.string().min(1).max(2000) }).safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "bad_request", message: "message is required" });
    return;
  }
  const session = getSession(req.user!.id, body.data.chat_id);
  const send = sse(res);
  send({ type: "session", chat_id: session.id });

  const abort = new AbortController();
  res.on("close", () => abort.abort());
  // keep the connection busy while the model thinks, so proxies don't drop a quiet stream
  const ping = setInterval(() => res.write(": ping\n\n"), 10_000);
  try {
    await runTurn(req.user!, session, body.data.message, (e: GenieEvent) => send(e), { signal: abort.signal });
  } catch (e: any) {
    if (!abort.signal.aborted) {
      console.error("chat error", e);
      const m = String(e?.message ?? "");
      send({
        type: "error",
        message: m.includes("LLM_API_KEY") ? "The assistant isn't configured (missing LLM_API_KEY)." : m.startsWith("The model took too long") ? m : "Something went wrong talking to the model. Try again?",
      });
    }
  } finally {
    clearInterval(ping);
  }
  res.end();
});

router.delete("/chat/:id", requireUser, (req, res) => {
  resetSession(req.user!.id, String(req.params.id));
  res.json({ ok: true });
});

// live order status for the signed in user
router.get("/orders/live", requireUser, (req, res) => {
  const user = req.user!;
  const send = sse(res);
  const onStatus = (e: { orderId: number; userId: number; status: string }) => {
    if (e.userId !== user.id) return;
    try {
      send({ type: "order_status", order: getOrder(user, e.orderId) });
    } catch {
      /* order gone */
    }
  };
  orderEvents.on("status", onStatus);
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  res.on("close", () => {
    clearInterval(ping);
    orderEvents.off("status", onStatus);
  });
});

export default router;
