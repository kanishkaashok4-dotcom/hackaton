const express = require('express');
const { pool } = require('../config/db');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

// POST /api/admin/report - Any logged-in user can report content
router.post('/report', requireAuth, async (req, res) => {
  try {
    const { target_type, target_id, reason } = req.body;
    if (!['artwork', 'exhibition', 'user'].includes(target_type) || !target_id || !reason) {
      return res.status(400).json({ error: 'Valid target_type, target_id, and reason are required.' });
    }
    await pool.query(
      'INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES ($1, $2, $3, $4)',
      [req.session.userId, target_type, Number(target_id), String(reason).trim()]
    );
    res.status(201).json({ message: 'Report submitted for administrator review.' });
  } catch (err) {
    console.error('Create report error:', err);
    res.status(500).json({ error: 'Failed to submit report.' });
  }
});

// GET /api/admin/stats - Dashboard statistics
router.get('/stats', requireRole('admin'), async (req, res) => {
  try {
    const { rows: userRows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total_users,
        COUNT(*) FILTER (WHERE role = 'artist')::int AS total_artists,
        COUNT(*) FILTER (WHERE role = 'organiser')::int AS total_organisers,
        COUNT(*) FILTER (WHERE role = 'organiser' AND is_verified = FALSE)::int AS pending_organisers
      FROM users
    `);

    const { rows: artworkRows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total_artworks,
        COUNT(*) FILTER (WHERE approval_status = 'pending')::int AS pending_artworks,
        COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved_artworks
      FROM artworks
    `);

    const { rows: exhRows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total_exhibitions,
        COUNT(*) FILTER (WHERE is_verified = FALSE AND status = 'pending_verification')::int AS pending_exhibitions,
        COUNT(*) FILTER (WHERE is_verified = TRUE AND is_published = TRUE)::int AS published_exhibitions
      FROM exhibitions
    `);

    const { rows: appRows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total_applications,
        COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending_applications,
        COUNT(*) FILTER (WHERE status = 'Shortlisted')::int AS shortlisted_applications,
        COUNT(*) FILTER (WHERE status = 'Approved')::int AS approved_applications,
        COUNT(*) FILTER (WHERE status = 'Rejected')::int AS rejected_applications
      FROM applications
    `);

    const { rows: reportRows } = await pool.query(`
      SELECT COUNT(*)::int AS pending_reports FROM reports WHERE status = 'pending'
    `);

    res.json({
      users: userRows[0],
      artworks: artworkRows[0],
      exhibitions: exhRows[0],
      applications: appRows[0],
      reports: reportRows[0],
    });
  } catch (err) {
    console.error('Admin stats error:', err);
    res.status(500).json({ error: 'Failed to load admin statistics.' });
  }
});

// GET /api/admin/users
router.get('/users', requireRole('admin'), async (req, res) => {
  try {
    const { role = '' } = req.query;
    const conditions = [];
    const params = [];
    if (role) {
      params.push(role);
      conditions.push(`u.role = $${params.length}`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: users } = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.city, u.location, u.is_verified, u.is_active, u.created_at,
              ap.art_style, ap.is_featured, ap.is_artist_of_month,
              op.organisation_name, op.verification_status
       FROM users u
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       LEFT JOIN organiser_profiles op ON op.user_id = u.id
       ${whereClause}
       ORDER BY u.created_at DESC`,
      params
    );
    res.json({ users });
  } catch (err) {
    console.error('Admin users error:', err);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

// PATCH /api/admin/users/:id - Verify organiser, activate/suspend user, feature artist
router.patch('/users/:id', requireRole('admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { is_verified, is_active, is_featured, is_artist_of_month } = req.body;

    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [targetId]);
    if (!rows.length) return res.status(404).json({ error: 'User not found.' });
    const target = rows[0];

    if (is_verified !== undefined) {
      const val = Boolean(is_verified);
      await pool.query('UPDATE users SET is_verified = $1, updated_at = NOW() WHERE id = $2', [val, targetId]);
      if (target.role === 'organiser') {
        await pool.query(
          `UPDATE organiser_profiles
           SET verification_status = $1, verified_at = NOW(), verified_by = $2, updated_at = NOW()
           WHERE user_id = $3`,
          [val ? 'verified' : 'rejected', req.user.id, targetId]
        );
        await pool.query(
          `INSERT INTO notifications (user_id, title, message, type, related_url)
           VALUES ($1, $2, $3, 'organiser_verification', '/organiser-dashboard.html')`,
          [
            targetId,
            val ? 'Organiser Account Verified' : 'Organiser Verification Updated',
            val
              ? 'Your exhibition organiser account has been verified by Paintopia Admin.'
              : 'Your organiser verification status was updated by an administrator.',
          ]
        );
      }
    }

    if (is_active !== undefined && target.id !== req.user.id) {
      await pool.query('UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2', [
        Boolean(is_active),
        targetId,
      ]);
    }

    if (target.role === 'artist') {
      if (is_featured !== undefined) {
        await pool.query('UPDATE artist_profiles SET is_featured = $1, updated_at = NOW() WHERE user_id = $2', [
          Boolean(is_featured),
          targetId,
        ]);
      }
      if (is_artist_of_month !== undefined) {
        if (is_artist_of_month) {
          await pool.query('UPDATE artist_profiles SET is_artist_of_month = FALSE');
        }
        await pool.query('UPDATE artist_profiles SET is_artist_of_month = $1, updated_at = NOW() WHERE user_id = $2', [
          Boolean(is_artist_of_month),
          targetId,
        ]);
      }
    }

    res.json({ message: 'User updated successfully.' });
  } catch (err) {
    console.error('Admin update user error:', err);
    res.status(500).json({ error: 'Failed to update user.' });
  }
});

// GET /api/admin/exhibitions
router.get('/exhibitions', requireRole('admin'), async (req, res) => {
  try {
    const { rows: exhibitions } = await pool.query(
      `SELECT e.*, u.name AS organiser_name, u.email AS organiser_email, op.organisation_name
       FROM exhibitions e
       JOIN users u ON u.id = e.organiser_id
       LEFT JOIN organiser_profiles op ON op.user_id = u.id
       ORDER BY e.is_verified ASC, e.created_at DESC`
    );
    res.json({ exhibitions });
  } catch (err) {
    console.error('Admin exhibitions error:', err);
    res.status(500).json({ error: 'Failed to load exhibitions.' });
  }
});

// PATCH /api/admin/exhibitions/:id/verify
router.patch('/exhibitions/:id/verify', requireRole('admin'), async (req, res) => {
  try {
    const exhibitionId = Number(req.params.id);
    const { approved } = req.body;

    const { rows } = await pool.query('SELECT * FROM exhibitions WHERE id = $1', [exhibitionId]);
    if (!rows.length) return res.status(404).json({ error: 'Exhibition not found.' });
    const exh = rows[0];

    const isVerified = Boolean(approved);
    const nextStatus = approved ? (exh.is_published ? 'published' : 'verified') : 'rejected';
    const nextPublished = approved ? exh.is_published : false;

    await pool.query(
      'UPDATE exhibitions SET is_verified = $1, is_published = $2, status = $3, updated_at = NOW() WHERE id = $4',
      [isVerified, nextPublished, nextStatus, exhibitionId]
    );

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type, related_url)
       VALUES ($1, $2, $3, 'exhibition_verification', '/organiser-dashboard.html')`,
      [
        exh.organiser_id,
        approved ? `Exhibition Verified: ${exh.title}` : `Exhibition Rejected: ${exh.title}`,
        approved
          ? `Your exhibition "${exh.title}" has been verified by an administrator. You can now publish it from your Organiser Dashboard.`
          : `Your exhibition "${exh.title}" was not approved by the administrator.`,
      ]
    );

    res.json({ message: approved ? 'Exhibition verified.' : 'Exhibition rejected.' });
  } catch (err) {
    console.error('Admin verify exhibition error:', err);
    res.status(500).json({ error: 'Failed to update exhibition verification.' });
  }
});

// GET /api/admin/artworks
router.get('/artworks', requireRole('admin'), async (req, res) => {
  try {
    const { rows: artworks } = await pool.query(
      `SELECT a.*, u.name AS artist_name, u.city AS artist_city,
              (SELECT ai.image_url FROM artwork_images ai WHERE ai.artwork_id = a.id ORDER BY ai.is_primary DESC, ai.sort_order ASC LIMIT 1) AS primary_image
       FROM artworks a
       JOIN users u ON u.id = a.artist_id
       ORDER BY CASE a.approval_status WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, a.created_at DESC`
    );
    res.json({ artworks });
  } catch (err) {
    console.error('Admin artworks error:', err);
    res.status(500).json({ error: 'Failed to load artworks.' });
  }
});

// PATCH /api/admin/artworks/:id/moderate
router.patch('/artworks/:id/moderate', requireRole('admin'), async (req, res) => {
  try {
    const artworkId = Number(req.params.id);
    const { approval_status } = req.body;
    if (!['approved', 'rejected', 'pending'].includes(approval_status)) {
      return res.status(400).json({ error: 'Invalid approval status.' });
    }

    const { rows } = await pool.query('SELECT * FROM artworks WHERE id = $1', [artworkId]);
    if (!rows.length) return res.status(404).json({ error: 'Artwork not found.' });

    await pool.query('UPDATE artworks SET approval_status = $1, updated_at = NOW() WHERE id = $2', [
      approval_status,
      artworkId,
    ]);

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type, related_url)
       VALUES ($1, $2, $3, 'artwork_moderation', '/artist-dashboard.html')`,
      [
        rows[0].artist_id,
        `Artwork ${approval_status}: ${rows[0].title}`,
        `Your painting "${rows[0].title}" has been ${approval_status} for the Public Gallery.`,
      ]
    );

    res.json({ message: `Artwork marked as ${approval_status}.` });
  } catch (err) {
    console.error('Admin moderate artwork error:', err);
    res.status(500).json({ error: 'Failed to moderate artwork.' });
  }
});

// GET /api/admin/reports
router.get('/reports', requireRole('admin'), async (req, res) => {
  try {
    const { rows: reports } = await pool.query(
      `SELECT r.*, u.name AS reporter_name, u.email AS reporter_email
       FROM reports r
       JOIN users u ON u.id = r.reporter_id
       ORDER BY CASE r.status WHEN 'pending' THEN 1 WHEN 'reviewed' THEN 2 WHEN 'action_taken' THEN 3 ELSE 4 END, r.created_at DESC`
    );
    res.json({ reports });
  } catch (err) {
    console.error('Admin reports error:', err);
    res.status(500).json({ error: 'Failed to load reports.' });
  }
});

// PATCH /api/admin/reports/:id
router.patch('/reports/:id', requireRole('admin'), async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    const { status, admin_notes = '' } = req.body;
    if (!['pending', 'reviewed', 'dismissed', 'action_taken'].includes(status)) {
      return res.status(400).json({ error: 'Invalid report status.' });
    }
    await pool.query('UPDATE reports SET status = $1, admin_notes = $2, updated_at = NOW() WHERE id = $3', [
      status,
      admin_notes ? String(admin_notes).trim() : null,
      reportId,
    ]);
    res.json({ message: 'Report updated.' });
  } catch (err) {
    console.error('Admin update report error:', err);
    res.status(500).json({ error: 'Failed to update report.' });
  }
});

module.exports = router;
