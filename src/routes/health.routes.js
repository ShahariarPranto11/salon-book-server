import { Router } from "express";
import { pingDatabase } from "../config/db.js";

const router = Router();

router.get("/", async (_req, res) => {
  try {
    await pingDatabase();
    res.status(200).json({
      status: "ok",
      service: "salon-book-server",
      database: "connected",
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      status: "degraded",
      service: "salon-book-server",
      database: "disconnected",
      message: "Database connectivity check failed.",
      timestamp: new Date().toISOString(),
    });
  }
});

export default router;
