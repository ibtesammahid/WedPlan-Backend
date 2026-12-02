import mongoose from "mongoose";

const transactionSchema = new mongoose.Schema(
  {
    vendorId: { type: String, required: true, index: true },
    plan: { type: String, default: "premium" },
    amount: { type: Number, required: true },
    currency: { type: String, default: "usd" },
    stripeSessionId: { type: String, default: null, index: true },
    stripeSubscriptionId: { type: String, default: null },
    status: {
      type: String,
      enum: ["pending", "success", "failed", "refunded"],
      default: "pending",
      index: true,
    },
  },
  { timestamps: true },
);

export const Transaction = mongoose.model("Transaction", transactionSchema);
