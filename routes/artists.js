const express = require('express');
const { pool } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');

const router = express.Router();

// GET /api/artists/featured - Artist of the Month + Featured Emerging Artists
router.get('/featured', async (req, res) => {
  try {
    const { rows: artists } = await pool.query(
      `SELECT u.id, u.name, u.city, u.location, u.created_at,
              ap.profile_picture_url, ap.biography, ap.art_style, ap.experience,
              ap.is_featured, ap.is_artist_of_month,
              (SELECT COUNT(*)::int FROM artworks a WHERE a.artist_id = u.id AND a.approval_status = 'approved') AS approved_artwork_count
       FROM users u
       JOIN artist_profiles ap ON ap.user_id = u.id
       WHERE u.role = 'artist' AND u.is_active = TRUE
       ORDER BY ap.is_artist_of_month DESC, ap.is_featured DESC, approved_artwork_count DESC, u.created_at DESC
       LIMIT 8`
    );

    if (!artists.length) {
      return res.json({ artistOfTheMonth: null, featuredArtists: [] });
    }

    const artistIds = artists.map((a) => a.id);
    const { rows: artworks } = await pool.query(
      `SELECT a.id, a.artist_id, a.title, a.category, a.creation_date,
              (SELECT ai.image_url FROM artwork_images ai WHERE ai.artwork_id = a.id ORDER BY ai.is_primary DESC, ai.sort_order ASC, ai.id ASC LIMIT 1) AS primary_image
       FROM artworks a
       WHERE a.artist_id = ANY($1::int[]) AND a.approval_status = 'approved'
       ORDER BY a.created_at DESC`,
      [artistIds]
    );

    const bestArtworkByArtist = new Map();
    for (const art of artworks) {
      if (!bestArtworkByArtist.has(art.artist_id)) {
        bestArtworkByArtist.set(art.artist_id, art);
      }
    }

    const enriched = artists.map((a) => ({
      ...a,
      best_artwork: bestArtworkByArtist.get(a.id) || null,
    }));

    const artistOfTheMonth = enriched.find((a) => a.is_artist_of_month) || enriched[0] || null;
    const featuredArtists = enriched.filter((a) => !artistOfTheMonth || a.id !== artistOfTheMonth.id).slice(0, 6);

    res.json({ artistOfTheMonth, featuredArtists });
  } catch (err) {
    console.error('Featured artists error:', err);
    res.status(500).json({ error: 'Failed to load featured artists.' });
  }
});

// GET /api/artists - Browse all active artists
router.get('/', async (req, res) => {
  try {
    const { search = '', city = '', style = '' } = req.query;
    const conditions = ["u.role = 'artist'", 'u.is_active = TRUE'];
    const params = [];

    if (search) {
      params.push(`%${search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(`(u.name ILIKE ${p} OR ap.biography ILIKE ${p} OR ap.art_style ILIKE ${p})`);
    }
    if (city) {
      params.push(`%${city.trim()}%`);
      conditions.push(`u.city ILIKE $${params.length}`);
    }
    if (style) {
      params.push(`%${style.trim()}%`);
      conditions.push(`ap.art_style ILIKE $${params.length}`);
    }

    const { rows: artists } = await pool.query(
      `SELECT u.id, u.name, u.city, u.location,
              ap.profile_picture_url, ap.biography, ap.art_style, ap.experience,
              ap.is_featured, ap.is_artist_of_month,
              (SELECT COUNT(*)::int FROM artworks a WHERE a.artist_id = u.id AND a.approval_status = 'approved') AS artwork_count
       FROM users u
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY ap.is_artist_of_month DESC, ap.is_featured DESC, u.created_at DESC`,
      params
    );

    res.json({ artists });
  } catch (err) {
    console.error('List artists error:', err);
    res.status(500).json({ error: 'Failed to load artists.' });
  }
});

// GET /api/artists/:id - Public artist profile + approved artworks
router.get('/:id', async (req, res) => {
  try {
    const artistId = Number(req.params.id);
    if (!artistId) {
      return res.status(400).json({ error: 'Invalid artist ID.' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.city, u.location, u.created_at,
              ap.profile_picture_url, ap.biography, ap.art_style, ap.experience,
              ap.is_featured, ap.is_artist_of_month
       FROM users u
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       WHERE u.id = $1 AND u.role = 'artist' AND u.is_active = TRUE`,
      [artistId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Artist profile not found.' });
    }

    const { rows: artworks } = await pool.query(
      `SELECT a.id, a.title, a.description, a.category, a.creation_date,
              a.available_for_exhibition, a.available_for_sale, a.price, a.created_at,
              (SELECT ai.image_url FROM artwork_images ai WHERE ai.artwork_id = a.id ORDER BY ai.is_primary DESC, ai.sort_order ASC, ai.id ASC LIMIT 1) AS primary_image
       FROM artworks a
       WHERE a.artist_id = $1 AND a.approval_status = 'approved'
       ORDER BY a.created_at DESC`,
      [artistId]
    );

    res.json({ artist: rows[0], artworks });
  } catch (err) {
    console.error('Get artist detail error:', err);
    res.status(500).json({ error: 'Failed to load artist profile.' });
  }
});

// PUT /api/artists/profile - Update authenticated artist's profile & optional profile picture
router.put('/profile', requireRole('artist'), upload.single('profile_picture'), async (req, res) => {
  try {
    const userId = req.user.id;
    const { name, city, location, latitude, longitude, biography, art_style, experience } = req.body;

    if (name || city || location) {
      await pool.query(
        `UPDATE users
         SET name = COALESCE(NULLIF($1, ''), name),
             city = COALESCE(NULLIF($2, ''), city),
             location = COALESCE(NULLIF($3, ''), location),
             latitude = COALESCE($4, latitude),
             longitude = COALESCE($5, longitude),
             updated_at = NOW()
         WHERE id = $6`,
        [
          name ? String(name).trim() : '',
          city ? String(city).trim() : '',
          location ? String(location).trim() : '',
          latitude !== undefined && latitude !== '' ? Number(latitude) : null,
          longitude !== undefined && longitude !== '' ? Number(longitude) : null,
          userId,
        ]
      );
    }

    const { rows: existingProfile } = await pool.query(
      'SELECT profile_picture_url, profile_picture_public_id FROM artist_profiles WHERE user_id = $1',
      [userId]
    );

    let pictureUrl = existingProfile[0]?.profile_picture_url || null;
    let picturePublicId = existingProfile[0]?.profile_picture_public_id || null;

    if (req.file) {
      const uploaded = await uploadBufferToCloudinary(req.file.buffer, 'paintopia/profiles');
      if (picturePublicId) {
        await deleteFromCloudinary(picturePublicId);
      }
      pictureUrl = uploaded.secure_url;
      picturePublicId = uploaded.public_id;
    }

    await pool.query(
      `INSERT INTO artist_profiles (user_id, profile_picture_url, profile_picture_public_id, biography, art_style, experience)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         profile_picture_url = EXCLUDED.profile_picture_url,
         profile_picture_public_id = EXCLUDED.profile_picture_public_id,
         biography = EXCLUDED.biography,
         art_style = EXCLUDED.art_style,
         experience = EXCLUDED.experience,
         updated_at = NOW()`,
      [
        userId,
        pictureUrl,
        picturePublicId,
        biography !== undefined ? String(biography).trim() : null,
        art_style !== undefined ? String(art_style).trim() : null,
        experience !== undefined ? String(experience).trim() : null,
      ]
    );

    res.json({
      message: 'Artist profile updated successfully.',
      profile_picture_url: pictureUrl,
    });
  } catch (err) {
    console.error('Update artist profile error:', err);
    res.status(500).json({ error: err.message || 'Failed to update artist profile.' });
  }
});

module.exports = router;
