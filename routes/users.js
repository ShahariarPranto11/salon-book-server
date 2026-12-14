import express from "express";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";

const router = express.Router();

// Only select safe user fields (never return internal Better Auth fields)
const SAFE_FIELDS = {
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

// 1. GET /api/users/me — Get the logged-in user's own profile
router.get("/me", verifyToken, async (req, res) => {
  try {
    const { usersCollection } = getCollections();
    const id = req.user.id;
    const query = ObjectId.isValid(id)
      ? { $or: [{ _id: new ObjectId(id) }, { _id: id }, { id }] }
      : { $or: [{ _id: id }, { id }] };

    const user = await usersCollection.findOne(query, {
      projection: SAFE_FIELDS,
    });

    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User account not found." });
    }

    res.json({
      success: true,
      data: {
        id: user._id ? user._id.toString() : String(user.id),
        name: user.name || "",
        email: user.email || "",
        image: user.image || null,
        role: user.role === "admin" ? "admin" : "user",
        isBlocked: Boolean(user.isBlocked),
        createdAt: user.createdAt || null,
        updatedAt: user.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("GET /api/users/me error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load user profile." });
  }
});

// 2. PATCH /api/users/me — Update the logged-in user's name and/or profile image
router.patch("/me", verifyToken, async (req, res) => {
  try {
    const body = req.body || {};

    // Security: users can NEVER change their own role or blocked status
    if ("role" in body || "isBlocked" in body) {
      return res.status(403).json({
        success: false,
        message: "Users cannot modify their own role or blocked status.",
      });
    }

    if ("email" in body || "_id" in body || "id" in body) {
      return res.status(400).json({
        success: false,
        message: "Email and account ID cannot be changed here.",
      });
    }

    const updates = {};

    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.trim().length < 2) {
        return res.status(400).json({
          success: false,
          message: "Name must be at least 2 characters.",
        });
      }
      updates.name = body.name.trim();
    }

    if (body.image !== undefined) {
      if (body.image === null || body.image === "") {
        updates.image = null;
      } else if (
        typeof body.image === "string" &&
        body.image.trim().startsWith("https://")
      ) {
        updates.image = body.image.trim();
      } else {
        return res.status(400).json({
          success: false,
          message: "Profile image must be a valid HTTPS URL.",
        });
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "Provide name or image to update.",
      });
    }

    updates.updatedAt = new Date();

    const { usersCollection } = getCollections();
    const id = req.user.id;
    const query = ObjectId.isValid(id)
      ? { $or: [{ _id: new ObjectId(id) }, { _id: id }, { id }] }
      : { $or: [{ _id: id }, { id }] };

    const updated = await usersCollection.findOneAndUpdate(
      query,
      { $set: updates },
      { returnDocument: "after", projection: SAFE_FIELDS }
    );

    if (!updated) {
      return res
        .status(404)
        .json({ success: false, message: "User account not found." });
    }

    res.json({
      success: true,
      message: "Profile updated successfully.",
      data: {
        id: updated._id ? updated._id.toString() : String(updated.id),
        name: updated.name || "",
        email: updated.email || "",
        image: updated.image || null,
        role: updated.role === "admin" ? "admin" : "user",
        isBlocked: Boolean(updated.isBlocked),
        createdAt: updated.createdAt || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("PATCH /api/users/me error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update profile." });
  }
});

// 3. GET /api/users — Admin: list all registered users with search & filters
router.get("/", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { search, role, status } = req.query;
    const filter = {};

    if (role === "admin") {
      filter.role = "admin";
    } else if (role === "user") {
      filter.role = { $in: ["user", null] };
    }

    if (status === "blocked") {
      filter.isBlocked = true;
    } else if (status === "active") {
      filter.isBlocked = { $ne: true };
    }

    if (search && search.trim() !== "") {
      const regex = new RegExp(search.trim(), "i");
      filter.$or = [{ name: regex }, { email: regex }];
    }

    const { usersCollection } = getCollections();
    const users = await usersCollection
      .find(filter, { projection: SAFE_FIELDS })
      .sort({ createdAt: -1 })
      .toArray();

    const data = [];
    for (const u of users) {
      data.push({
        id: u._id ? u._id.toString() : String(u.id),
        name: u.name || "",
        email: u.email || "",
        image: u.image || null,
        role: u.role === "admin" ? "admin" : "user",
        isBlocked: Boolean(u.isBlocked),
        createdAt: u.createdAt || null,
        updatedAt: u.updatedAt || null,
      });
    }

    // Count summary numbers for the Admin Manage Users cards
    const allUsers = await usersCollection
      .find({}, { projection: { role: 1, isBlocked: 1 } })
      .toArray();

    let customers = 0;
    let admins = 0;
    let active = 0;
    let blocked = 0;

    for (const u of allUsers) {
      if (u.role === "admin") admins++;
      else customers++;
      if (u.isBlocked === true) blocked++;
      else active++;
    }

    res.json({
      success: true,
      data,
      summary: { total: allUsers.length, customers, admins, active, blocked },
    });
  } catch (error) {
    console.error("GET /api/users error:", error);
    res.status(500).json({ success: false, message: "Failed to load users." });
  }
});

// 4. GET /api/users/:id — Get one user's details (Admin: anyone, Customer: self only)
router.get("/:id", verifyToken, async (req, res) => {
  try {
    const targetId = req.params.id.trim();

    // Ownership check: a customer cannot view another user's private profile
    if (req.user.role !== "admin" && targetId !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view another user's details.",
      });
    }

    const { usersCollection } = getCollections();
    const query = ObjectId.isValid(targetId)
      ? { $or: [{ _id: new ObjectId(targetId) }, { _id: targetId }, { id: targetId }] }
      : { $or: [{ _id: targetId }, { id: targetId }] };

    const user = await usersCollection.findOne(query, {
      projection: SAFE_FIELDS,
    });

    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found." });
    }

    res.json({
      success: true,
      data: {
        id: user._id ? user._id.toString() : String(user.id),
        name: user.name || "",
        email: user.email || "",
        image: user.image || null,
        role: user.role === "admin" ? "admin" : "user",
        isBlocked: Boolean(user.isBlocked),
        createdAt: user.createdAt || null,
        updatedAt: user.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("GET /api/users/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load user details." });
  }
});

// 5. PATCH /api/users/:id/block — Admin: block a customer
router.patch("/:id/block", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const targetId = req.params.id.trim();

    if (targetId === req.user.id) {
      return res.status(400).json({
        success: false,
        message: "You cannot block your own account.",
      });
    }

    const { usersCollection } = getCollections();
    const query = ObjectId.isValid(targetId)
      ? { $or: [{ _id: new ObjectId(targetId) }, { _id: targetId }, { id: targetId }] }
      : { $or: [{ _id: targetId }, { id: targetId }] };

    const target = await usersCollection.findOne(query, {
      projection: SAFE_FIELDS,
    });

    if (!target) {
      return res
        .status(404)
        .json({ success: false, message: "User not found." });
    }

    if (target.role === "admin") {
      return res.status(400).json({
        success: false,
        message: "Admin accounts cannot be blocked.",
      });
    }

    const updated = await usersCollection.findOneAndUpdate(
      query,
      { $set: { isBlocked: true, updatedAt: new Date() } },
      { returnDocument: "after", projection: SAFE_FIELDS }
    );

    res.json({
      success: true,
      message: "Customer account has been blocked.",
      data: {
        id: updated._id ? updated._id.toString() : String(updated.id),
        name: updated.name || "",
        email: updated.email || "",
        image: updated.image || null,
        role: "user",
        isBlocked: true,
        createdAt: updated.createdAt || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("PATCH /api/users/:id/block error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to block customer." });
  }
});

// 6. PATCH /api/users/:id/unblock — Admin: unblock a customer
router.patch("/:id/unblock", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const targetId = req.params.id.trim();

    if (targetId === req.user.id) {
      return res.status(400).json({
        success: false,
        message: "You cannot modify your own blocked status.",
      });
    }

    const { usersCollection } = getCollections();
    const query = ObjectId.isValid(targetId)
      ? { $or: [{ _id: new ObjectId(targetId) }, { _id: targetId }, { id: targetId }] }
      : { $or: [{ _id: targetId }, { id: targetId }] };

    const target = await usersCollection.findOne(query, {
      projection: SAFE_FIELDS,
    });

    if (!target) {
      return res
        .status(404)
        .json({ success: false, message: "User not found." });
    }

    if (target.role === "admin") {
      return res.status(400).json({
        success: false,
        message: "Admin accounts cannot be modified here.",
      });
    }

    const updated = await usersCollection.findOneAndUpdate(
      query,
      { $set: { isBlocked: false, updatedAt: new Date() } },
      { returnDocument: "after", projection: SAFE_FIELDS }
    );

    res.json({
      success: true,
      message: "Customer account has been unblocked.",
      data: {
        id: updated._id ? updated._id.toString() : String(updated.id),
        name: updated.name || "",
        email: updated.email || "",
        image: updated.image || null,
        role: "user",
        isBlocked: false,
        createdAt: updated.createdAt || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("PATCH /api/users/:id/unblock error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to unblock customer." });
  }
});

export default router;
