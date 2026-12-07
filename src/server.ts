import "dotenv/config";
import { connectDB, disconnectDB } from "./config/db.js";

const PORT: number = Number(process.env.PORT) || 5000;

function errorMessage(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

async function start(): Promise<void> {
  await connectDB();

  // Load the Express app only after the database is ready, because the
  // Better Auth instance needs an active MongoDB connection.
  const { default: app } = await import("./app.js");

  // In development, fill an empty database with demo data automatically.
  if (process.env.NODE_ENV !== "production" && process.env.AUTO_SEED !== "false") {
    const { seedDatabase } = await import("./seed.js");
    await seedDatabase().catch((error: unknown) =>
      console.error("Auto-seed failed:", errorMessage(error)),
    );
  }

  const server = app.listen(PORT, () => {
    console.log(`WedPlan API listening on http://localhost:${PORT}`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\n${signal} received, shutting down...`);
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((error: unknown) => {
  console.error("Failed to start WedPlan API:", error);
  process.exit(1);
});
