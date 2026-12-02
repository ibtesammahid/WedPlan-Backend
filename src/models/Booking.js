import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema(
  {
    serviceId: { type: mongoose.Schema.Types.ObjectId, ref: "Service", required: true, index: true },
    vendorId: { type: String, required: true, index: true },
    customerId: { type: String, required: true, index: true },
    eventDate: { type: Date, required: [true, "Event date is required"] },
    eventLocation: { type: String, required: [true, "Event location is required"], trim: true },
    message: { type: String, default: "", trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: ["pending", "accepted", "rejected", "cancelled"],
      default: "pending",
      index: true,
    },
  },
  { timestamps: true },
);

// Helps prevent duplicate active requests for the same service and date.
bookingSchema.index({ customerId: 1, serviceId: 1, eventDate: 1, status: 1 });

export const Booking = mongoose.model("Booking", bookingSchema);
