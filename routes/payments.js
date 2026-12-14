import express from "express";
import Stripe from "stripe";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import { verifyCustomer, verifyToken } from "../middleware/auth.js";

const router = express.Router();

// Lazy-load the Stripe client using the backend secret key (never exposed to frontend)
let stripeClient = null;
function getStripe() {
  if (!stripeClient) {
    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      const err = new Error(
        "STRIPE_SECRET_KEY is not configured on the backend server."
      );
      err.statusCode = 500;
      throw err;
    }
    stripeClient = new Stripe(secretKey);
  }
  return stripeClient;
}

// Shared idempotent helper used by BOTH the Stripe Webhook and verify-session.
// It ONLY accepts a verified Stripe Checkout Session object from Stripe itself.
async function recordVerifiedPayment(session) {
  if (!session || session.payment_status !== "paid") {
    return { status: "unpaid" };
  }

  const appointmentId = session.metadata?.appointmentId;
  if (!appointmentId || !ObjectId.isValid(appointmentId)) {
    return { status: "missing_appointment_id" };
  }

  const { appointmentsCollection, transactionsCollection } = getCollections();

  // Idempotency check #1: Skip if this Stripe session was already recorded
  const existingTx = await transactionsCollection.findOne({
    stripeSessionId: session.id,
  });
  if (existingTx) {
    return { status: "duplicate" };
  }

  const appointmentObjectId = new ObjectId(appointmentId);
  const appointment = await appointmentsCollection.findOne({
    _id: appointmentObjectId,
  });

  if (!appointment) {
    return { status: "appointment_not_found" };
  }

  const verifiedAmount =
    typeof session.amount_total === "number"
      ? Math.round(session.amount_total) / 100
      : Number(appointment.servicePrice);

  const transactionDoc = {
    appointmentId: appointmentObjectId,
    customerId: appointment.customerId,
    amount: verifiedAmount,
    currency: (session.currency || "usd").toLowerCase(),
    stripeSessionId: session.id,
    status: "paid",
    createdAt: new Date(),
  };

  // Idempotency check #2: Unique index on stripeSessionId prevents race-condition duplicates
  try {
    await transactionsCollection.insertOne(transactionDoc);
  } catch (insertErr) {
    if (insertErr?.code === 11000) {
      return { status: "duplicate" };
    }
    throw insertErr;
  }

  // Mark the appointment as paid in MongoDB
  await appointmentsCollection.updateOne(
    { _id: appointmentObjectId, paymentStatus: { $ne: "paid" } },
    {
      $set: {
        paymentStatus: "paid",
        stripeSessionId: session.id,
        paidAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );

  return { status: "processed" };
}

// ============================================================================
// 1. Create Stripe Checkout Session
//    Used by BOTH:
//    - POST /api/payments/checkout  (body: { appointmentId })
//    - POST /api/appointments/:id/pay  (param: :id — used by frontend Pay Now)
// ============================================================================
export async function createCheckoutSession(req, res) {
  try {
    const appointmentId = req.params.id || req.body?.appointmentId;

    if (!appointmentId || !ObjectId.isValid(appointmentId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid appointment ID." });
    }

    const { appointmentsCollection, servicesCollection } = getCollections();
    const appointment = await appointmentsCollection.findOne({
      _id: new ObjectId(appointmentId),
    });

    if (!appointment) {
      return res
        .status(404)
        .json({ success: false, message: "Appointment not found." });
    }

    // Security 1: Only the customer who owns this booking can pay for it
    if (appointment.customerId !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to pay for this appointment.",
      });
    }

    // Security 2: Only confirmed appointments can be paid (never pending or cancelled)
    if (appointment.status !== "confirmed") {
      return res.status(400).json({
        success: false,
        message:
          appointment.status === "cancelled"
            ? "Cancelled appointments cannot be paid for."
            : "Only confirmed appointments can be paid for.",
      });
    }

    // Security 3: Prevent paying twice for an already-paid appointment
    if (appointment.paymentStatus === "paid") {
      return res.status(400).json({
        success: false,
        message: "This appointment is already paid.",
      });
    }

    // Security 4: ALWAYS use the trusted servicePrice stored in MongoDB (never req.body.price)
    const trustedPrice = Number(appointment.servicePrice);
    if (!Number.isFinite(trustedPrice) || trustedPrice <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment price on record.",
      });
    }

    const service = await servicesCollection.findOne(
      { _id: appointment.serviceId },
      { projection: { serviceName: 1, category: 1 } }
    );

    const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000")
      .split(",")[0]
      .trim()
      .replace(/\/$/, "");

    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: req.user.email || undefined,
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: Math.round(trustedPrice * 100), // Stripe expects cents
            product_data: {
              name: service?.serviceName || "SalonBook Appointment",
              description: `${appointment.appointmentDate} at ${appointment.timeSlot}`,
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        appointmentId: appointment._id.toString(),
        customerId: req.user.id,
      },
      success_url: `${clientUrl}/dashboard/user/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/dashboard/user/payment/cancel`,
    });

    res.status(200).json({
      success: true,
      checkoutUrl: session.url,
      sessionId: session.id,
    });
  } catch (error) {
    console.error("Stripe checkout session error:", error);
    if (error?.type === "StripeAuthenticationError") {
      return res.status(502).json({
        success: false,
        message:
          "Stripe authentication failed. Check that STRIPE_SECRET_KEY in backend .env starts with sk_test_.",
      });
    }
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to create Stripe checkout session.",
    });
  }
}

router.post("/checkout", verifyToken, verifyCustomer, createCheckoutSession);

// ============================================================================
// 2. POST /api/payments/verify-session — Server-side Stripe Session Verification
//    Called after Stripe redirects back with session_id.
//    NEVER trusts the frontend — fetches the real session directly from Stripe!
// ============================================================================
router.post(
  "/verify-session",
  verifyToken,
  verifyCustomer,
  async (req, res) => {
    try {
      const sessionId = req.body?.sessionId;
      if (typeof sessionId !== "string" || !sessionId.startsWith("cs_")) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid Stripe session ID." });
      }

      const stripe = getStripe();
      const session = await stripe.checkout.sessions.retrieve(sessionId);

      // Verify ownership from Stripe's own metadata
      if (session.metadata?.customerId !== req.user.id) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to verify this payment session.",
        });
      }

      if (session.payment_status !== "paid") {
        return res.status(400).json({
          success: false,
          message: "Payment has not been completed yet.",
        });
      }

      const outcome = await recordVerifiedPayment(session);

      return res.status(200).json({
        success: true,
        paid: true,
        status: outcome.status,
        data: {
          appointmentId: session.metadata?.appointmentId || "",
          stripeSessionId: session.id,
          amount:
            typeof session.amount_total === "number"
              ? Math.round(session.amount_total) / 100
              : 0,
          currency: (session.currency || "usd").toLowerCase(),
        },
      });
    } catch (error) {
      console.error("POST /api/payments/verify-session error:", error);
      if (error?.type === "StripeAuthenticationError") {
        return res.status(502).json({
          success: false,
          message:
            "Stripe authentication failed. Check that STRIPE_SECRET_KEY in backend .env starts with sk_test_.",
        });
      }
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Failed to verify Stripe payment session.",
      });
    }
  }
);

// ============================================================================
// 3. POST /api/payments/webhook — Verified Stripe Webhook Handler
//    IMPORTANT: Mounted in index.js with express.raw() BEFORE express.json()
// ============================================================================
export async function handleStripeWebhook(req, res) {
  const signature = req.headers["stripe-signature"];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!webhookSecret) {
    console.error("STRIPE_WEBHOOK_SECRET is not configured.");
    return res
      .status(500)
      .json({ success: false, message: "Webhook secret is not configured." });
  }

  if (!signature) {
    return res
      .status(400)
      .json({ success: false, message: "Missing Stripe signature header." });
  }

  let event;
  try {
    const stripe = getStripe();
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    console.error("Stripe webhook signature verification failed:", err.message);
    return res
      .status(400)
      .json({ success: false, message: "Invalid webhook signature." });
  }

  try {
    if (event.type === "checkout.session.completed") {
      const outcome = await recordVerifiedPayment(event.data.object);
      if (outcome.status === "duplicate") {
        return res.status(200).json({ received: true, duplicate: true });
      }
      if (outcome.status === "processed") {
        return res.status(200).json({ received: true, processed: true });
      }
      return res.status(200).json({ received: true, ignored: outcome.status });
    }

    if (
      event.type === "checkout.session.expired" ||
      event.type === "payment_intent.payment_failed"
    ) {
      console.log(
        `Stripe event received (${event.type}) — appointment stays unpaid.`
      );
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Stripe webhook processing error:", error);
    return res
      .status(500)
      .json({ success: false, message: "Webhook handler error." });
  }
}

export default router;
