import express from "express";
import multer from "multer";
import { ApiError } from "../utils/ApiError";
import { asyncHandler } from "../utils/asyncHandler";

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!file.mimetype.startsWith("image/")) {
      return callback(new ApiError(400, "Only image files are allowed."));
    }
    callback(null, true);
  },
});

/** Shape of the subset of the ImgBB response used by this route. */
interface ImgBbResponse {
  success?: boolean;
  data?: {
    display_url?: string;
    url?: string;
    delete_url?: string;
  };
  error?: {
    message?: string;
  };
}

/**
 * POST /api/uploads
 * Accepts an image file and uploads it to ImgBB, returning a hosted URL.
 * Public because the sign-up form needs it before the user has an account.
 */
router.post(
  "/",
  upload.single("image"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest("Choose an image file to upload.");

    const apiKey = process.env.IMGBB_API_KEY;
    if (!apiKey) {
      throw new ApiError(
        503,
        "Image uploads are not configured. Add IMGBB_API_KEY to the backend environment.",
      );
    }

    // TODO (Backend API): Add IMGBB_API_KEY to backend/.env, or replace this endpoint with your own image storage.
    const form = new FormData();
    form.append("image", req.file.buffer.toString("base64"));
    form.append("name", `wedplan-${Date.now()}`);

    let response: Response;
    try {
      response = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
        method: "POST",
        body: form,
      });
    } catch {
      throw new ApiError(502, "Could not reach the image host. Please try again.");
    }

    const result = (await response.json().catch(() => null)) as ImgBbResponse | null;
    if (!response.ok || !result?.success) {
      throw new ApiError(502, result?.error?.message || "Image upload failed. Please try again.");
    }

    res.status(201).json({
      success: true,
      data: {
        url: result.data?.display_url || result.data?.url,
        deleteUrl: result.data?.delete_url,
      },
    });
  }),
);

export default router;
