import type { AuthUser } from "../types.js";
import { vendorSummary, type VendorSummary } from "./users.js";

type PlainData = Record<string, unknown>;

interface MaybeDocument {
  toObject?: () => PlainData;
}

/** Convert a Mongoose document (or plain object) into a plain record. */
function toPlain(value: object): PlainData {
  const candidate = value as MaybeDocument;
  return typeof candidate.toObject === "function" ? candidate.toObject() : (value as PlainData);
}

export interface SerializedService {
  id: string;
  vendorId: string;
  serviceName: string;
  category: string;
  description: string;
  price: number;
  location: string;
  images: string[];
  status: string;
  rejectionReason: string;
  isActive: boolean;
  createdAt: Date | string | undefined;
  updatedAt: Date | string | undefined;
  vendor: VendorSummary;
}

/** Convert a Mongoose service document into a clean JSON object for the client. */
export function serializeService(
  service: PlainData | object | null | undefined,
  vendorUser: AuthUser | null = null,
): SerializedService | null {
  if (!service) return null;
  const data = toPlain(service);

  return {
    id: String(data._id ?? data.id),
    vendorId: String(data.vendorId),
    serviceName: data.serviceName as string,
    category: data.category as string,
    description: data.description as string,
    price: data.price as number,
    location: data.location as string,
    images: (data.images as string[] | undefined) ?? [],
    status: data.status as string,
    rejectionReason: (data.rejectionReason as string | undefined) ?? "",
    isActive: data.isActive as boolean,
    createdAt: data.createdAt as Date | string | undefined,
    updatedAt: data.updatedAt as Date | string | undefined,
    vendor: vendorSummary(vendorUser),
  };
}

export interface SerializedBooking {
  id: string;
  serviceId: string;
  vendorId: string;
  customerId: string;
  eventDate: Date | string | undefined;
  eventLocation: string;
  message: string;
  status: string;
  createdAt: Date | string | undefined;
  service: SerializedService | null;
  customer: {
    id: string;
    name: string;
    email: string;
    image: string;
  } | null;
}

export interface SerializeBookingOptions {
  service?: PlainData | object | null;
  customer?: AuthUser | null;
  vendor?: AuthUser | null;
}

export function serializeBooking(
  booking: PlainData | object | null | undefined,
  { service = null, customer = null, vendor = null }: SerializeBookingOptions = {},
): SerializedBooking | null {
  if (!booking) return null;
  const data = toPlain(booking);
  const rawServiceId = data.serviceId as { _id?: unknown } | undefined;
  const serviceId = rawServiceId?._id ?? rawServiceId;

  return {
    id: String(data._id ?? data.id),
    serviceId: String(serviceId),
    vendorId: String(data.vendorId),
    customerId: String(data.customerId),
    eventDate: data.eventDate as Date | string | undefined,
    eventLocation: data.eventLocation as string,
    message: (data.message as string | undefined) ?? "",
    status: data.status as string,
    createdAt: data.createdAt as Date | string | undefined,
    service: service ? serializeService(service, vendor) : null,
    customer: customer
      ? {
          id: customer.id,
          name: customer.name,
          email: customer.email,
          image: customer.image,
        }
      : null,
  };
}

export interface SerializedTransaction {
  id: string;
  vendorId: string;
  plan: string;
  amount: number;
  currency: string;
  stripeSessionId: string | null;
  stripeSubscriptionId: string | null;
  status: string;
  createdAt: Date | string | undefined;
  vendor: {
    id: string;
    name: string;
    email: string;
    businessName: string;
    image: string;
  } | null;
}

export function serializeTransaction(
  transaction: PlainData | object | null | undefined,
  vendorUser: AuthUser | null = null,
): SerializedTransaction | null {
  if (!transaction) return null;
  const data = toPlain(transaction);

  return {
    id: String(data._id ?? data.id),
    vendorId: String(data.vendorId),
    plan: data.plan as string,
    amount: data.amount as number,
    currency: data.currency as string,
    stripeSessionId: data.stripeSessionId as string | null,
    stripeSubscriptionId: data.stripeSubscriptionId as string | null,
    status: data.status as string,
    createdAt: data.createdAt as Date | string | undefined,
    vendor: vendorUser
      ? {
          id: vendorUser.id,
          name: vendorUser.name,
          email: vendorUser.email,
          businessName: vendorUser.businessName,
          image: vendorUser.image,
        }
      : null,
  };
}
