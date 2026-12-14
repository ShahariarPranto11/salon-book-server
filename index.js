import "dotenv/config";
import express from "express";
import cors from "cors";

import { closeDB, connectDB, pingDB } from "./db.js";
import {
  verifyAdmin,
  verifyCustomer,
  verifyToken,
} from "./middleware/auth.js";
import usersRouter from "./routes/users.js";
import servicesRouter from "./routes/services.js";
import appointmentsRouter from "./routes/appointments.js";
import adminRouter from "./routes/admin.js";
import uploadsRouter from "./routes/uploads.js";
import paymentsRouter, {
  createCheckoutSession,
  handleStripeWebhook,
} from "./routes/payments.js";

const app = express();
const PORT = Number(process.env.PORT) || 5000;

// Allowed frontend origins (defaults to http://localhost:3000)
const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

// 1. Global middleware
app.use(
  cors({
    origin(origin, callback) {
      // Allow requests with no origin (Postman, curl, health checks)
      if (!origin || allowedOrigins.includes(origin.replace(/\/$/, ""))) {
        return callback(null, true);
      }
      return callback(new Error("CORS origin not allowed"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept"],
  })
);

// Stripe webhook MUST use express.raw() BEFORE express.json() so signature verification works
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  handleStripeWebhook
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// Ensure MongoDB is connected on Vercel Serverless cold starts
app.use(async (_req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    console.error("Database connection error:", error);
    res.status(503).json({
      success: false,
      message: "Database connection failed.",
    });
  }
});

// 2. Root & health check routes (checks if server and MongoDB are alive)
app.get("/", (_req, res) => {
  res.json({
    status: "ok",
    service: "salon-book-server",
    message: "SalonBook API is running.",
  });
});

async function healthCheck(_req, res) {
  try {
    await pingDB();
    res.json({
      status: "ok",
      service: "salon-book-server",
      database: "connected",
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      status: "degraded",
      service: "salon-book-server",
      database: "disconnected",
      timestamp: new Date().toISOString(),
    });
  }
}

app.get("/health", healthCheck);
app.get("/api/health", healthCheck);

// 3. Simple auth check routes (useful for verifying JWT & roles)
app.get("/api/auth/me", verifyToken, (req, res) => {
  res.json({ success: true, user: req.user });
});

app.get("/api/auth/customer-check", verifyToken, verifyCustomer, (req, res) => {
  res.json({ success: true, role: req.user.role, userId: req.user.id });
});

app.get("/api/auth/admin-check", verifyToken, verifyAdmin, (req, res) => {
  res.json({ success: true, role: req.user.role, userId: req.user.id });
});

// 4. Main feature routes
app.use("/api/users", usersRouter);
app.use("/api/services", servicesRouter);
app.use("/services", servicesRouter); // Preserves original /services path
app.use("/api/appointments", appointmentsRouter);
// Frontend Pay Now button calls POST /api/appointments/:id/pay
app.post(
  "/api/appointments/:id/pay",
  verifyToken,
  verifyCustomer,
  createCheckoutSession
);
app.use("/api/payments", paymentsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/uploads", uploadsRouter);

// 5. Fallback 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// 6. Fallback error handler (e.g., malformed JSON or CORS error)
app.use((err, _req, res, _next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res
      .status(400)
      .json({ success: false, message: "Invalid JSON payload." });
  }
  if (err?.message === "CORS origin not allowed") {
    return res
      .status(403)
      .json({ success: false, message: "Origin not allowed by CORS policy." });
  }
  console.error("Unhandled server error:", err);
  res.status(500).json({ success: false, message: "Internal Server Error" });
});

// 7. Connect to MongoDB first, then start listening for requests
let server;

async function startServer() {
  try {
    await connectDB();
    server = app.listen(PORT, () => {
      console.log(`SalonBook server running on http://localhost:${PORT}`);
      console.log(`Allowed CORS origin(s): ${allowedOrigins.join(", ")}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error.message);
    await closeDB().catch(() => {});
    process.exit(1);
  }
}

// Gracefully close server and MongoDB when stopped (Ctrl+C)
async function shutdown() {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeDB().catch(() => {});
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Only bind a local port when NOT running as a Vercel Serverless Function
if (!process.env.VERCEL) {
  startServer();
}

export default app;
