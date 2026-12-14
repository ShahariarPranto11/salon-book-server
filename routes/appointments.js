import express from "express";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import {
  verifyAdmin,
  verifyCustomer,
  verifyToken,
} from "../middleware/auth.js";

const router = express.Router();

// Small helper to format one appointment with its service (and optional customer) info
function buildAppointmentResponse(booking, service, customer = null) {
  const result = {
    id: booking._id.toString(),
    serviceId: booking.serviceId.toString(),
    customerId: booking.customerId,
    appointmentDate: booking.appointmentDate,
    timeSlot: booking.timeSlot,
    appointmentTime: booking.timeSlot,
    message: booking.message || "",
    notes: booking.message || "",
    servicePrice: booking.servicePrice,
    price: booking.servicePrice,
    paymentStatus: booking.paymentStatus === "paid" ? "paid" : "unpaid",
    status: booking.status,
    createdAt: booking.createdAt,
    requestedAt: booking.createdAt,
    updatedAt: booking.updatedAt || null,
    serviceName: service?.serviceName || "Salon Service",
    serviceCategory: service?.category || "General",
    serviceImage: service?.image || null,
    duration: service?.duration ? `${service.duration} min` : undefined,
  };

  if (customer) {
    result.customerName = customer.name || "";
    result.customerEmail = customer.email || "";
    result.customerImage = customer.image || null;
  }

  return result;
}

// ============================================================================
// CUSTOMER ROUTES
// ============================================================================

// 1. POST /api/appointments — Customer creates a new appointment request
router.post("/", verifyToken, verifyCustomer, async (req, res) => {
  try {
    const body = req.body || {};
    const serviceId = body.serviceId;
    const appointmentDate = body.appointmentDate;
    const timeSlot = body.timeSlot || body.appointmentTime;
    const message = body.message ?? body.notes ?? "";

    // 1. Validate service ID
    if (!serviceId || !ObjectId.isValid(serviceId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID." });
    }

    // 2. Validate appointmentDate (must be YYYY-MM-DD and not in the past)
    const today = new Date().toISOString().slice(0, 10);
    if (
      typeof appointmentDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate.trim()) ||
      appointmentDate.trim() < today
    ) {
      return res.status(400).json({
        success: false,
        message: "appointmentDate must be today or a future date (YYYY-MM-DD).",
      });
    }

    // 3. Validate timeSlot
    if (typeof timeSlot !== "string" || timeSlot.trim().length < 3) {
      return res
        .status(400)
        .json({ success: false, message: "Please choose a valid time slot." });
    }

    const serviceObjectId = new ObjectId(serviceId);
    const cleanDate = appointmentDate.trim();
    const cleanSlot = timeSlot.trim();
    const cleanMessage = typeof message === "string" ? message.trim() : "";

    const { servicesCollection, appointmentsCollection } = getCollections();

    // 4. Check that the service exists and is active (also read trusted price from DB)
    const service = await servicesCollection.findOne({ _id: serviceObjectId });
    if (!service) {
      return res
        .status(404)
        .json({ success: false, message: "Selected service was not found." });
    }
    if (service.status !== "active") {
      return res.status(400).json({
        success: false,
        message: "This service is currently inactive and cannot be booked.",
      });
    }

    // 5. Prevent duplicate active booking for the same service, date, and time slot
    const existing = await appointmentsCollection.findOne({
      serviceId: serviceObjectId,
      appointmentDate: cleanDate,
      timeSlot: cleanSlot,
      status: { $in: ["pending", "confirmed"] },
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: "This date and time slot is already booked. Choose another slot.",
      });
    }

    // 6. Security: ALWAYS set customerId, servicePrice, status, and paymentStatus on server
    const now = new Date();
    const newAppointment = {
      serviceId: serviceObjectId,
      customerId: req.user.id,
      appointmentDate: cleanDate,
      timeSlot: cleanSlot,
      message: cleanMessage,
      servicePrice: service.price,
      paymentStatus: "unpaid",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };

    const result = await appointmentsCollection.insertOne(newAppointment);

    res.status(201).json({
      success: true,
      message: "Appointment request submitted successfully.",
      data: buildAppointmentResponse(
        { ...newAppointment, _id: result.insertedId },
        service
      ),
    });
  } catch (error) {
    // Catches duplicate slot conflict enforced by our MongoDB unique index
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "This date and time slot is already booked. Choose another slot.",
      });
    }
    console.error("POST /api/appointments error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to create appointment." });
  }
});

// 2. GET /api/appointments/my — Customer views only their own appointments
router.get("/my", verifyToken, verifyCustomer, async (req, res) => {
  try {
    const { status } = req.query;
    const filter = { customerId: req.user.id };

    if (status && status !== "all") {
      if (!["pending", "confirmed", "cancelled"].includes(status)) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid status filter." });
      }
      filter.status = status;
    }

    const { appointmentsCollection, servicesCollection } = getCollections();
    const bookings = await appointmentsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    // Attach service details to each booking using a simple loop
    const data = [];
    for (const booking of bookings) {
      const service = await servicesCollection.findOne({ _id: booking.serviceId });
      data.push(buildAppointmentResponse(booking, service));
    }

    res.json({ success: true, data });
  } catch (error) {
    console.error("GET /api/appointments/my error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load appointments." });
  }
});

// ============================================================================
// ADMIN ROUTES
// ============================================================================

// 3. GET /api/appointments/admin (and /api/appointments) — Admin views all bookings
async function getAdminAppointments(req, res) {
  try {
    const { status, paymentStatus } = req.query;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;

    if (page < 1 || limit < 1 || limit > 100) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid page or limit value." });
    }

    const filter = {};
    if (status && status !== "all") {
      if (!["pending", "confirmed", "cancelled"].includes(status)) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid status filter." });
      }
      filter.status = status;
    }

    if (paymentStatus && paymentStatus !== "all") {
      if (paymentStatus !== "paid" && paymentStatus !== "unpaid") {
        return res
          .status(400)
          .json({ success: false, message: "Invalid paymentStatus filter." });
      }
      filter.paymentStatus = paymentStatus;
    }

    const { appointmentsCollection, servicesCollection, usersCollection } =
      getCollections();
    const skip = (page - 1) * limit;

    const bookings = await appointmentsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray();

    const total = await appointmentsCollection.countDocuments(filter);

    // Attach service and customer info to each booking
    const data = [];
    for (const booking of bookings) {
      const service = await servicesCollection.findOne({ _id: booking.serviceId });

      const cid = booking.customerId;
      const userQuery = ObjectId.isValid(cid)
        ? { $or: [{ _id: new ObjectId(cid) }, { _id: cid }, { id: cid }] }
        : { $or: [{ _id: cid }, { id: cid }] };

      const customer = await usersCollection.findOne(userQuery, {
        projection: { name: 1, email: 1, image: 1 },
      });

      data.push(buildAppointmentResponse(booking, service, customer));
    }

    // Count summary numbers for the Admin dashboard
    const allBookings = await appointmentsCollection
      .find({}, { projection: { status: 1, paymentStatus: 1 } })
      .toArray();

    let pending = 0;
    let confirmed = 0;
    let cancelled = 0;
    let paid = 0;
    let unpaid = 0;

    for (const b of allBookings) {
      if (b.status === "pending") pending++;
      else if (b.status === "confirmed") confirmed++;
      else if (b.status === "cancelled") cancelled++;

      if (b.paymentStatus === "paid") paid++;
      else unpaid++;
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
        total: allBookings.length,
        pending,
        confirmed,
        cancelled,
        paid,
        unpaid,
      },
    });
  } catch (error) {
    console.error("GET /api/appointments/admin error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load appointments." });
  }
}

router.get("/admin", verifyToken, verifyAdmin, getAdminAppointments);
router.get("/", verifyToken, verifyAdmin, getAdminAppointments);

// 4. PATCH /api/appointments/:id/confirm — Admin confirms a pending appointment
router.patch("/:id/confirm", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid appointment ID." });
    }

    const { appointmentsCollection, servicesCollection, usersCollection } =
      getCollections();
    const objectId = new ObjectId(id);

    // Only pending appointments can be confirmed
    const updated = await appointmentsCollection.findOneAndUpdate(
      { _id: objectId, status: "pending" },
      { $set: { status: "confirmed", updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    if (!updated) {
      const existing = await appointmentsCollection.findOne({ _id: objectId });
      if (!existing) {
        return res
          .status(404)
          .json({ success: false, message: "Appointment not found." });
      }
      return res.status(400).json({
        success: false,
        message: `Only pending appointments can be confirmed (current: ${existing.status}).`,
      });
    }

    const service = await servicesCollection.findOne({ _id: updated.serviceId });
    const cid = updated.customerId;
    const userQuery = ObjectId.isValid(cid)
      ? { $or: [{ _id: new ObjectId(cid) }, { _id: cid }, { id: cid }] }
      : { $or: [{ _id: cid }, { id: cid }] };
    const customer = await usersCollection.findOne(userQuery, {
      projection: { name: 1, email: 1, image: 1 },
    });

    res.json({
      success: true,
      message: "Appointment confirmed successfully.",
      data: buildAppointmentResponse(updated, service, customer),
    });
  } catch (error) {
    console.error("PATCH /api/appointments/:id/confirm error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to confirm appointment." });
  }
});

// ============================================================================
// SHARED AUTHENTICATED ROUTES (Role-checked)
// ============================================================================

// 5. PATCH /api/appointments/:id/cancel — Customer (own pending) or Admin (pending/confirmed)
router.patch("/:id/cancel", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid appointment ID." });
    }

    const { appointmentsCollection, servicesCollection } = getCollections();
    const objectId = new ObjectId(id);
    const isAdmin = req.user.role === "admin";

    // Customers can only cancel their own pending bookings; Admins can cancel pending or confirmed
    const updateFilter = isAdmin
      ? { _id: objectId, status: { $in: ["pending", "confirmed"] } }
      : { _id: objectId, customerId: req.user.id, status: "pending" };

    const updated = await appointmentsCollection.findOneAndUpdate(
      updateFilter,
      { $set: { status: "cancelled", updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    if (!updated) {
      const existing = await appointmentsCollection.findOne({ _id: objectId });
      if (!existing) {
        return res
          .status(404)
          .json({ success: false, message: "Appointment not found." });
      }
      if (!isAdmin && existing.customerId !== req.user.id) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to cancel this appointment.",
        });
      }
      if (existing.status === "cancelled") {
        return res.status(400).json({
          success: false,
          message: "This appointment is already cancelled.",
        });
      }
      return res.status(400).json({
        success: false,
        message: "Customers can only cancel pending appointment requests.",
      });
    }

    const service = await servicesCollection.findOne({ _id: updated.serviceId });

    res.json({
      success: true,
      message: "Appointment cancelled successfully.",
      data: buildAppointmentResponse(updated, service),
    });
  } catch (error) {
    console.error("PATCH /api/appointments/:id/cancel error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to cancel appointment." });
  }
});

// 6. GET /api/appointments/:id — Customer (own) or Admin (any): view one booking
router.get("/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid appointment ID." });
    }

    const { appointmentsCollection, servicesCollection } = getCollections();
    const booking = await appointmentsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: "Appointment not found." });
    }

    // Ownership check: customers can only view their own appointments
    if (req.user.role !== "admin" && booking.customerId !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view this appointment.",
      });
    }

    const service = await servicesCollection.findOne({ _id: booking.serviceId });

    res.json({
      success: true,
      data: buildAppointmentResponse(booking, service),
    });
  } catch (error) {
    console.error("GET /api/appointments/:id error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load appointment details." });
  }
});

export default router;
