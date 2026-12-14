import { MongoClient } from "mongodb";

// We keep ONE shared MongoDB client and database reference for the whole server.
let client;
let db;

export async function connectDB() {
  if (db) {
    return db;
  }

  const dbUri = process.env.DB_URI;
  const dbName = process.env.DB_NAME || "salon-book";

  if (!dbUri) {
    throw new Error("DB_URI is missing in your .env file.");
  }

  client = new MongoClient(dbUri, { maxPoolSize: 10 });
  await client.connect();

  db = client.db(dbName);
  await db.command({ ping: 1 });
  console.log(`Connected to MongoDB database: "${dbName}"`);

  // Create important database indexes once when the server starts.
  await createIndexes(db);

  return db;
}

async function createIndexes(database) {
  const servicesCollection = database.collection("services");
  const appointmentsCollection = database.collection("appointments");
  const transactionsCollection = database.collection("transactions");

  // Speeds up filtering active services by category
  await servicesCollection.createIndex({ status: 1, category: 1 });

  // Speeds up loading a customer's appointment history
  await appointmentsCollection.createIndex({ customerId: 1, createdAt: -1 });

  // Prevents two active (pending or confirmed) bookings for the exact same
  // service, date, and time slot at the database level.
  // Cancelled appointments are ignored so cancelled slots can be booked again.
  await appointmentsCollection.createIndex(
    { serviceId: 1, appointmentDate: 1, timeSlot: 1 },
    {
      unique: true,
      partialFilterExpression: {
        status: { $in: ["pending", "confirmed"] },
      },
      name: "unique_active_appointment_slot",
    }
  );

  // Prevents duplicate Stripe transaction records in the future payments phase
  await transactionsCollection.createIndex(
    { stripeSessionId: 1 },
    {
      unique: true,
      partialFilterExpression: {
        stripeSessionId: { $type: "string" },
      },
      name: "unique_stripe_session_id",
    }
  );
}

// Helper to access our 4 MongoDB collections from any route file.
export function getCollections() {
  if (!db) {
    throw new Error("Database not connected yet. Call connectDB() first.");
  }

  return {
    // Better Auth stores user accounts in the singular "user" collection.
    usersCollection: db.collection("user"),
    servicesCollection: db.collection("services"),
    appointmentsCollection: db.collection("appointments"),
    transactionsCollection: db.collection("transactions"),
  };
}

// Used by the /health endpoint to verify MongoDB is still reachable.
export async function pingDB() {
  if (!db) {
    throw new Error("Database not connected.");
  }
  await db.command({ ping: 1 });
}

// Cleanly closes the MongoDB connection when the server shuts down.
export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
