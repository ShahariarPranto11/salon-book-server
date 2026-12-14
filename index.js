import express from "express";
import cors from "cors";

import { env, validateEnv } from "./src/config/env.js";
import { closeDatabase, connectToMongoDB } from "./src/config/db.js";
import { notFoundHandler } from "./src/middleware/notFound.js";
import { errorHandler } from "./src/middleware/errorHandler.js";
import healthRoutes from "./src/routes/health.routes.js";
import authRoutes from "./src/routes/auth.routes.js";
import usersRoutes from "./src/routes/users.routes.js";
import servicesRoutes from "./src/routes/services.routes.js";

const app = express();

app.disable("x-powered-by");

// CORS configured for the SalonBook Next.js frontend with credentials support
app.use(
  cors({
    origin(origin, callback) {
      // Allow non-browser requests (curl, health checks, webhooks)
      if (!origin) {
        return callback(null, true);
      }
      const normalized = origin.replace(/\/$/, "");
      if (env.clientOrigins.includes(normalized)) {
        return callback(null, true);
      }
      return callback(new Error("CORS origin not allowed"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept"],
  })
);

// Note: Future Stripe webhook route must be mounted with express.raw() BEFORE express.json().
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// Health check endpoints
app.use("/health", healthRoutes);
app.use("/api/health", healthRoutes);

// Auth verification endpoints (JWT + role checks)
app.use("/api/auth", authRoutes);

// User management endpoints (profile + admin customer management)
app.use("/api/users", usersRoutes);

// Services endpoints (preserves existing /services and adds /api/services)
app.use("/services", servicesRoutes);
app.use("/api/services", servicesRoutes);

// 404 and centralized error handlers
app.use(notFoundHandler);
app.use(errorHandler);

let server = null;

async function startServer() {
  try {
    validateEnv();
    await connectToMongoDB();

    server = app.listen(env.port, () => {
      console.log(
        `SalonBook server running on port ${env.port} (${env.nodeEnv})`
      );
      console.log(`Allowed CORS origin(s): ${env.clientOrigins.join(", ")}`);
    });
  } catch (err) {
    console.error("Failed to start SalonBook server:", err.message);
    await closeDatabase().catch(() => {});
    process.exit(1);
  }
}

async function shutdown(signal) {
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeDatabase().catch(() => {});
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startServer();

export { app, connectToMongoDB };
