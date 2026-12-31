const { Pool, types } = require('pg');

// Return DATE columns (OID 1082) as plain YYYY-MM-DD strings
types.setTypeParser(1082, (val) => val);

const connectionString = process.env.DATABASE_URL;

const pool = new Pool(
  connectionString
    ? {
        connectionString,
        ssl: { rejectUnauthorized: false },
      }
    : {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'paintopia',
      }
);

module.exports = { pool };
