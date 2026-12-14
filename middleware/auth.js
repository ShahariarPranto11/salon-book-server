import { ObjectId } from "mongodb";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify } from "jose";
import { getCollections } from "../db.js";

// Better Auth exposes its public signing keys (JWKS) at /api/auth/jwks.
// We create the remote JWKS loader once and reuse it for every request.
let jwks;
function getJWKS() {
  if (!jwks) {
    const authUrl = (
      process.env.BETTER_AUTH_URL || "http://localhost:3000"
    ).replace(/\/$/, "");
    const jwksUrl =
      process.env.BETTER_AUTH_JWKS_URL || `${authUrl}/api/auth/jwks`;
    jwks = createRemoteJWKSet(new URL(jwksUrl));
  }
  return jwks;
}

// Middleware 1: Verifies the JWT token and loads the real user from MongoDB.
export async function verifyToken(req, res, next) {
  try {
    // 1. Read the Authorization header: "Bearer <token>"
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Missing Bearer token.",
      });
    }

    const token = authHeader.split(" ")[1];
    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Missing Bearer token.",
      });
    }

    // 2. Verify token signature, expiration, issuer, and audience using Better Auth's public keys
    const authUrl = (
      process.env.BETTER_AUTH_URL || "http://localhost:3000"
    ).replace(/\/$/, "");
    const issuer = (process.env.JWT_ISSUER || authUrl).replace(/\/$/, "");
    const audience = (process.env.JWT_AUDIENCE || authUrl).replace(/\/$/, "");

    let payload;
    try {
      const verified = await jwtVerify(token, getJWKS(), {
        issuer,
        audience,
      });
      payload = verified.payload;
    } catch (err) {
      if (err instanceof joseErrors.JWTExpired) {
        return res.status(401).json({
          success: false,
          message: "Authentication token has expired. Please sign in again.",
        });
      }

      if (
        err instanceof joseErrors.JWSSignatureVerificationFailed ||
        err instanceof joseErrors.JWSInvalid ||
        err instanceof joseErrors.JWTInvalid ||
        err instanceof joseErrors.JWTClaimValidationFailed ||
        err instanceof joseErrors.JWKSNoMatchingKey
      ) {
        return res.status(401).json({
          success: false,
          message: "Invalid authentication token.",
        });
      }

      console.error("JWKS verification error:", err);
      return res.status(503).json({
        success: false,
        message:
          "Authentication verification service is temporarily unavailable.",
      });
    }

    // 3. Get the user's ID from the verified token (never from req.body!)
    const userId = payload.sub || payload.id;
    if (!userId || typeof userId !== "string") {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication token: missing user ID.",
      });
    }

    // 4. Look up the live user in MongoDB so role changes or blocks take effect immediately
    const { usersCollection } = getCollections();
    const idFilters = [{ _id: userId }, { id: userId }];
    if (ObjectId.isValid(userId)) {
      idFilters.unshift({ _id: new ObjectId(userId) });
    }

    const user = await usersCollection.findOne(
      { $or: idFilters },
      {
        projection: {
          _id: 1,
          id: 1,
          name: 1,
          email: 1,
          image: 1,
          role: 1,
          isBlocked: 1,
        },
      }
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Authenticated user account was not found.",
      });
    }

    // 5. Block access if the admin has blocked this account
    if (user.isBlocked === true) {
      return res.status(403).json({
        success: false,
        message: "Your account has been blocked. Please contact support.",
      });
    }

    // 6. Attach safe user info to req.user for the route handler to use
    req.user = {
      id: user._id ? user._id.toString() : String(user.id),
      name: user.name || "",
      email: user.email || "",
      image: user.image || null,
      role: user.role === "admin" ? "admin" : "user",
      isBlocked: false,
    };

    next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    return res.status(500).json({
      success: false,
      message: "Authentication check failed.",
    });
  }
}

// Middleware 2: Allows only users with role === "admin"
export function verifyAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
  }

  if (req.user.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Admin access required.",
    });
  }

  next();
}

// Middleware 3: Allows only customers with role === "user"
export function verifyCustomer(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
  }

  if (req.user.role !== "user") {
    return res.status(403).json({
      success: false,
      message: "Customer access required.",
    });
  }

  next();
}
