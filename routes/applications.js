const express = require('express');
const { pool } = require('../config/db');
const { requireAuth, requireRole } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');

const router = express.Router();

// POST /api/applications - Artist applies to an exhibition (with existing artwork OR new upload)
router.post('/', requireRole('artist'), upload.array('images', 5), async (req, res) => {
  const uploadedNewImages = [];
  try {
    const {
      exhibition_id,
      artwork_id,
      statement = '',
      new_title,
      new_description,
      new_category,
      new_creation_date,
    } = req.body;

    const exhId = Number(exhibition_id);
    if (!exhId) {
      return res.status(400).json({ error: 'Exhibition ID is required.' });
    }

    const { rows: exhRows } = await pool.query(
      'SELECT * FROM exhibitions WHERE id = $1 AND is_verified = TRUE AND is_published = TRUE',
      [exhId]
    );
    if (!exhRows.length) {
      return res.status(404).json({ error: 'Verified and published exhibition not found.' });
    }

    const exhibition = exhRows[0];
    const today = new Date().toISOString().slice(0, 10);
    if (exhibition.application_deadline && String(exhibition.application_deadline) < today) {
      return res.status(400).json({ error: 'The application deadline for this exhibition has passed.' });
    }

    const { rows: approvedCountRows } = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM applications WHERE exhibition_id = $1 AND status = 'Approved'",
      [exhId]
    );
    if (approvedCountRows[0].cnt >= exhibition.max_participants) {
      return res.status(400).json({ error: 'This exhibition has reached its maximum participant limit.' });
    }

    let finalArtworkId = artwork_id ? Number(artwork_id) : null;

    if (!finalArtworkId) {
      if (!new_title || !new_description || !new_category || !req.files || !req.files.length) {
        return res.status(400).json({
          error: 'Select an existing artwork or provide title, description, category, and at least one painting image.',
        });
      }

      for (const file of req.files) {
        const uploaded = await uploadBufferToCloudinary(file.buffer, 'paintopia/artworks');
        uploadedNewImages.push(uploaded);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows: artRes } = await client.query(
          `INSERT INTO artworks (artist_id, title, description, category, creation_date, available_for_exhibition, available_for_sale, approval_status)
           VALUES ($1, $2, $3, $4, $5, TRUE, FALSE, 'pending')
           RETURNING id`,
          [
            req.user.id,
            String(new_title).trim(),
            String(new_description).trim(),
            String(new_category).trim(),
            new_creation_date || null,
          ]
        );
        finalArtworkId = artRes[0].id;

        for (let i = 0; i < uploadedNewImages.length; i++) {
          await client.query(
            `INSERT INTO artwork_images (artwork_id, image_url, cloudinary_public_id, is_primary, sort_order)
             VALUES ($1, $2, $3, $4, $5)`,
            [finalArtworkId, uploadedNewImages[i].secure_url, uploadedNewImages[i].public_id, i === 0, i]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    } else {
      const { rows: artRows } = await pool.query('SELECT id FROM artworks WHERE id = $1 AND artist_id = $2', [
        finalArtworkId,
        req.user.id,
      ]);
      if (!artRows.length) {
        return res.status(403).json({ error: 'Selected artwork does not belong to your account.' });
      }
    }

    const { rows: dup } = await pool.query(
      'SELECT id FROM applications WHERE exhibition_id = $1 AND artist_id = $2 AND artwork_id = $3',
      [exhId, req.user.id, finalArtworkId]
    );
    if (dup.length) {
      return res.status(409).json({ error: 'You have already applied to this exhibition with this artwork.' });
    }

    const { rows: appRes } = await pool.query(
      `INSERT INTO applications (exhibition_id, artist_id, artwork_id, statement, status)
       VALUES ($1, $2, $3, $4, 'Pending')
       RETURNING id`,
      [exhId, req.user.id, finalArtworkId, statement ? String(statement).trim() : null]
    );

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type, related_url)
       VALUES ($1, $2, $3, 'new_application', '/organiser-dashboard.html')`,
      [
        exhibition.organiser_id,
        'New Exhibition Application',
        `${req.user.name} applied to "${exhibition.title}".`,
      ]
    );

    res.status(201).json({
      message: 'Application submitted successfully!',
      applicationId: appRes[0].id,
    });
  } catch (err) {
    for (const img of uploadedNewImages) {
      await deleteFromCloudinary(img.public_id);
    }
    console.error('Submit application error:', err);
    res.status(500).json({ error: err.message || 'Failed to submit application.' });
  }
});

// GET /api/applications/my - Artist's applications
router.get('/my', requireRole('artist'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT app.*,
              e.title AS exhibition_title, e.venue_name, e.city AS exhibition_city,
              e.start_date, e.end_date, e.application_deadline, e.poster_url,
              a.title AS artwork_title, a.category AS artwork_category,
              (SELECT ai.image_url FROM artwork_images ai WHERE ai.artwork_id = a.id ORDER BY ai.is_primary DESC, ai.sort_order ASC LIMIT 1) AS artwork_image
       FROM applications app
       JOIN exhibitions e ON e.id = app.exhibition_id
       JOIN artworks a ON a.id = app.artwork_id
       WHERE app.artist_id = $1
       ORDER BY app.created_at DESC`,
      [req.user.id]
    );
    res.json({ applications: rows });
  } catch (err) {
    console.error('My applications error:', err);
    res.status(500).json({ error: 'Failed to load your applications.' });
  }
});

// GET /api/applications/exhibition/:exhibitionId - Organiser views applications for their exhibition
router.get('/exhibition/:exhibitionId', requireRole('organiser', 'admin'), async (req, res) => {
  try {
    const exhibitionId = Number(req.params.exhibitionId);
    const { rows: exhRows } = await pool.query('SELECT * FROM exhibitions WHERE id = $1', [exhibitionId]);
    if (!exhRows.length) return res.status(404).json({ error: 'Exhibition not found.' });

    if (req.user.role !== 'admin' && exhRows[0].organiser_id !== req.user.id) {
      return res.status(403).json({ error: 'You do not have permission to view these applications.' });
    }

    const { rows } = await pool.query(
      `SELECT app.*,
              u.name AS artist_name, u.email AS artist_email, u.city AS artist_city,
              ap.art_style, ap.experience, ap.profile_picture_url AS artist_avatar,
              a.title AS artwork_title, a.description AS artwork_description, a.category AS artwork_category,
              (SELECT ai.image_url FROM artwork_images ai WHERE ai.artwork_id = a.id ORDER BY ai.is_primary DESC, ai.sort_order ASC LIMIT 1) AS artwork_image
       FROM applications app
       JOIN users u ON u.id = app.artist_id
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       JOIN artworks a ON a.id = app.artwork_id
       WHERE app.exhibition_id = $1
       ORDER BY app.created_at DESC`,
      [exhibitionId]
    );

    res.json({ exhibition: exhRows[0], applications: rows });
  } catch (err) {
    console.error('Organiser applications error:', err);
    res.status(500).json({ error: 'Failed to load applications.' });
  }
});

// PATCH /api/applications/:id/status - Organiser updates application status & notifies artist
router.patch('/:id/status', requireRole('organiser', 'admin'), async (req, res) => {
  try {
    const applicationId = Number(req.params.id);
    const { status, organiser_notes = '' } = req.body;

    const validStatuses = ['Pending', 'Shortlisted', 'Approved', 'Rejected'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Status must be Pending, Shortlisted, Approved, or Rejected.' });
    }

    const { rows } = await pool.query(
      `SELECT app.*, e.organiser_id, e.title AS exhibition_title, e.max_participants, a.title AS artwork_title
       FROM applications app
       JOIN exhibitions e ON e.id = app.exhibition_id
       JOIN artworks a ON a.id = app.artwork_id
       WHERE app.id = $1`,
      [applicationId]
    );

    if (!rows.length) return res.status(404).json({ error: 'Application not found.' });
    const appRow = rows[0];

    if (req.user.role !== 'admin' && appRow.organiser_id !== req.user.id) {
      return res.status(403).json({ error: 'You do not have permission to update this application.' });
    }

    if (status === 'Approved' && appRow.status !== 'Approved') {
      const { rows: approvedCountRows } = await pool.query(
        "SELECT COUNT(*)::int AS cnt FROM applications WHERE exhibition_id = $1 AND status = 'Approved'",
        [appRow.exhibition_id]
      );
      if (approvedCountRows[0].cnt >= appRow.max_participants) {
        return res.status(400).json({
          error: `Maximum participant limit (${appRow.max_participants}) reached for this exhibition.`,
        });
      }
    }

    await pool.query('UPDATE applications SET status = $1, organiser_notes = $2, updated_at = NOW() WHERE id = $3', [
      status,
      organiser_notes ? String(organiser_notes).trim() : null,
      applicationId,
    ]);

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type, related_url)
       VALUES ($1, $2, $3, 'application_status', '/my-applications.html')`,
      [
        appRow.artist_id,
        `Application ${status}: ${appRow.exhibition_title}`,
        `Your application for "${appRow.exhibition_title}" with "${appRow.artwork_title}" has been marked as ${status}.${
          organiser_notes ? ' Note: ' + String(organiser_notes).trim() : ''
        }`,
      ]
    );

    res.json({ message: `Application status updated to ${status}.` });
  } catch (err) {
    console.error('Update application status error:', err);
    res.status(500).json({ error: 'Failed to update application status.' });
  }
});

// GET /api/applications/notifications - Get current user's notifications
router.get('/notifications', requireAuth, async (req, res) => {
  try {
    const { rows: notifications } = await pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30',
      [req.session.userId]
    );
    res.json({ notifications });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

// PATCH /api/applications/notifications/read-all
router.patch('/notifications/read-all', requireAuth, async (req, res) => {
  try {
    await pool.query('UPDATE notifications SET is_read = TRUE WHERE user_id = $1', [req.session.userId]);
    res.json({ message: 'All notifications marked as read.' });
  } catch (err) {
    console.error('Read all notifications error:', err);
    res.status(500).json({ error: 'Failed to update notifications.' });
  }
});

module.exports = router;
