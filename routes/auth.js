const express = require('express');
const bcrypt = require('bcrypt');
const { pool } = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      role = 'artist',
      city,
      location,
      latitude,
      longitude,
      organisation_name,
      art_style,
      experience,
      biography,
    } = req.body;

    if (!name || !email || !password || !city || !location) {
      return res.status(400).json({
        error: 'Name, email, password, city, and location are required.',
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const allowedRole = role === 'organiser' ? 'organiser' : 'artist';

    const { rows: existing } = await pool.query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    if (existing.length) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const isVerified = allowedRole === 'artist';

    const latVal = latitude !== undefined && latitude !== '' && !Number.isNaN(Number(latitude)) ? Number(latitude) : null;
    const lngVal = longitude !== undefined && longitude !== '' && !Number.isNaN(Number(longitude)) ? Number(longitude) : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: inserted } = await client.query(
        `INSERT INTO users (name, email, password_hash, role, city, location, latitude, longitude, is_verified, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)
         RETURNING id`,
        [
          String(name).trim(),
          cleanEmail,
          passwordHash,
          allowedRole,
          String(city).trim(),
          String(location).trim(),
          latVal,
          lngVal,
          isVerified,
        ]
      );

      const userId = inserted[0].id;

      if (allowedRole === 'artist') {
        await client.query(
          `INSERT INTO artist_profiles (user_id, biography, art_style, experience)
           VALUES ($1, $2, $3, $4)`,
          [
            userId,
            biography ? String(biography).trim() : null,
            art_style ? String(art_style).trim() : null,
            experience ? String(experience).trim() : null,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO organiser_profiles (user_id, organisation_name, bio, verification_status)
           VALUES ($1, $2, $3, 'pending')`,
          [
            userId,
            organisation_name ? String(organisation_name).trim() : String(name).trim(),
            biography ? String(biography).trim() : null,
          ]
        );
      }

      await client.query('COMMIT');

      req.session.userId = userId;
      req.session.role = allowedRole;

      res.status(201).json({
        message: 'Registration successful.',
        user: {
          id: userId,
          name: String(name).trim(),
          email: cleanEmail,
          role: allowedRole,
          city: String(city).trim(),
          location: String(location).trim(),
          latitude: latVal,
          longitude: lngVal,
          is_verified: Boolean(isVerified),
        },
      });
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Unable to complete registration. Please try again.' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const { rows } = await pool.query(
      'SELECT id, name, email, password_hash, role, city, location, latitude, longitude, is_verified, is_active FROM users WHERE email = $1',
      [cleanEmail]
    );

    if (!rows.length) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = rows[0];
    if (!user.is_active) {
      return res.status(403).json({ error: 'This account has been deactivated by an administrator.' });
    }

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    req.session.userId = user.id;
    req.session.role = user.role;

    res.json({
      message: 'Login successful.',
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        city: user.city,
        location: user.location,
        latitude: user.latitude,
        longitude: user.longitude,
        is_verified: Boolean(user.is_verified),
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Unable to log in right now.' });
  }
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  if (!req.session) {
    return res.json({ message: 'Logged out.' });
  }
  req.session.destroy((err) => {
    if (err) {
      console.error('Logout error:', err);
      return res.status(500).json({ error: 'Failed to log out.' });
    }
    res.clearCookie('paintopia.sid');
    res.json({ message: 'Logged out successfully.' });
  });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows: users } = await pool.query(
      'SELECT id, name, email, role, city, location, latitude, longitude, is_verified, is_active, created_at FROM users WHERE id = $1',
      [req.session.userId]
    );
    if (!users.length) {
      return res.status(401).json({ error: 'User not found.' });
    }

    const user = users[0];
    let profile = null;

    if (user.role === 'artist') {
      const { rows: profiles } = await pool.query(
        'SELECT profile_picture_url, biography, art_style, experience, is_featured, is_artist_of_month FROM artist_profiles WHERE user_id = $1',
        [user.id]
      );
      profile = profiles[0] || null;
    } else if (user.role === 'organiser') {
      const { rows: profiles } = await pool.query(
        'SELECT organisation_name, bio, website, verification_status, verified_at FROM organiser_profiles WHERE user_id = $1',
        [user.id]
      );
      profile = profiles[0] || null;
    }

    const { rows: notifRows } = await pool.query(
      'SELECT COUNT(*)::int AS unread_count FROM notifications WHERE user_id = $1 AND is_read = FALSE',
      [user.id]
    );

    res.json({
      user: {
        ...user,
        is_verified: Boolean(user.is_verified),
        profile,
        unread_notifications: notifRows[0]?.unread_count || 0,
      },
    });
  } catch (err) {
    console.error('Get me error:', err);
    res.status(500).json({ error: 'Failed to fetch user session.' });
  }
});

module.exports = router;
