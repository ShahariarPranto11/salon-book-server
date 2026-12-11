import 'dotenv/config'
import express from "express";
import cors from "cors";
import { MongoClient } from 'mongodb';


const app = express();

app.use(cors());
app.use(express.json());

const client = new MongoClient(process.env.DB_URI );
export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectedClient = await connectToMongoDB();
const db = connectedClient.db("salon-book");
const usersCollection = db.collection("users");
const appointmentsCollection = db.collection("appointments");
const servicesCollection = db.collection("services");


// services API
app.get("/services", async (req, res) => {
  try {
    const services = await servicesCollection.find({}).toArray();
    res.json(services);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

app.listen(process.env.PORT || 5000, () => {
  console.log(`Server is running on port ${process.env.PORT || 5000}`);
});