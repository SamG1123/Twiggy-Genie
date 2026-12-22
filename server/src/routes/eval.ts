import { Router } from "express";

const router = Router();

// creates a throwaway user with the given profile, returns a bearer token for /mcp
router.post("/token", (req, res) => {
  // TODO
  res.status(501).json({ error: "not implemented" });
});

export default router;
