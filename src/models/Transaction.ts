import mongoose from "mongoose";

export type TransactionRecordStatus = "pending" | "success" | "failed" | "refunded";

export interface TransactionDocument extends mongoose.Document {
  vendorId: string;
  plan: string;
  amount: number;
  currency: string;
  stripeSessionId: string | null;
  stripeSubscriptionId: string | null;
  status: TransactionRecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

const transactionSchema = new mongoose.Schema<TransactionDocument>(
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

export const Transaction = mongoose.model<TransactionDocument>("Transaction", transactionSchema);
