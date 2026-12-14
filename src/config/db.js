import { MongoClient } from "mongodb";
import { env } from "./env.js";

let client = null;
let db = null;

export async function connectToMongoDB() {
  if (db && client) {
    return { client, db };
  }

  client = new MongoClient(env.dbUri, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 10000,
  });

  await client.connect();
  db = client.db(env.dbName);

  await db.command({ ping: 1 });
  console.log(`Connected to MongoDB database "${env.dbName}"`);

  await ensureIndexes(db);

  return { client, db };
}

async function ensureIndexes(database) {
  const services = database.collection("services");
  const appointments = database.collection("appointments");
  const transactions = database.collection("transactions");

  await Promise.all([
    services.createIndex({ status: 1, category: 1 }),
    appointments.createIndex({ customerId: 1, createdAt: -1 }),
    appointments.createIndex(
      { serviceId: 1, appointmentDate: 1, timeSlot: 1 },
      {
        unique: true,
        partialFilterExpression: {
          status: { $in: ["pending", "confirmed"] },
        },
        name: "unique_active_appointment_slot",
      }
    ),
    transactions.createIndex(
      { stripeSessionId: 1 },
      {
        unique: true,
        partialFilterExpression: {
          stripeSessionId: { $type: "string" },
        },
        name: "unique_stripe_session_id",
      }
    ),
  ]);
}

export function getDb() {
  if (!db) {
    throw new Error(
      "MongoDB is not initialized. Call connectToMongoDB() first."
    );
  }
  return db;
}

export function getCollections() {
  const database = getDb();
  return {
    // Better Auth stores accounts in the singular "user" collection.
    users: database.collection("user"),
    services: database.collection("services"),
    appointments: database.collection("appointments"),
    transactions: database.collection("transactions"),
  };
}

export async function pingDatabase() {
  const database = getDb();
  await database.command({ ping: 1 });
  return true;
}

export async function closeDatabase() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
