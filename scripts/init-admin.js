require('dotenv').config();
const bcrypt = require('bcrypt');
const { pool } = require('../config/db');

async function initAdmin() {
  const name = process.env.ADMIN_NAME || 'Paintopia Admin';
  const email = (process.env.ADMIN_EMAIL || 'admin@paintopia.art').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';

  if (!email || !password || password.length < 8) {
    console.error('ADMIN_EMAIL and ADMIN_PASSWORD (min 8 chars) must be set.');
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const { rows: existing } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);

  if (existing.length) {
    await pool.query(
      "UPDATE users SET name = $1, password_hash = $2, role = 'admin', is_verified = TRUE, is_active = TRUE WHERE id = $3",
      [name, passwordHash, existing[0].id]
    );
    console.log(`Updated existing admin user: ${email}`);
  } else {
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role, city, location, is_verified, is_active)
       VALUES ($1, $2, $3, 'admin', 'Global', 'Paintopia HQ', TRUE, TRUE)`,
      [name, email, passwordHash]
    );
    console.log(`Created admin user: ${email}`);
  }

  await pool.end();
}

initAdmin().catch((err) => {
  console.error('Failed to initialize admin:', err);
  process.exit(1);
});
