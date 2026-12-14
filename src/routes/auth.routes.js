import { Router } from "express";
import {
  requireAdmin,
  requireCustomer,
  verifyAuth,
} from "../middleware/auth.js";

const router = Router();

// Returns the live authenticated user resolved from Better Auth JWT + MongoDB
router.get("/me", verifyAuth, (req, res) => {
  res.status(200).json({
    success: true,
    user: req.user,
  });
});

// Role-protected verification endpoints
router.get("/customer-check", verifyAuth, requireCustomer, (req, res) => {
  res.status(200).json({
    success: true,
    role: req.user.role,
    userId: req.user.id,
  });
});

router.get("/admin-check", verifyAuth, requireAdmin, (req, res) => {
  res.status(200).json({
    success: true,
    role: req.user.role,
    userId: req.user.id,
  });
});

export default router;
