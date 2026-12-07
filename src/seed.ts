import "dotenv/config";
import { pathToFileURL } from "node:url";
import { connectDB, disconnectDB, getDb } from "./config/db.js";
import { Service } from "./models/Service.js";
import { Booking } from "./models/Booking.js";
import { Transaction } from "./models/Transaction.js";
import { userIdFilter } from "./utils/users.js";

/**
 * Seed data for development and for the deployed demo.
 *
 * Run with: npm run seed
 * The admin account is created here (never through public registration).
 */

type AuthInstance = (typeof import("./auth.js"))["auth"];

interface SeedUserInput {
  name: string;
  email: string;
  password: string;
  role: "vendor" | "customer";
  businessName?: string;
}

const DAY: number = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY);

const photo = (id: string): string =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1400&q=80`;

async function createUser(auth: AuthInstance, data: SeedUserInput): Promise<{ id: string }> {
  const result = await auth.api.signUpEmail({ body: data });
  if (!result?.user) throw new Error(`Could not create seed user ${data.email}`);
  return result.user;
}

export async function seedDatabase({ force = false }: { force?: boolean } = {}): Promise<boolean> {
  const db = getDb();
  const existingUsers = await db.collection("user").countDocuments();

  if (existingUsers > 0 && !force) {
    console.log("Seed skipped: the database already contains users.");
    return false;
  }

  if (force && existingUsers > 0) {
    await Promise.all([
      db.collection("user").deleteMany({}),
      db.collection("session").deleteMany({}),
      db.collection("account").deleteMany({}),
      db.collection("verification").deleteMany({}),
      db.collection("jwks").deleteMany({}),
      Service.deleteMany({}),
      Booking.deleteMany({}),
      Transaction.deleteMany({}),
    ]);
  }

  const { auth } = await import("./auth.js");

  const admin = await createUser(auth, {
    name: "WedPlan Admin",
    email: "admin@wedplan.com",
    password: "Admin@123",
    role: "customer", // promoted below, never through the public API
  });

  const premiumVendor = await createUser(auth, {
    name: "Ayesha Rahman",
    email: "vendor@wedplan.com",
    password: "Vendor@123",
    role: "vendor",
    businessName: "Lumina Weddings",
  });

  const freeVendor = await createUser(auth, {
    name: "Daniel Cruz",
    email: "vendor2@wedplan.com",
    password: "Vendor@123",
    role: "vendor",
    businessName: "Everly Events",
  });

  const customer = await createUser(auth, {
    name: "Sofia Bennett",
    email: "customer@wedplan.com",
    password: "Customer@123",
    role: "customer",
  });

  await db.collection("user").updateOne(userIdFilter(admin.id), {
    $set: { role: "admin", updatedAt: new Date() },
  });

  await db.collection("user").updateOne(userIdFilter(premiumVendor.id), {
    $set: {
      subscriptionPlan: "premium",
      subscriptionExpiresAt: daysFromNow(30),
      updatedAt: new Date(),
    },
  });

  const premiumVendorId = premiumVendor.id;
  const freeVendorId = freeVendor.id;
  const customerId = customer.id;

  const services = await Service.create([
    {
      vendorId: premiumVendorId,
      serviceName: "Golden Hour Wedding Photography",
      category: "Photography & Videography",
      description:
        "A full-day photography experience with two photographers, a cinematic highlight film and 400+ edited images. We focus on candid moments, warm golden-hour portraits and the tiny details that tell your story.",
      price: 1800,
      location: "Dhaka",
      images: [
        photo("photo-1519741497674-611481863552"),
        photo("photo-1511285560929-80b456fea0bc"),
        photo("photo-1520854221256-17451cc331bf"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: premiumVendorId,
      serviceName: "Rosewood Garden Wedding Venue",
      category: "Wedding Venues",
      description:
        "An intimate garden venue for up to 180 guests, surrounded by rose arches and old trees. Includes ceremony seating, a covered reception area, bridal suite and on-site coordinator for the day.",
      price: 3200,
      location: "Gazipur",
      images: [
        photo("photo-1519225421980-715cb0215aed"),
        photo("photo-1465495976277-4387d4b0e4a9"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: premiumVendorId,
      serviceName: "Blush & Bloom Floral Decor",
      category: "Decoration & Florist",
      description:
        "Romantic floral styling for your ceremony and reception: arch installation, table centrepieces, aisle petals, bridal bouquet and buttonholes. Seasonal blooms in blush, ivory and sage.",
      price: 950,
      location: "Dhaka",
      images: [
        photo("photo-1523438885200-e635ba2c371e"),
        photo("photo-1546032996-6dfacbacbf3f"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: premiumVendorId,
      serviceName: "Lumina Bridal Glow Package",
      category: "Makeup & Styling",
      description:
        "Soft, long-wear bridal makeup with a trial session, lashes, touch-up kit and hairstyling for the ceremony. We use hypoallergenic products suited to humid weather.",
      price: 450,
      location: "Dhaka",
      images: [
        photo("photo-1487412947147-5cebf100ffc2"),
        photo("photo-1583939003579-730e3918a45a"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: premiumVendorId,
      serviceName: "Ivory Lace Bridal Couture",
      category: "Wedding Fashion",
      description:
        "Hand-finished bridal gowns with ivory lace, a fitted bodice and a soft A-line skirt. Includes two fitting sessions and alterations so the dress feels made for you.",
      price: 1200,
      location: "Dhaka",
      images: [
        photo("photo-1591604466107-ec97de577aff"),
        photo("photo-1594552072238-b8a33785b261"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: premiumVendorId,
      serviceName: "Pearl & Pine Welcome Dinner",
      category: "Catering Services",
      description:
        "A relaxed welcome dinner for out-of-town guests with a seasonal set menu, welcome drinks and a private dining room. Includes event staff, table styling and dietary-friendly options.",
      price: 1600,
      location: "Dhaka",
      images: [
        photo("photo-1517248135467-4c7edcad34c4"),
        photo("photo-1414235077428-338989a2e8c0"),
      ],
      status: "pending",
      isActive: true,
    },
    {
      vendorId: freeVendorId,
      serviceName: "Candid Wedding Film Story",
      category: "Photography & Videography",
      description:
        "A documentary-style wedding film with a same-week teaser reel. One cinematographer and one photographer capture the ceremony, portraits and dancing without staged poses.",
      price: 1400,
      location: "Chattogram",
      images: [
        photo("photo-1511285560929-80b456fea0bc"),
        photo("photo-1522673607200-164d1b6ce486"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: freeVendorId,
      serviceName: "The Grand Ballroom",
      category: "Wedding Venues",
      description:
        "A classic ballroom for 300 guests with crystal chandeliers, a dance floor and a private entrance. Package includes round tables, chairs, linens and parking for guests.",
      price: 2800,
      location: "Sylhet",
      images: [
        photo("photo-1532712938310-34cb3982ef74"),
        photo("photo-1507504031003-b417219a0fde"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: freeVendorId,
      serviceName: "Saffron Wedding Feast",
      category: "Catering Services",
      description:
        "A generous multi-course wedding menu with live stations, vegetarian options and dessert. Includes serving staff, tableware and a tasting session for the couple before the event.",
      price: 2400,
      location: "Dhaka",
      images: [
        photo("photo-1478146896981-b80fe463b330"),
        photo("photo-1550005809-91ad75fb315f"),
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorId: freeVendorId,
      serviceName: "Everly Vintage Car Rental",
      category: "Wedding Fashion",
      description:
        "A restored vintage car for the couple's arrival and photographs. Chauffeur, ribbon styling and a two-hour booking included. This listing is kept as an example of a rejected service.",
      price: 380,
      location: "Chattogram",
      images: [photo("photo-1529636798458-92182e662485")],
      status: "rejected",
      rejectionReason: "Please add clearer photos and a full price breakdown.",
      isActive: true,
    },
  ]);

  const [photography, venue, decor, catering] = services;

  await Booking.create([
    {
      serviceId: photography._id,
      vendorId: premiumVendorId,
      customerId,
      eventDate: daysFromNow(45),
      eventLocation: "Rosewood Estate, Gazipur",
      message: "We would love golden-hour portraits and a highlight film of the ceremony.",
      status: "pending",
    },
    {
      serviceId: decor._id,
      vendorId: premiumVendorId,
      customerId,
      eventDate: daysFromNow(45),
      eventLocation: "Rosewood Estate, Gazipur",
      message: "Blush and ivory flowers please, with lots of greenery.",
      status: "accepted",
    },
    {
      serviceId: venue._id,
      vendorId: premiumVendorId,
      customerId,
      eventDate: daysFromNow(90),
      eventLocation: "Gazipur",
      message: "Is the garden available for a Friday evening in spring?",
      status: "rejected",
    },
  ]);

  await Transaction.create({
    vendorId: premiumVendorId,
    plan: "premium",
    amount: 29,
    currency: "usd",
    stripeSessionId: "seed_checkout_session",
    stripeSubscriptionId: "seed_subscription",
    status: "success",
  });

  console.log("\nSeed complete. Demo accounts:");
  console.log("  Admin    admin@wedplan.com    / Admin@123");
  console.log("  Vendor   vendor@wedplan.com   / Vendor@123  (Premium)");
  console.log("  Vendor   vendor2@wedplan.com  / Vendor@123  (Free)");
  console.log("  Customer customer@wedplan.com / Customer@123");
  console.log(`  Services: ${services.length}, bookings: 3, transaction: 1`);

  return true;
}

// Allow: npm run seed
const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) {
  connectDB()
    .then(() => seedDatabase({ force: process.argv.includes("--force") }))
    .then(() => disconnectDB())
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      console.error("Seed failed:", error);
      process.exit(1);
    });
}
