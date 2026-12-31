const { pool } = require('../config/db');

function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }
  next();
}

function requireRole(...roles) {
  return async (req, res, next) => {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }
    try {
      const { rows } = await pool.query(
        'SELECT id, name, email, role, city, location, latitude, longitude, is_verified, is_active FROM users WHERE id = $1',
        [req.session.userId]
      );
      if (!rows.length) {
        req.session.destroy(() => {});
        return res.status(401).json({ error: 'Session invalid. Please log in again.' });
      }
      const user = rows[0];
      if (!user.is_active) {
        return res.status(403).json({ error: 'Your account has been suspended. Please contact support.' });
      }
      if (!roles.includes(user.role)) {
        return res.status(403).json({ error: 'You do not have permission to perform this action.' });
      }
      req.user = user;
      next();
    } catch (err) {
      console.error('Role verification error:', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  };
}

async function loadCurrentUser(req, res, next) {
  if (!req.session || !req.session.userId) {
    req.user = null;
    return next();
  }
  try {
    const { rows } = await pool.query(
      'SELECT id, name, email, role, city, location, latitude, longitude, is_verified, is_active FROM users WHERE id = $1',
      [req.session.userId]
    );
    req.user = rows.length && rows[0].is_active ? rows[0] : null;
  } catch (err) {
    console.error('loadCurrentUser error:', err);
    req.user = null;
  }
  next();
}

module.exports = {
  requireAuth,
  requireRole,
  loadCurrentUser,
};
