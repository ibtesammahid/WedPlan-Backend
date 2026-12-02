import { vendorSummary } from "./users.js";

/** Convert a Mongoose document into a clean JSON object for the client. */
export function serializeService(service, vendorUser = null) {
  if (!service) return null;
  const data = service.toObject ? service.toObject() : service;

  return {
    id: String(data._id ?? data.id),
    vendorId: String(data.vendorId),
    serviceName: data.serviceName,
    category: data.category,
    description: data.description,
    price: data.price,
    location: data.location,
    images: data.images ?? [],
    status: data.status,
    rejectionReason: data.rejectionReason ?? "",
    isActive: data.isActive,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    vendor: vendorSummary(vendorUser),
  };
}

export function serializeBooking(booking, { service = null, customer = null, vendor = null } = {}) {
  if (!booking) return null;
  const data = booking.toObject ? booking.toObject() : booking;

  return {
    id: String(data._id ?? data.id),
    serviceId: String(data.serviceId?._id ?? data.serviceId),
    vendorId: String(data.vendorId),
    customerId: String(data.customerId),
    eventDate: data.eventDate,
    eventLocation: data.eventLocation,
    message: data.message ?? "",
    status: data.status,
    createdAt: data.createdAt,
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

export function serializeTransaction(transaction, vendorUser = null) {
  if (!transaction) return null;
  const data = transaction.toObject ? transaction.toObject() : transaction;

  return {
    id: String(data._id ?? data.id),
    vendorId: String(data.vendorId),
    plan: data.plan,
    amount: data.amount,
    currency: data.currency,
    stripeSessionId: data.stripeSessionId,
    stripeSubscriptionId: data.stripeSubscriptionId,
    status: data.status,
    createdAt: data.createdAt,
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
