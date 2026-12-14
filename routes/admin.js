import express from "express";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";

const router = express.Router();

// Only these transaction statuses count as verified successful payments
const SUCCESS_PAYMENT_STATUSES = ["paid", "succeeded", "completed"];

// ============================================================================
// 1. GET /api/admin/stats — Admin Dashboard Overview Statistics & Recent Bookings
// ============================================================================
router.get("/stats", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const {
      usersCollection,
      servicesCollection,
      appointmentsCollection,
      transactionsCollection,
    } = getCollections();

    // 1. Count users & customers
    const totalUsers = await usersCollection.countDocuments({});
    const registeredCustomers = await usersCollection.countDocuments({
      role: { $ne: "admin" },
    });

    // 2. Count services (total, active, inactive)
    const totalServices = await servicesCollection.countDocuments({});
    const activeServices = await servicesCollection.countDocuments({
      status: "active",
    });
    const inactiveServices = await servicesCollection.countDocuments({
      status: "inactive",
    });

    // 3. Count appointments by status
    const totalAppointments = await appointmentsCollection.countDocuments({});
    const pendingAppointments = await appointmentsCollection.countDocuments({
      status: "pending",
    });
    const confirmedAppointments = await appointmentsCollection.countDocuments({
      status: "confirmed",
    });
    const cancelledAppointments = await appointmentsCollection.countDocuments({
      status: "cancelled",
    });

    // 4. Calculate verified successful payments and total revenue
    // Only count transactions that actually succeeded (never pending/failed ones)
    const successfulTransactions = await transactionsCollection
      .find(
        { status: { $in: SUCCESS_PAYMENT_STATUSES } },
        { projection: { amount: 1 } }
      )
      .toArray();

    let totalRevenue = 0;
    for (const tx of successfulTransactions) {
      totalRevenue += Number(tx.amount) || 0;
    }
    totalRevenue = Math.round(totalRevenue * 100) / 100;

    // 5. Load the 5 most recent appointments for the overview table
    const latestBookings = await appointmentsCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();

    const recentAppointments = [];
    for (const booking of latestBookings) {
      // Find the service name
      const service = await servicesCollection.findOne(
        { _id: booking.serviceId },
        { projection: { serviceName: 1, category: 1 } }
      );

      // Find safe customer name & email (never expose private fields)
      const cid = booking.customerId;
      const userQuery = ObjectId.isValid(cid)
        ? { $or: [{ _id: new ObjectId(cid) }, { _id: cid }, { id: cid }] }
        : { $or: [{ _id: cid }, { id: cid }] };

      const customer = await usersCollection.findOne(userQuery, {
        projection: { name: 1, email: 1 },
      });

      recentAppointments.push({
        id: booking._id.toString(),
        customerName: customer?.name || "Customer",
        customerEmail: customer?.email || "",
        serviceName: service?.serviceName || "Salon Service",
        serviceCategory: service?.category || "General",
        appointmentDate: booking.appointmentDate,
        timeSlot: booking.timeSlot,
        servicePrice: booking.servicePrice,
        status: booking.status,
        paymentStatus: booking.paymentStatus || "unpaid",
        createdAt: booking.createdAt || null,
      });
    }

    res.json({
      success: true,
      data: {
        stats: {
          totalUsers,
          registeredCustomers,
          totalServices,
          activeServices,
          inactiveServices,
          totalAppointments,
          pendingAppointments,
          confirmedAppointments,
          cancelledAppointments,
          successfulPayments: successfulTransactions.length,
          totalRevenue,
        },
        recentAppointments,
      },
    });
  } catch (error) {
    console.error("GET /api/admin/stats error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load admin dashboard statistics.",
    });
  }
});

// ============================================================================
// 2. GET /api/admin/transactions — Admin Transaction Listing & Revenue Summary
// ============================================================================
router.get("/transactions", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { status } = req.query;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;

    if (page < 1 || limit < 1 || limit > 100) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid page or limit value." });
    }

    const filter = {};
    if (status && status !== "all") {
      filter.status = status;
    }

    const {
      transactionsCollection,
      usersCollection,
      appointmentsCollection,
      servicesCollection,
    } = getCollections();

    const skip = (page - 1) * limit;
    const transactions = await transactionsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray();

    const total = await transactionsCollection.countDocuments(filter);

    // Attach customer name/email and service name to each transaction
    const data = [];
    for (const tx of transactions) {
      let customerName = "Customer";
      let customerEmail = "";

      if (tx.customerId) {
        const cid = String(tx.customerId);
        const userQuery = ObjectId.isValid(cid)
          ? { $or: [{ _id: new ObjectId(cid) }, { _id: cid }, { id: cid }] }
          : { $or: [{ _id: cid }, { id: cid }] };
        const customer = await usersCollection.findOne(userQuery, {
          projection: { name: 1, email: 1 },
        });
        if (customer) {
          customerName = customer.name || "Customer";
          customerEmail = customer.email || "";
        }
      }

      let serviceName = "Salon Service";
      let appointmentDate = null;
      let timeSlot = null;

      if (tx.appointmentId && ObjectId.isValid(String(tx.appointmentId))) {
        const booking = await appointmentsCollection.findOne({
          _id: new ObjectId(String(tx.appointmentId)),
        });
        if (booking) {
          appointmentDate = booking.appointmentDate || null;
          timeSlot = booking.timeSlot || null;
          const service = await servicesCollection.findOne(
            { _id: booking.serviceId },
            { projection: { serviceName: 1 } }
          );
          if (service?.serviceName) {
            serviceName = service.serviceName;
          }
        }
      }

      data.push({
        id: tx._id.toString(),
        appointmentId: tx.appointmentId ? String(tx.appointmentId) : "",
        customerId: tx.customerId ? String(tx.customerId) : "",
        customerName,
        customerEmail,
        serviceName,
        appointmentDate,
        timeSlot,
        amount: Number(tx.amount) || 0,
        currency: tx.currency || "usd",
        stripeSessionId: tx.stripeSessionId || "",
        status: tx.status || "unknown",
        createdAt: tx.createdAt || null,
      });
    }

    // Calculate verified revenue summary from successful payments only
    const allSuccessful = await transactionsCollection
      .find(
        { status: { $in: SUCCESS_PAYMENT_STATUSES } },
        { projection: { amount: 1 } }
      )
      .toArray();

    let totalRevenue = 0;
    for (const tx of allSuccessful) {
      totalRevenue += Number(tx.amount) || 0;
    }
    totalRevenue = Math.round(totalRevenue * 100) / 100;

    const totalTransactions = await transactionsCollection.countDocuments({});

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
        totalTransactions,
        successfulPayments: allSuccessful.length,
        totalRevenue,
      },
    });
  } catch (error) {
    console.error("GET /api/admin/transactions error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load transactions.",
    });
  }
});

export default router;
