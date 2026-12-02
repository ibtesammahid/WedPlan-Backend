import mongoose from "mongoose";
import { MongoClient } from "mongodb";

/**
 * Database connection.
 *
 * We use two clients on purpose:
 * - MongoDB's official driver is required by Better Auth (it manages auth collections).
 * - Mongoose is used for the business collections: services, bookings, transactions.
 *
 * Both point at the same database.
 */

let mongoClient = null;
let mongoDb = null;
let memoryServer = null;

export async function connectDB() {
  if (mongoDb) {
    return { client: mongoClient, db: mongoDb, memoryServer };
  }

  let uri = process.env.MONGODB_URI?.trim();

  // In development we can run without installing MongoDB by using an
  // in-memory server. Data disappears when the server stops.
  if (!uri) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("MONGODB_URI is required in production");
    }

    const { MongoMemoryServer } = await import("mongodb-memory-server");
    memoryServer = await MongoMemoryServer.create();
    uri = memoryServer.getUri("wedplan");
    console.log("Using in-memory MongoDB (development only — data resets on restart)");
  }

  mongoClient = new MongoClient(uri);
  await mongoClient.connect();
  mongoDb = mongoClient.db();

  await mongoose.connect(uri);

  console.log(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
  return { client: mongoClient, db: mongoDb, memoryServer };
}

export function getDb() {
  if (!mongoDb) {
    throw new Error("Database is not connected yet. Call connectDB() first.");
  }
  return mongoDb;
}

export function getMongoClient() {
  return mongoClient;
}

export async function disconnectDB() {
  await mongoose.disconnect();
  if (mongoClient) await mongoClient.close();
  if (memoryServer) await memoryServer.stop();
  mongoDb = null;
  mongoClient = null;
  memoryServer = null;
}

export function hasMemoryServer() {
  return Boolean(memoryServer);
}
