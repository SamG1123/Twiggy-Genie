import "dotenv/config";
import { createApp } from "./app.js";
import { seedDemoUser, seedIfEmpty } from "./seed.js";
import { startSimulator } from "./services/orders.js";

seedIfEmpty();
seedDemoUser();
startSimulator();

const port = Number(process.env.PORT) || 4000;
createApp().listen(port, () => {
  console.log(`server on :${port}`);
  keepAwake();
});

// render's free plan sleeps after 15 min without outside traffic (and wipes the disk when it does).
// render sets RENDER_EXTERNAL_URL, so on render we ping our own public url every 10 min.
// set KEEP_AWAKE=off to stop it. the github action in .github/workflows/keep-awake.yml is the backup
function keepAwake() {
  const base = process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base || process.env.KEEP_AWAKE === "off") return;
  const ping = () => fetch(`${base.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(15000) }).catch(() => {});
  setInterval(ping, 10 * 60 * 1000).unref();
  console.log(`keep-awake: pinging ${base}/health every 10 min`);
}
