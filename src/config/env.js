import "dotenv/config";

const rawOrigins = process.env.CLIENT_URL || "http://localhost:3000";
const betterAuthUrl = (
  process.env.BETTER_AUTH_URL || "http://localhost:3000"
).replace(/\/$/, "");

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT) || 5000,
  dbUri: process.env.DB_URI || "",
  dbName: process.env.DB_NAME || "salon-book",
  clientOrigins: rawOrigins
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean),
  betterAuthUrl,
  jwksUrl: process.env.BETTER_AUTH_JWKS_URL || `${betterAuthUrl}/api/auth/jwks`,
  jwtIssuer: (process.env.JWT_ISSUER || betterAuthUrl).replace(/\/$/, ""),
  jwtAudience: (process.env.JWT_AUDIENCE || betterAuthUrl).replace(/\/$/, ""),
};

export function validateEnv() {
  if (!env.dbUri) {
    throw new Error(
      "Missing required environment variable: DB_URI. Please configure it in .env."
    );
  }
}
