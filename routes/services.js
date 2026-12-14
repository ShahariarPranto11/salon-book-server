import express from "express";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";

const router = express.Router();

// Short category links (e.g. "haircut") mapped to full category names
const CATEGORY_SLUGS = {
  haircut: "Haircut & Styling",
  coloring: "Hair Coloring",
  treatment: "Hair Treatment",
  facial: "Facial & Skincare",
  makeup: "Makeup",
  nails: "Manicure & Pedicure",
  spa: "Spa & Massage",
};

// ============================================================================
// ADMIN ROUTES (must be placed BEFORE "/:id" so "/admin" is not read as an ID)
// ============================================================================

// 1. GET /api/services/admin — Admin views all services (both active & inactive)
router.get("/admin", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { search, category, status, sort } = req.query;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 12;

    if (page < 1 || limit < 1 || limit > 50) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid page or limit value." });
    }

    // Build MongoDB filter based on optional query parameters
    const filter = {};
    if (status === "active" || status === "inactive") {
      filter.status = status;
    }
    if (category && category !== "all") {
      const catName =
        CATEGORY_SLUGS[category.trim().toLowerCase()] || category.trim();
      filter.category = new RegExp(`^${catName}$`, "i");
    }
    if (search && search.trim() !== "") {
      filter.serviceName = new RegExp(search.trim(), "i");
    }

    // Choose sort order
    let sortOption = { createdAt: -1 };
    if (sort === "price_asc" || sort === "asc") sortOption = { price: 1 };
    if (sort === "price_desc" || sort === "desc") sortOption = { price: -1 };

    const { servicesCollection } = getCollections();
    const skip = (page - 1) * limit;

    const services = await servicesCollection
      .find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .toArray();

    const total = await servicesCollection.countDocuments(filter);
    const activeCount = await servicesCollection.countDocuments({ status: "active" });
    const inactiveCount = await servicesCollection.countDocuments({
      status: "inactive",
    });

    // Convert MongoDB _id to string id for the frontend
    const data = [];
    for (const s of services) {
      data.push({
        id: s._id.toString(),
        serviceName: s.serviceName,
        category: s.category,
        description: s.description,
        price: s.price,
        duration: s.duration,
        image: s.image,
        status: s.status || "active",
        createdAt: s.createdAt || null,
        updatedAt: s.updatedAt || null,
      });
    }

    res.json({
      success: true,
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      summary: {
        total: activeCount + inactiveCount,
        active: activeCount,
        inactive: inactiveCount,
      },
    });
  } catch (error) {
    console.error("GET /api/services/admin error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load services." });
  }
});

// 2. GET /api/services/admin/:id — Admin views a single service (even if inactive)
router.get("/admin/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    const { servicesCollection } = getCollections();
    const service = await servicesCollection.findOne({ _id: new ObjectId(id) });

    if (!service) {
      return res
        .status(404)
        .json({ success: false, message: "Service not found." });
    }

    res.json({
      success: true,
      data: {
        id: service._id.toString(),
        serviceName: service.serviceName,
        category: service.category,
        description: service.description,
        price: service.price,
        duration: service.duration,
        image: service.image,
        status: service.status || "active",
        createdAt: service.createdAt || null,
        updatedAt: service.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("GET /api/services/admin/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load service." });
  }
});

// 3. POST /api/services — Admin creates a new salon service
router.post("/", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const {
      serviceName,
      category,
      description,
      price,
      duration,
      image,
      status,
    } = req.body || {};

    // Basic input validation
    if (!serviceName || !category || !description || !image) {
      return res.status(400).json({
        success: false,
        message: "serviceName, category, description, and image are required.",
      });
    }
    if (Number.isNaN(Number(price)) || Number(price) <= 0) {
      return res
        .status(400)
        .json({ success: false, message: "Price must be greater than 0." });
    }
    if (Number.isNaN(Number(duration)) || Number(duration) <= 0) {
      return res
        .status(400)
        .json({ success: false, message: "Duration must be greater than 0." });
    }
    // Service images come from ImgBB upload (HTTPS URL)
    if (typeof image !== "string" || !image.trim().startsWith("https://")) {
      return res.status(400).json({
        success: false,
        message: "Image must be a valid HTTPS URL (uploaded via ImgBB).",
      });
    }

    const newService = {
      serviceName: serviceName.trim(),
      category: category.trim(),
      description: description.trim(),
      price: Number(price),
      duration: Number(duration),
      image: image.trim(),
      status: status === "inactive" ? "inactive" : "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const { servicesCollection } = getCollections();
    const result = await servicesCollection.insertOne(newService);

    res.status(201).json({
      success: true,
      message: "Service created successfully.",
      data: { id: result.insertedId.toString(), ...newService },
    });
  } catch (error) {
    console.error("POST /api/services error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to create service." });
  }
});

// 4. PATCH /api/services/:id — Admin updates an existing service
router.patch("/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    const body = req.body || {};
    const updates = {};

    if (body.serviceName) updates.serviceName = body.serviceName.trim();
    if (body.category) updates.category = body.category.trim();
    if (body.description) updates.description = body.description.trim();

    if (body.price !== undefined) {
      if (Number.isNaN(Number(body.price)) || Number(body.price) <= 0) {
        return res
          .status(400)
          .json({ success: false, message: "Price must be greater than 0." });
      }
      updates.price = Number(body.price);
    }

    if (body.duration !== undefined) {
      if (Number.isNaN(Number(body.duration)) || Number(body.duration) <= 0) {
        return res.status(400).json({
          success: false,
          message: "Duration must be greater than 0.",
        });
      }
      updates.duration = Number(body.duration);
    }

    if (body.image !== undefined) {
      if (typeof body.image !== "string" || !body.image.trim().startsWith("https://")) {
        return res.status(400).json({
          success: false,
          message: "Image must be a valid HTTPS URL (uploaded via ImgBB).",
        });
      }
      updates.image = body.image.trim();
    }

    if (body.status !== undefined) {
      if (body.status !== "active" && body.status !== "inactive") {
        return res.status(400).json({
          success: false,
          message: "Status must be 'active' or 'inactive'.",
        });
      }
      updates.status = body.status;
    }

    if (Object.keys(updates).length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "No valid fields provided to update." });
    }

    updates.updatedAt = new Date();

    const { servicesCollection } = getCollections();
    const updated = await servicesCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updates },
      { returnDocument: "after" }
    );

    if (!updated) {
      return res
        .status(404)
        .json({ success: false, message: "Service not found." });
    }

    res.json({
      success: true,
      message: "Service updated successfully.",
      data: {
        id: updated._id.toString(),
        serviceName: updated.serviceName,
        category: updated.category,
        description: updated.description,
        price: updated.price,
        duration: updated.duration,
        image: updated.image,
        status: updated.status || "active",
        createdAt: updated.createdAt || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("PATCH /api/services/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update service." });
  }
});

// 5. PATCH /api/services/:id/status — Admin activates or deactivates a service
router.patch("/:id/status", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    const { status } = req.body || {};
    if (status !== "active" && status !== "inactive") {
      return res.status(400).json({
        success: false,
        message: "Status must be 'active' or 'inactive'.",
      });
    }

    const { servicesCollection } = getCollections();
    const updated = await servicesCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    if (!updated) {
      return res
        .status(404)
        .json({ success: false, message: "Service not found." });
    }

    res.json({
      success: true,
      message: `Service ${status === "active" ? "activated" : "deactivated"} successfully.`,
      data: {
        id: updated._id.toString(),
        serviceName: updated.serviceName,
        category: updated.category,
        description: updated.description,
        price: updated.price,
        duration: updated.duration,
        image: updated.image,
        status: updated.status,
        createdAt: updated.createdAt || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("PATCH /api/services/:id/status error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update service status." });
  }
});

// 6. DELETE /api/services/:id — Admin deletes a service
router.delete("/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    const { servicesCollection } = getCollections();
    const deleted = await servicesCollection.findOneAndDelete({
      _id: new ObjectId(id),
    });

    if (!deleted) {
      return res
        .status(404)
        .json({ success: false, message: "Service not found." });
    }

    res.json({
      success: true,
      message: "Service deleted successfully.",
      data: { id: deleted._id.toString() },
    });
  } catch (error) {
    console.error("DELETE /api/services/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to delete service." });
  }
});

// ============================================================================
// PUBLIC ROUTES (public users can ONLY see active services)
// ============================================================================

// 7. GET /api/services — Public: browse, search, filter, sort, and paginate active services
router.get("/", async (req, res) => {
  try {
    const { search, category, sort } = req.query;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 12;

    if (page < 1 || limit < 1 || limit > 50) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid page or limit value." });
    }

    // Security: always force status: "active" on public listing
    const filter = { status: "active" };

    if (category && category !== "all") {
      const catName =
        CATEGORY_SLUGS[category.trim().toLowerCase()] || category.trim();
      filter.category = new RegExp(`^${catName}$`, "i");
    }
    if (search && search.trim() !== "") {
      filter.serviceName = new RegExp(search.trim(), "i");
    }

    let sortOption = { createdAt: -1 };
    if (sort === "price_asc" || sort === "asc") sortOption = { price: 1 };
    if (sort === "price_desc" || sort === "desc") sortOption = { price: -1 };

    const { servicesCollection } = getCollections();
    const skip = (page - 1) * limit;

    const services = await servicesCollection
      .find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .toArray();

    const total = await servicesCollection.countDocuments(filter);

    const data = [];
    for (const s of services) {
      data.push({
        id: s._id.toString(),
        serviceName: s.serviceName,
        category: s.category,
        description: s.description,
        price: s.price,
        duration: s.duration,
        image: s.image,
        status: s.status,
        createdAt: s.createdAt || null,
        updatedAt: s.updatedAt || null,
      });
    }

    res.json({
      success: true,
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("GET /api/services error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load services." });
  }
});

// 8. GET /api/services/:id — Public: view one active service by ID
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    const { servicesCollection } = getCollections();
    const service = await servicesCollection.findOne({
      _id: new ObjectId(id),
      status: "active",
    });

    if (!service) {
      return res
        .status(404)
        .json({ success: false, message: "Service not found." });
    }

    res.json({
      success: true,
      data: {
        id: service._id.toString(),
        serviceName: service.serviceName,
        category: service.category,
        description: service.description,
        price: service.price,
        duration: service.duration,
        image: service.image,
        status: service.status,
        createdAt: service.createdAt || null,
        updatedAt: service.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("GET /api/services/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load service details." });
  }
});

export default router;
