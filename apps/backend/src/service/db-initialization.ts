import { MongoClient, Db } from "mongodb";

/**
 * Establishes connection to MongoDB database.
 *
 * @param dbConnStr - MongoDB connection string
 * @param dbName - Database name
 * @returns Promise resolving to Db instance
 */
export async function connectToDatabase(
    dbConnStr: string,
    dbName: string,
): Promise<Db> {
    const client = new MongoClient(dbConnStr);
    await client.connect();
    const db = client.db(dbName);
    console.debug(`Connected to ${dbConnStr} with ${dbName}`);
    return db;
}
