import type { IncomingMessage, ServerResponse } from "node:http";
import { connectDB } from "../src/config/db";

/**
 * Vercel serverless entry point.
 *
 * Locally the API runs as a long-lived Express server (`src/server.ts` calls
 * `app.listen`). Vercel does not keep a server running, so this file wraps the
 * same Express app as a single serverless function instead.
 *
 * A serverless instance may handle many requests. We connect to MongoDB once
 * per cold start and then reuse the app for every request on that instance.
 */

type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void;

let handlerPromise: Promise<NodeHandler> | null = null;

async function createHandler(): Promise<NodeHandler> {
  // `src/app.ts` imports the Better Auth instance, which reads the database at
  // module load. So the database must connect before we import the app.
  await connectDB();
  const { default: app } = await import("../src/app");
  return app as unknown as NodeHandler;
}

function getHandler(): Promise<NodeHandler> {
  if (!handlerPromise) {
    handlerPromise = createHandler().catch((error) => {
      // Allow the next request to retry after a failed cold start.
      handlerPromise = null;
      throw error;
    });
  }
  return handlerPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getHandler();
  app(req, res);
}
