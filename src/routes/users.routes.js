import { Router } from "express";
import { ObjectId } from "mongodb";

import { getCollections } from "../config/db.js";
import { requireAdmin, verifyAuth } from "../middleware/auth.js";
import { AppError } from "../middleware/errorHandler.js";

const router = Router();

const SAFE_USER_PROJECTION = {
  _id: 1,
  id: 1,
  name: 1,
  email: 1,
  image: 1,
  role: 1,
  isBlocked: 1,
  createdAt: 1,
  updatedAt: 1,
};

function sanitizeUser(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : String(doc.id),
    name: doc.name ?? "",
    email: doc.email ?? "",
    image: doc.image ?? null,
    role: doc.role === "admin" ? "admin" : "user",
    isBlocked: Boolean(doc.isBlocked),
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

function buildUserIdFilter(userId) {
  const filters = [{ _id: userId }, { id: userId }];
  if (ObjectId.isValid(userId)) {
    filters.unshift({ _id: new ObjectId(userId) });
  }
  return { $or: filters };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isSafeHttpsUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

// 1. Retrieve authenticated user's profile
router.get("/me", verifyAuth, async (req, res, next) => {
  const { users } = getCollections();
  const user = await users.findOne(buildUserIdFilter(req.user.id), {
    projection: SAFE_USER_PROJECTION,
  });

  if (!user) {
    return next(new AppError("User account not found.", 404));
  }

  return res.status(200).json({
    success: true,
    data: sanitizeUser(user),
  });
});

// 2. Update authenticated user's permitted profile fields (name, image)
router.patch("/me", verifyAuth, async (req, res, next) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return next(new AppError("Invalid request body.", 400));
  }

  // Explicitly forbid self-modification of role or blocked status
  if ("role" in body || "isBlocked" in body) {
    return next(
      new AppError(
        "Users cannot modify their own role or blocked status.",
        403
      )
    );
  }

  if ("email" in body || "emailVerified" in body || "_id" in body || "id" in body) {
    return next(
      new AppError("Email and account identifiers cannot be changed here.", 400)
    );
  }

  const updates = {};

  if ("name" in body) {
    if (typeof body.name !== "string") {
      return next(new AppError("Name must be a string.", 400));
    }
    const trimmedName = body.name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      return next(
        new AppError("Name must be between 2 and 100 characters.", 400)
      );
    }
    updates.name = trimmedName;
  }

  if ("image" in body) {
    if (body.image === null || body.image === "") {
      updates.image = null;
    } else if (typeof body.image === "string") {
      const trimmedImage = body.image.trim();
      if (!trimmedImage) {
        updates.image = null;
      } else if (!isSafeHttpsUrl(trimmedImage)) {
        return next(
          new AppError("Profile image URL must be a valid HTTPS link.", 400)
        );
      } else {
        updates.image = trimmedImage;
      }
    } else {
      return next(new AppError("Profile image must be an HTTPS URL or null.", 400));
    }
  }

  if (Object.keys(updates).length === 0) {
    return next(
      new AppError(
        "Provide at least one permitted field to update (name or image).",
        400
      )
    );
  }

  updates.updatedAt = new Date();

  const { users } = getCollections();
  const updated = await users.findOneAndUpdate(
    buildUserIdFilter(req.user.id),
    { $set: updates },
    {
      returnDocument: "after",
      projection: SAFE_USER_PROJECTION,
    }
  );

  if (!updated) {
    return next(new AppError("User account not found.", 404));
  }

  return res.status(200).json({
    success: true,
    message: "Profile updated successfully.",
    data: sanitizeUser(updated),
  });
});

// 3. Retrieve users for admin management
router.get("/", verifyAuth, requireAdmin, async (req, res, next) => {
  const { search, role, status } = req.query;
  const query = {};

  if (typeof role === "string" && role !== "all" && role.trim() !== "") {
    if (role !== "admin" && role !== "user") {
      return next(new AppError("Invalid role filter. Use 'user' or 'admin'.", 400));
    }
    query.role = role === "user" ? { $in: ["user", null] } : "admin";
  }

  if (typeof status === "string" && status !== "all" && status.trim() !== "") {
    if (status !== "active" && status !== "blocked") {
      return next(
        new AppError("Invalid status filter. Use 'active' or 'blocked'.", 400)
      );
    }
    query.isBlocked = status === "blocked" ? true : { $ne: true };
  }

  if (typeof search === "string" && search.trim() !== "") {
    const regex = new RegExp(escapeRegex(search.trim()), "i");
    query.$or = [{ name: regex }, { email: regex }];
  }

  const { users } = getCollections();
  const [docs, allDocs] = await Promise.all([
    users
      .find(query, { projection: SAFE_USER_PROJECTION })
      .sort({ createdAt: -1 })
      .toArray(),
    users
      .find({}, { projection: { role: 1, isBlocked: 1 } })
      .toArray(),
  ]);

  const sanitized = docs.map(sanitizeUser);
  const summary = allDocs.reduce(
    (acc, doc) => {
      acc.total += 1;
      if (doc.role === "admin") acc.admins += 1;
      else acc.customers += 1;
      if (doc.isBlocked === true) acc.blocked += 1;
      else acc.active += 1;
      return acc;
    },
    { total: 0, customers: 0, admins: 0, active: 0, blocked: 0 }
  );

  return res.status(200).json({
    success: true,
    data: sanitized,
    summary,
  });
});

// 4. Retrieve user details when authorized (admin or self only)
router.get("/:id", verifyAuth, async (req, res, next) => {
  const targetId = req.params.id?.trim();
  if (!targetId) {
    return next(new AppError("User ID is required.", 400));
  }

  const isAdmin = req.user.role === "admin";
  if (!isAdmin && targetId !== req.user.id) {
    return next(
      new AppError(
        "You do not have permission to access another user's details.",
        403
      )
    );
  }

  const { users } = getCollections();
  const doc = await users.findOne(buildUserIdFilter(targetId), {
    projection: SAFE_USER_PROJECTION,
  });

  if (!doc) {
    return next(new AppError("User not found.", 404));
  }

  return res.status(200).json({
    success: true,
    data: sanitizeUser(doc),
  });
});

// 5. Block a customer (Admin only)
router.patch("/:id/block", verifyAuth, requireAdmin, async (req, res, next) => {
  const targetId = req.params.id?.trim();
  if (!targetId) {
    return next(new AppError("User ID is required.", 400));
  }

  if (targetId === req.user.id) {
    return next(new AppError("You cannot block your own account.", 400));
  }

  const { users } = getCollections();
  const target = await users.findOne(buildUserIdFilter(targetId), {
    projection: SAFE_USER_PROJECTION,
  });

  if (!target) {
    return next(new AppError("User not found.", 404));
  }

  if (target.role === "admin") {
    return next(new AppError("Admin accounts cannot be blocked.", 400));
  }

  const updated = await users.findOneAndUpdate(
    buildUserIdFilter(targetId),
    { $set: { isBlocked: true, updatedAt: new Date() } },
    { returnDocument: "after", projection: SAFE_USER_PROJECTION }
  );

  return res.status(200).json({
    success: true,
    message: "Customer account has been blocked.",
    data: sanitizeUser(updated),
  });
});

// 6. Unblock a customer (Admin only)
router.patch("/:id/unblock", verifyAuth, requireAdmin, async (req, res, next) => {
  const targetId = req.params.id?.trim();
  if (!targetId) {
    return next(new AppError("User ID is required.", 400));
  }

  if (targetId === req.user.id) {
    return next(
      new AppError("You cannot modify your own blocked status.", 400)
    );
  }

  const { users } = getCollections();
  const target = await users.findOne(buildUserIdFilter(targetId), {
    projection: SAFE_USER_PROJECTION,
  });

  if (!target) {
    return next(new AppError("User not found.", 404));
  }

  if (target.role === "admin") {
    return next(new AppError("Admin accounts cannot be modified here.", 400));
  }

  const updated = await users.findOneAndUpdate(
    buildUserIdFilter(targetId),
    { $set: { isBlocked: false, updatedAt: new Date() } },
    { returnDocument: "after", projection: SAFE_USER_PROJECTION }
  );

  return res.status(200).json({
    success: true,
    message: "Customer account has been unblocked.",
    data: sanitizeUser(updated),
  });
});

export default router;
