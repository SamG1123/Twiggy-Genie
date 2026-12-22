import "dotenv/config";
import express from "express";
import cors from "cors";
import evalRoutes from "./routes/eval.js";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api/eval", evalRoutes);

// TODO: mount /mcp (streamable http transport)

const port = Number(process.env.PORT) || 4000;
app.listen(port, () => {
  console.log(`server on :${port}`);
});
