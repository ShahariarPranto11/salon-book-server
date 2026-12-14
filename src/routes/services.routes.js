import { Router } from "express";
import { getCollections } from "../config/db.js";

const router = Router();

// Preserves existing GET /services behavior (also mounted at /api/services)
router.get("/", async (_req, res) => {
  const { services } = getCollections();
  const list = await services.find({}).toArray();
  res.json(list);
});

export default router;
