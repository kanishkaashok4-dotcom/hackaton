require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');

async function initDb() {
  const schemaPath = path.join(__dirname, '..', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  console.log('Applying schema.sql to Neon PostgreSQL...');
  await pool.query(sql);
  console.log('Database tables initialized successfully!');
  await pool.end();
}

initDb().catch((err) => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
