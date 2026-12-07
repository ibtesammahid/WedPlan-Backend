import mongoose from "mongoose";
import type { ServiceStatus } from "../types.js";

export const SERVICE_CATEGORIES = [
  "Photography & Videography",
  "Wedding Venues",
  "Decoration & Florist",
  "Catering Services",
  "Makeup & Styling",
  "Wedding Fashion",
] as const;

export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

export interface ServiceDocument extends mongoose.Document {
  vendorId: string;
  serviceName: string;
  category: ServiceCategory;
  description: string;
  price: number;
  location: string;
  images: string[];
  status: ServiceStatus;
  rejectionReason: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const serviceSchema = new mongoose.Schema<ServiceDocument>(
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
        validator: (images: unknown) => Array.isArray(images) && images.length > 0,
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

export const Service = mongoose.model<ServiceDocument>("Service", serviceSchema);
