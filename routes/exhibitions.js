const express = require('express');
const { pool } = require('../config/db');
const { requireRole, loadCurrentUser } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { haversineDistanceKm } = require('../utils/geo');

const router = express.Router();

async function attachExhibitionImages(exhibitions) {
  if (!exhibitions.length) return exhibitions;
  const ids = exhibitions.map((e) => e.id);
  const { rows: images } = await pool.query(
    'SELECT id, exhibition_id, image_url, cloudinary_public_id, image_type FROM exhibition_images WHERE exhibition_id = ANY($1::int[]) ORDER BY id ASC',
    [ids]
  );
  const byExh = new Map();
  for (const img of images) {
    if (!byExh.has(img.exhibition_id)) byExh.set(img.exhibition_id, []);
    byExh.get(img.exhibition_id).push(img);
  }
  return exhibitions.map((exh) => ({
    ...exh,
    venue_images: byExh.get(exh.id) || [],
  }));
}

// GET /api/exhibitions - Nearby Art Exhibition Finder (ONLY verified AND published exhibitions)
router.get('/', async (req, res) => {
  try {
    const {
      city = '',
      lat,
      lng,
      distance,
      category = '',
      date = '',
      deadline = '',
      search = '',
    } = req.query;

    const conditions = ['e.is_verified = TRUE', 'e.is_published = TRUE', 'u.is_active = TRUE'];
    const params = [];

    if (city && city.trim()) {
      params.push(`%${city.trim()}%`);
      conditions.push(`e.city ILIKE $${params.length}`);
    }
    if (category && category.trim()) {
      params.push(`%${category.trim()}%`);
      conditions.push(`e.categories ILIKE $${params.length}`);
    }
    if (date && date.trim()) {
      params.push(date.trim());
      const p = `$${params.length}`;
      conditions.push(`(e.start_date <= ${p}::date AND e.end_date >= ${p}::date)`);
    }
    if (deadline && deadline.trim()) {
      params.push(deadline.trim());
      conditions.push(`e.application_deadline >= $${params.length}::date`);
    }
    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(`(e.title ILIKE ${p} OR e.venue_name ILIKE ${p} OR e.description ILIKE ${p} OR e.city ILIKE ${p})`);
    }

    const { rows } = await pool.query(
      `SELECT e.*, u.name AS organiser_name, op.organisation_name,
              (SELECT COUNT(*)::int FROM applications a WHERE a.exhibition_id = e.id AND a.status = 'Approved') AS approved_participants
       FROM exhibitions e
       JOIN users u ON u.id = e.organiser_id
       LEFT JOIN organiser_profiles op ON op.user_id = u.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY e.start_date ASC, e.created_at DESC`,
      params
    );

    const userLat = lat !== undefined && lat !== '' && !Number.isNaN(Number(lat)) ? Number(lat) : null;
    const userLng = lng !== undefined && lng !== '' && !Number.isNaN(Number(lng)) ? Number(lng) : null;
    const maxDistKm = distance !== undefined && distance !== '' && !Number.isNaN(Number(distance)) ? Number(distance) : null;

    let exhibitions = rows.map((exh) => {
      const distKm =
        userLat !== null && userLng !== null
          ? haversineDistanceKm(userLat, userLng, exh.latitude, exh.longitude)
          : null;
      return {
        ...exh,
        distance_km: distKm,
      };
    });

    if (maxDistKm !== null && userLat !== null && userLng !== null) {
      exhibitions = exhibitions.filter((e) => e.distance_km !== null && e.distance_km <= maxDistKm);
    }

    if (userLat !== null && userLng !== null) {
      exhibitions.sort((a, b) => (a.distance_km ?? 999999) - (b.distance_km ?? 999999));
    }

    exhibitions = await attachExhibitionImages(exhibitions);
    res.json({ exhibitions });
  } catch (err) {
    console.error('Discover exhibitions error:', err);
    res.status(500).json({ error: 'Failed to load exhibitions.' });
  }
});

// GET /api/exhibitions/my - Organiser's own exhibitions
router.get('/my', requireRole('organiser'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT e.*,
              (SELECT COUNT(*)::int FROM applications a WHERE a.exhibition_id = e.id) AS total_applications,
              (SELECT COUNT(*)::int FROM applications a WHERE a.exhibition_id = e.id AND a.status = 'Pending') AS pending_applications,
              (SELECT COUNT(*)::int FROM applications a WHERE a.exhibition_id = e.id AND a.status = 'Approved') AS approved_applications
       FROM exhibitions e
       WHERE e.organiser_id = $1
       ORDER BY e.created_at DESC`,
      [req.user.id]
    );
    const exhibitions = await attachExhibitionImages(rows);
    res.json({ exhibitions });
  } catch (err) {
    console.error('My exhibitions error:', err);
    res.status(500).json({ error: 'Failed to load your exhibitions.' });
  }
});

// GET /api/exhibitions/:id - Exhibition details
router.get('/:id', loadCurrentUser, async (req, res) => {
  try {
    const exhibitionId = Number(req.params.id);
    if (!exhibitionId) return res.status(400).json({ error: 'Invalid exhibition ID.' });

    const { rows } = await pool.query(
      `SELECT e.*, u.name AS organiser_name, u.email AS organiser_email,
              op.organisation_name, op.bio AS organiser_bio, op.website AS organiser_website,
              (SELECT COUNT(*)::int FROM applications a WHERE a.exhibition_id = e.id AND a.status = 'Approved') AS approved_participants
       FROM exhibitions e
       JOIN users u ON u.id = e.organiser_id
       LEFT JOIN organiser_profiles op ON op.user_id = u.id
       WHERE e.id = $1`,
      [exhibitionId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Exhibition not found.' });
    }

    const exh = rows[0];
    const isOwnerOrAdmin = req.user && (req.user.id === exh.organiser_id || req.user.role === 'admin');
    if ((!exh.is_verified || !exh.is_published) && !isOwnerOrAdmin) {
      return res.status(403).json({ error: 'This exhibition is not currently published or verified.' });
    }

    const [enriched] = await attachExhibitionImages([exh]);
    res.json({ exhibition: enriched });
  } catch (err) {
    console.error('Get exhibition detail error:', err);
    res.status(500).json({ error: 'Failed to load exhibition details.' });
  }
});

// POST /api/exhibitions - Organiser creates physical exhibition
router.post(
  '/',
  requireRole('organiser'),
  upload.fields([
    { name: 'poster', maxCount: 1 },
    { name: 'venue_images', maxCount: 6 },
  ]),
  async (req, res) => {
    try {
      const {
        title,
        description,
        venue_name,
        address,
        city,
        latitude,
        longitude,
        start_date,
        end_date,
        opening_time,
        categories,
        requirements,
        application_deadline,
        max_participants = 30,
      } = req.body;

      if (
        !title ||
        !description ||
        !venue_name ||
        !address ||
        !city ||
        latitude === undefined ||
        longitude === undefined ||
        !start_date ||
        !end_date ||
        !opening_time ||
        !categories ||
        !application_deadline
      ) {
        return res.status(400).json({
          error: 'All required exhibition fields including venue coordinates, dates, categories, and deadline must be provided.',
        });
      }

      const latNum = Number(latitude);
      const lngNum = Number(longitude);
      if (Number.isNaN(latNum) || Number.isNaN(lngNum)) {
        return res.status(400).json({ error: 'Valid venue latitude and longitude coordinates are required.' });
      }

      let posterUrl = null;
      let posterPublicId = null;
      if (req.files && req.files.poster && req.files.poster[0]) {
        const posterUpload = await uploadBufferToCloudinary(req.files.poster[0].buffer, 'paintopia/posters');
        posterUrl = posterUpload.secure_url;
        posterPublicId = posterUpload.public_id;
      }

      const venueUploads = [];
      if (req.files && req.files.venue_images) {
        for (const file of req.files.venue_images) {
          const uploaded = await uploadBufferToCloudinary(file.buffer, 'paintopia/venues');
          venueUploads.push(uploaded);
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const { rows: inserted } = await client.query(
          `INSERT INTO exhibitions (
            organiser_id, title, description, venue_name, address, city,
            latitude, longitude, start_date, end_date, opening_time,
            categories, requirements, application_deadline, max_participants,
            poster_url, poster_public_id, is_verified, is_published, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, FALSE, FALSE, 'pending_verification')
          RETURNING id`,
          [
            req.user.id,
            String(title).trim(),
            String(description).trim(),
            String(venue_name).trim(),
            String(address).trim(),
            String(city).trim(),
            latNum,
            lngNum,
            start_date,
            end_date,
            String(opening_time).trim(),
            String(categories).trim(),
            requirements ? String(requirements).trim() : null,
            application_deadline,
            Number(max_participants) || 30,
            posterUrl,
            posterPublicId,
          ]
        );

        const exhibitionId = inserted[0].id;

        for (const img of venueUploads) {
          await client.query(
            `INSERT INTO exhibition_images (exhibition_id, image_url, cloudinary_public_id, image_type)
             VALUES ($1, $2, $3, 'venue')`,
            [exhibitionId, img.secure_url, img.public_id]
          );
        }

        await client.query('COMMIT');

        res.status(201).json({
          message: 'Exhibition created and submitted for admin verification before publishing.',
          exhibitionId,
        });
      } catch (txErr) {
        await client.query('ROLLBACK');
        if (posterPublicId) await deleteFromCloudinary(posterPublicId);
        for (const img of venueUploads) await deleteFromCloudinary(img.public_id);
        throw txErr;
      } finally {
        client.release();
      }
    } catch (err) {
      console.error('Create exhibition error:', err);
      res.status(500).json({ error: err.message || 'Failed to create exhibition.' });
    }
  }
);

// PATCH /api/exhibitions/:id/publish - Organiser publishes exhibition ONLY after admin verification
router.patch('/:id/publish', requireRole('organiser'), async (req, res) => {
  try {
    const exhibitionId = Number(req.params.id);
    const { publish = true } = req.body;

    const { rows } = await pool.query('SELECT * FROM exhibitions WHERE id = $1 AND organiser_id = $2', [
      exhibitionId,
      req.user.id,
    ]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Exhibition not found.' });
    }

    const exh = rows[0];
    if (publish && !exh.is_verified) {
      return res.status(403).json({
        error: 'This exhibition must be verified by an administrator before it can be published.',
      });
    }

    const nextPublish = Boolean(publish);
    const nextStatus = nextPublish ? 'published' : exh.is_verified ? 'verified' : 'pending_verification';

    await pool.query('UPDATE exhibitions SET is_published = $1, status = $2, updated_at = NOW() WHERE id = $3', [
      nextPublish,
      nextStatus,
      exhibitionId,
    ]);

    res.json({
      message: nextPublish ? 'Exhibition is now published and visible to artists.' : 'Exhibition unpublished.',
      is_published: nextPublish,
      status: nextStatus,
    });
  } catch (err) {
    console.error('Publish exhibition error:', err);
    res.status(500).json({ error: 'Failed to update exhibition publish status.' });
  }
});

// DELETE /api/exhibitions/:id
router.delete('/:id', requireRole('organiser', 'admin'), async (req, res) => {
  try {
    const exhibitionId = Number(req.params.id);
    const { rows } = await pool.query('SELECT * FROM exhibitions WHERE id = $1', [exhibitionId]);
    if (!rows.length) return res.status(404).json({ error: 'Exhibition not found.' });

    if (req.user.role !== 'admin' && rows[0].organiser_id !== req.user.id) {
      return res.status(403).json({ error: 'You do not have permission to delete this exhibition.' });
    }

    if (rows[0].poster_public_id) {
      await deleteFromCloudinary(rows[0].poster_public_id);
    }
    const { rows: imgs } = await pool.query('SELECT cloudinary_public_id FROM exhibition_images WHERE exhibition_id = $1', [
      exhibitionId,
    ]);
    for (const img of imgs) {
      await deleteFromCloudinary(img.cloudinary_public_id);
    }

    await pool.query('DELETE FROM exhibitions WHERE id = $1', [exhibitionId]);
    res.json({ message: 'Exhibition deleted successfully.' });
  } catch (err) {
    console.error('Delete exhibition error:', err);
    res.status(500).json({ error: 'Failed to delete exhibition.' });
  }
});

module.exports = router;
