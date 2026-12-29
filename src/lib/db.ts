import { neon } from "@neondatabase/serverless";

// HTTP driver: no connection pool to manage in serverless functions.
export const sql = neon(process.env.DATABASE_URL!);
