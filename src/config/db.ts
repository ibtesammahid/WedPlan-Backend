import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import type { MongoMemoryServer } from "mongodb-memory-server";
import type { Database } from "../types.js";

/**
 * Database connection.
 *
 * We use two clients on purpose:
 * - MongoDB's official driver is required by Better Auth (it manages auth collections).
 * - Mongoose is used for the business collections: services, bookings, transactions.
 *
 * Both point at the same database.
 */

interface DatabaseConnection {
  client: MongoClient | null;
  db: Database;
  memoryServer: MongoMemoryServer | null;
}

let mongoClient: MongoClient | null = null;
let mongoDb: Database | null = null;
let memoryServer: MongoMemoryServer | null = null;

export async function connectDB(): Promise<DatabaseConnection> {
  if (mongoDb) {
    return { client: mongoClient, db: mongoDb, memoryServer };
  }

  let uri: string | undefined = process.env.MONGODB_URI?.trim();

  // In development we can run without installing MongoDB by using an
  // in-memory server. Data disappears when the server stops.
  if (!uri) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("MONGODB_URI is required in production");
    }

    // Use a variable specifier so bundlers do not try to package this
    // development-only dependency into the production serverless function.
    const memoryModule = "mongodb-memory-server";
    const { MongoMemoryServer } = (await import(
      memoryModule
    )) as typeof import("mongodb-memory-server");
    memoryServer = await MongoMemoryServer.create();
    uri = memoryServer.getUri("wedplan");
    console.log("Using in-memory MongoDB (development only — data resets on restart)");
  }

  const client = new MongoClient(uri);
  mongoClient = client;
  await client.connect();
  const db: Database = client.db();
  mongoDb = db;

  await mongoose.connect(uri);

  console.log(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
  return { client, db, memoryServer };
}

export function getDb(): Database {
  if (!mongoDb) {
    throw new Error("Database is not connected yet. Call connectDB() first.");
  }
  return mongoDb;
}

export function getMongoClient(): MongoClient | null {
  return mongoClient;
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
  if (mongoClient) await mongoClient.close();
  if (memoryServer) await memoryServer.stop();
  mongoDb = null;
  mongoClient = null;
  memoryServer = null;
}

export function hasMemoryServer(): boolean {
  return Boolean(memoryServer);
}
