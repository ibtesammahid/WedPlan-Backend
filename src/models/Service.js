import mongoose from "mongoose";

export const SERVICE_CATEGORIES = [
  "Photography & Videography",
  "Wedding Venues",
  "Decoration & Florist",
  "Catering Services",
  "Makeup & Styling",
  "Wedding Fashion",
];

const serviceSchema = new mongoose.Schema(
  {
    vendorId: { type: String, required: true, index: true },
    serviceName: { type: String, required: [true, "Service name is required"], trim: true },
    category: {
      type: String,
      required: [true, "Category is required"],
      enum: { values: SERVICE_CATEGORIES, message: "Invalid service category" },
    },
    description: { type: String, required: [true, "Description is required"], trim: true },
    price: {
      type: Number,
      required: [true, "Price is required"],
      min: [0, "Price cannot be negative"],
    },
    location: { type: String, required: [true, "Location is required"], trim: true },
    images: {
      type: [String],
      validate: {
        validator: (images) => Array.isArray(images) && images.length > 0,
        message: "At least one service image is required",
      },
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    rejectionReason: { type: String, default: "" },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

serviceSchema.index({ status: 1, isActive: 1, createdAt: -1 });

export const Service = mongoose.model("Service", serviceSchema);
