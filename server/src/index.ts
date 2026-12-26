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
});
