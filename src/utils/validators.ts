import { z } from "zod";
import { SERVICE_CATEGORIES } from "../models/Service.js";

export const serviceBodySchema = z.object({
  serviceName: z.string().trim().min(3, "Service name must be at least 3 characters").max(120),
  category: z.enum(SERVICE_CATEGORIES, { message: "Choose a valid category" }),
  description: z.string().trim().min(20, "Description must be at least 20 characters").max(3000),
  price: z.coerce.number().min(0, "Price cannot be negative").max(10000000),
  location: z.string().trim().min(2, "Location is required").max(160),
  images: z
    .array(z.string().url("Each image must be a valid URL"))
    .min(1, "Add at least one service image")
    .max(6, "You can add up to 6 images"),
});

export const serviceUpdateSchema = serviceBodySchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const bookingBodySchema = z.object({
  serviceId: z.string().min(1, "Service is required"),
  eventDate: z.coerce.date({ message: "Choose a valid event date" }),
  eventLocation: z.string().trim().min(2, "Event location is required").max(200),
  message: z.string().trim().max(1000, "Message is too long").optional().default(""),
});

export const bookingStatusSchema = z.object({
  status: z.enum(["accepted", "rejected"], { message: "Status must be accepted or rejected" }),
});

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80).optional(),
  image: z.union([z.string().url("Enter a valid image URL"), z.literal("")]).optional(),
  businessName: z.string().trim().max(120).optional(),
});

export const serviceStatusSchema = z.object({
  status: z.enum(["pending", "approved", "rejected"], { message: "Invalid service status" }),
  rejectionReason: z.string().trim().max(500).optional().default(""),
});
