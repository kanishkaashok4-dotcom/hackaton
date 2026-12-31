require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const multer = require('multer');
const { pool } = require('./config/db');

const authRoutes = require('./routes/auth');
const artistRoutes = require('./routes/artists');
const artworkRoutes = require('./routes/artworks');
const exhibitionRoutes = require('./routes/exhibitions');
const applicationRoutes = require('./routes/applications');
const adminRoutes = require('./routes/admin');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Session store backed by Neon PostgreSQL
const sessionStore = new PgSession({
  pool,
  tableName: 'session',
  createTableIfMissing: true,
});

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.use(
  session({
    key: 'paintopia.sid',
    secret: process.env.SESSION_SECRET || 'paintopia-dev-secret-change-in-prod',
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/artists', artistRoutes);
app.use('/api/artworks', artworkRoutes);
app.use('/api/exhibitions', exhibitionRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/admin', adminRoutes);

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, database: 'connected (Neon PostgreSQL)' });
  } catch (err) {
    res.status(500).json({ ok: false, database: 'disconnected', error: err.message });
  }
});

// Serve static frontend files
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

app.get('/', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Multer & global error handler
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `File upload error: ${err.message}` });
  }
  if (err) {
    console.error('Unhandled error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Internal server error.' });
  }
  next();
});

app.listen(PORT, () => {
  console.log(`Paintopia server running at http://localhost:${PORT}`);
});
