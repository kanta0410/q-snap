import { Pool } from 'pg';
import { postgresSsl } from '@/lib/pgSsl';

export const pool = new Pool({
    connectionString: process.env.POSTGRES_URL,
    ssl: postgresSsl(),
});
