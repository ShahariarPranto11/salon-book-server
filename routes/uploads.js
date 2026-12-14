import express from "express";
import multer from "multer";
import { ObjectId } from "mongodb";
import { getCollections } from "../db.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";

const router = express.Router();

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];

// Keep uploaded file in memory (no temporary files written to disk)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
});

// Checks the actual file bytes (magic numbers) so renamed non-image files are rejected
function hasValidImageSignature(buffer) {
  if (!buffer || buffer.length < 12) return false;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return true;
  }
  // GIF: "GIF8"
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return true;
  }
  // WebP: "RIFF" at 0..3 and "WEBP" at 8..11
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return true;
  }

  return false;
}

// Wraps multer so file-size / multipart errors return clean 400 JSON responses
function handleSingleImage(req, res, next) {
  upload.single("image")(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        message: "Image file is too large. Maximum allowed size is 5 MB.",
      });
    }

    return res.status(400).json({
      success: false,
      message: err.message || "Invalid file upload.",
    });
  });
}

// Uploads a validated image buffer to ImgBB and returns the HTTPS URL
async function uploadBufferToImgBB(fileBuffer) {
  const apiKey = process.env.IMGBB_API_KEY;
  if (!apiKey) {
    const err = new Error(
      "IMGBB_API_KEY is not configured on the backend server."
    );
    err.statusCode = 500;
    throw err;
  }

  const uploadEndpoint =
    process.env.IMGBB_UPLOAD_URL || "https://api.imgbb.com/1/upload";

  const formData = new FormData();
  formData.append("key", apiKey);
  formData.append("image", fileBuffer.toString("base64"));

  const response = await fetch(uploadEndpoint, {
    method: "POST",
    body: formData,
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok || !payload?.success || !payload?.data?.url) {
    const err = new Error(
      payload?.error?.message || "Failed to upload image to ImgBB."
    );
    err.statusCode = 502;
    throw err;
  }

  return {
    url: payload.data.url,
    displayUrl: payload.data.display_url || payload.data.url,
    deleteUrl: payload.data.delete_url || null,
  };
}

// ============================================================================
// 1. POST /api/uploads/service-image — Admin uploads a service image to ImgBB
// ============================================================================
router.post(
  "/service-image",
  verifyToken,
  verifyAdmin,
  handleSingleImage,
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "Please select an image file to upload (field name: image).",
        });
      }

      if (
        !ALLOWED_MIME_TYPES.includes(req.file.mimetype) ||
        !hasValidImageSignature(req.file.buffer)
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid image file. Only JPEG, PNG, WebP, and GIF images are allowed.",
        });
      }

      const uploaded = await uploadBufferToImgBB(req.file.buffer);

      res.status(200).json({
        success: true,
        message: "Service image uploaded successfully.",
        data: uploaded,
      });
    } catch (error) {
      console.error("POST /api/uploads/service-image error:", error);
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Failed to upload service image.",
      });
    }
  }
);

// ============================================================================
// 2. POST /api/uploads/profile-image — Logged-in user uploads & saves avatar
// ============================================================================
router.post(
  "/profile-image",
  verifyToken,
  handleSingleImage,
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "Please select an image file to upload (field name: image).",
        });
      }

      if (
        !ALLOWED_MIME_TYPES.includes(req.file.mimetype) ||
        !hasValidImageSignature(req.file.buffer)
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid image file. Only JPEG, PNG, WebP, and GIF images are allowed.",
        });
      }

      const uploaded = await uploadBufferToImgBB(req.file.buffer);

      // Save the new HTTPS image URL to the logged-in user's MongoDB record
      const { usersCollection } = getCollections();
      const id = req.user.id;
      const query = ObjectId.isValid(id)
        ? { $or: [{ _id: new ObjectId(id) }, { _id: id }, { id }] }
        : { $or: [{ _id: id }, { id }] };

      await usersCollection.updateOne(query, {
        $set: { image: uploaded.url, updatedAt: new Date() },
      });

      res.status(200).json({
        success: true,
        message: "Profile image uploaded successfully.",
        data: { url: uploaded.url },
      });
    } catch (error) {
      console.error("POST /api/uploads/profile-image error:", error);
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Failed to upload profile image.",
      });
    }
  }
);

export default router;
