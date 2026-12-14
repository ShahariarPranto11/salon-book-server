import { ObjectId } from "mongodb";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify } from "jose";

import { env } from "../config/env.js";
import { getCollections } from "../config/db.js";
import { AppError } from "./errorHandler.js";

let cachedJwks = null;

function getDefaultJwks() {
  if (!cachedJwks) {
    cachedJwks = createRemoteJWKSet(new URL(env.jwksUrl));
  }
  return cachedJwks;
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== "string") {
    return null;
  }

  const [scheme, token, ...rest] = authHeader.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token || rest.length > 0) {
    return null;
  }

  return token;
}

async function findLiveUserById(userId) {
  const { users } = getCollections();
  const filters = [{ _id: userId }, { id: userId }];

  if (ObjectId.isValid(userId)) {
    filters.unshift({ _id: new ObjectId(userId) });
  }

  return users.findOne(
    { $or: filters },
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
}

/**
 * Factory for JWT verification middleware.
 * Defaults to verifying against Better Auth's remote JWKS endpoint and
 * resolving the live user record from MongoDB (never trusting stale claims or request bodies).
 */
export function createVerifyAuth(options = {}) {
  const resolveKey = options.keyResolver ?? getDefaultJwks();
  const issuer = options.issuer ?? env.jwtIssuer;
  const audience = options.audience ?? env.jwtAudience;
  const lookupUser = options.lookupUser ?? findLiveUserById;

  return async function verifyAuthMiddleware(req, _res, next) {
    const token = extractBearerToken(req);
    if (!token) {
      return next(
        new AppError("Authentication required. Missing Bearer token.", 401)
      );
    }

    let payload;
    try {
      const verified = await jwtVerify(token, resolveKey, {
        issuer,
        audience,
      });
      payload = verified.payload;
    } catch (err) {
      if (err instanceof joseErrors.JWTExpired) {
        return next(
          new AppError(
            "Authentication token has expired. Please sign in again.",
            401
          )
        );
      }

      if (
        err instanceof joseErrors.JWSSignatureVerificationFailed ||
        err instanceof joseErrors.JWSInvalid ||
        err instanceof joseErrors.JWTInvalid ||
        err instanceof joseErrors.JWTClaimValidationFailed ||
        err instanceof joseErrors.JWKSNoMatchingKey
      ) {
        return next(new AppError("Invalid authentication token.", 401));
      }

      // Network / JWKS endpoint unreachable errors
      console.error("[Auth JWKS Error]", err);
      return next(
        new AppError(
          "Authentication verification service is temporarily unavailable.",
          503
        )
      );
    }

    const userId =
      typeof payload.sub === "string" && payload.sub.trim()
        ? payload.sub.trim()
        : typeof payload.id === "string" && payload.id.trim()
          ? payload.id.trim()
          : null;

    if (!userId) {
      return next(
        new AppError("Invalid authentication token: missing subject.", 401)
      );
    }

    const user = await lookupUser(userId);
    if (!user) {
      return next(
        new AppError("Authenticated user account was not found.", 401)
      );
    }

    if (user.isBlocked === true) {
      return next(
        new AppError(
          "Your account has been blocked. Please contact support.",
          403
        )
      );
    }

    req.user = {
      id: user._id ? user._id.toString() : String(user.id),
      name: user.name ?? "",
      email: user.email ?? "",
      image: user.image ?? null,
      role: user.role === "admin" ? "admin" : "user",
      isBlocked: Boolean(user.isBlocked),
    };
    req.jwtPayload = payload;

    return next();
  };
}

export const verifyAuth = createVerifyAuth();

export function requireRole(...allowedRoles) {
  return function roleGuard(req, _res, next) {
    if (!req.user) {
      return next(new AppError("Authentication required.", 401));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError("You do not have permission to access this resource.", 403)
      );
    }

    return next();
  };
}

export const requireAdmin = requireRole("admin");
export const requireCustomer = requireRole("user");
