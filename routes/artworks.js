const express = require('express');
const { pool } = require('../config/db');
const { requireRole, loadCurrentUser } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');

const router = express.Router();

// Helper to attach images array to artwork rows
async function attachArtworkImages(artworks) {
  if (!artworks.length) return artworks;
  const ids = artworks.map((a) => a.id);
  const { rows: images } = await pool.query(
    'SELECT id, artwork_id, image_url, cloudinary_public_id, is_primary, sort_order FROM artwork_images WHERE artwork_id = ANY($1::int[]) ORDER BY is_primary DESC, sort_order ASC, id ASC',
    [ids]
  );
  const byArtwork = new Map();
  for (const img of images) {
    if (!byArtwork.has(img.artwork_id)) byArtwork.set(img.artwork_id, []);
    byArtwork.get(img.artwork_id).push(img);
  }
  return artworks.map((art) => {
    const imgs = byArtwork.get(art.id) || [];
    return {
      ...art,
      primary_image: imgs[0]?.image_url || null,
      images: imgs,
    };
  });
}

// GET /api/artworks/gallery - Public Gallery (approved artworks only)
router.get('/gallery', async (req, res) => {
  try {
    const { category = '', search = '', for_exhibition = '', for_sale = '', artist_id = '' } = req.query;
    const conditions = ["a.approval_status = 'approved'", 'u.is_active = TRUE'];
    const params = [];

    if (category) {
      params.push(category.trim());
      conditions.push(`a.category = $${params.length}`);
    }
    if (search) {
      params.push(`%${search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(`(a.title ILIKE ${p} OR a.description ILIKE ${p} OR u.name ILIKE ${p} OR a.category ILIKE ${p})`);
    }
    if (for_exhibition === '1' || for_exhibition === 'true') {
      conditions.push('a.available_for_exhibition = TRUE');
    }
    if (for_sale === '1' || for_sale === 'true') {
      conditions.push('a.available_for_sale = TRUE');
    }
    if (artist_id) {
      params.push(Number(artist_id));
      conditions.push(`a.artist_id = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT a.id, a.artist_id, a.title, a.description, a.category, a.creation_date,
              a.available_for_exhibition, a.available_for_sale, a.price, a.created_at,
              u.name AS artist_name, u.city AS artist_city,
              ap.profile_picture_url AS artist_avatar
       FROM artworks a
       JOIN users u ON u.id = a.artist_id
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.created_at DESC`,
      params
    );

    const artworks = await attachArtworkImages(rows);
    res.json({ artworks });
  } catch (err) {
    console.error('Public gallery error:', err);
    res.status(500).json({ error: 'Failed to load public gallery.' });
  }
});

// GET /api/artworks/my - Authenticated artist's own artworks
router.get('/my', requireRole('artist'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, artist_id, title, description, category, creation_date,
              available_for_exhibition, available_for_sale, price, approval_status, created_at, updated_at
       FROM artworks
       WHERE artist_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );
    const artworks = await attachArtworkImages(rows);
    res.json({ artworks });
  } catch (err) {
    console.error('My artworks error:', err);
    res.status(500).json({ error: 'Failed to load your artworks.' });
  }
});

// GET /api/artworks/:id - Artwork details
router.get('/:id', loadCurrentUser, async (req, res) => {
  try {
    const artworkId = Number(req.params.id);
    if (!artworkId) return res.status(400).json({ error: 'Invalid artwork ID.' });

    const { rows } = await pool.query(
      `SELECT a.*, u.name AS artist_name, u.city AS artist_city, u.location AS artist_location,
              ap.profile_picture_url AS artist_avatar, ap.art_style AS artist_style
       FROM artworks a
       JOIN users u ON u.id = a.artist_id
       LEFT JOIN artist_profiles ap ON ap.user_id = u.id
       WHERE a.id = $1`,
      [artworkId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Artwork not found.' });
    }

    const artwork = rows[0];
    const isOwnerOrAdmin = req.user && (req.user.id === artwork.artist_id || req.user.role === 'admin');
    if (artwork.approval_status !== 'approved' && !isOwnerOrAdmin) {
      return res.status(403).json({ error: 'This artwork is not publicly available.' });
    }

    const [enriched] = await attachArtworkImages([artwork]);
    res.json({ artwork: enriched });
  } catch (err) {
    console.error('Get artwork error:', err);
    res.status(500).json({ error: 'Failed to load artwork.' });
  }
});

// POST /api/artworks - Upload new painting with multiple images
router.post('/', requireRole('artist'), upload.array('images', 8), async (req, res) => {
  try {
    const {
      title,
      description,
      category,
      creation_date,
      available_for_exhibition = 'true',
      available_for_sale = 'false',
      price,
    } = req.body;

    if (!title || !description || !category) {
      return res.status(400).json({ error: 'Title, description, and category are required.' });
    }

    if (!req.files || !req.files.length) {
      return res.status(400).json({ error: 'Please upload at least one painting image.' });
    }

    const uploadedImages = [];
    for (const file of req.files) {
      const result = await uploadBufferToCloudinary(file.buffer, 'paintopia/artworks');
      uploadedImages.push(result);
    }

    const forExhibition = available_for_exhibition === '1' || available_for_exhibition === 'true' || available_for_exhibition === true;
    const forSale = available_for_sale === '1' || available_for_sale === 'true' || available_for_sale === true;
    const priceVal = forSale && price !== undefined && price !== '' && !Number.isNaN(Number(price)) ? Number(price) : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: inserted } = await client.query(
        `INSERT INTO artworks (artist_id, title, description, category, creation_date, available_for_exhibition, available_for_sale, price, approval_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
         RETURNING id`,
        [
          req.user.id,
          String(title).trim(),
          String(description).trim(),
          String(category).trim(),
          creation_date || null,
          forExhibition,
          forSale,
          priceVal,
        ]
      );

      const artworkId = inserted[0].id;

      for (let i = 0; i < uploadedImages.length; i++) {
        await client.query(
          `INSERT INTO artwork_images (artwork_id, image_url, cloudinary_public_id, is_primary, sort_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [artworkId, uploadedImages[i].secure_url, uploadedImages[i].public_id, i === 0, i]
        );
      }

      await client.query('COMMIT');

      res.status(201).json({
        message: 'Artwork uploaded successfully and submitted for gallery review.',
        artworkId,
      });
    } catch (txErr) {
      await client.query('ROLLBACK');
      for (const img of uploadedImages) {
        await deleteFromCloudinary(img.public_id);
      }
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Upload artwork error:', err);
    res.status(500).json({ error: err.message || 'Failed to upload artwork.' });
  }
});

// PUT /api/artworks/:id - Edit artist's own artwork
router.put('/:id', requireRole('artist'), upload.array('images', 8), async (req, res) => {
  try {
    const artworkId = Number(req.params.id);
    const { rows: existingRows } = await pool.query('SELECT * FROM artworks WHERE id = $1 AND artist_id = $2', [
      artworkId,
      req.user.id,
    ]);
    if (!existingRows.length) {
      return res.status(404).json({ error: 'Artwork not found or you do not have permission to edit it.' });
    }

    const {
      title,
      description,
      category,
      creation_date,
      available_for_exhibition,
      available_for_sale,
      price,
      remove_image_ids,
    } = req.body;

    const forExhibition = available_for_exhibition === '1' || available_for_exhibition === 'true' || available_for_exhibition === true;
    const forSale = available_for_sale === '1' || available_for_sale === 'true' || available_for_sale === true;
    const priceVal = forSale && price !== undefined && price !== '' && !Number.isNaN(Number(price)) ? Number(price) : null;

    await pool.query(
      `UPDATE artworks
       SET title = COALESCE(NULLIF($1, ''), title),
           description = COALESCE(NULLIF($2, ''), description),
           category = COALESCE(NULLIF($3, ''), category),
           creation_date = $4,
           available_for_exhibition = $5,
           available_for_sale = $6,
           price = $7,
           updated_at = NOW()
       WHERE id = $8 AND artist_id = $9`,
      [
        title ? String(title).trim() : '',
        description ? String(description).trim() : '',
        category ? String(category).trim() : '',
        creation_date || existingRows[0].creation_date,
        forExhibition,
        forSale,
        priceVal,
        artworkId,
        req.user.id,
      ]
    );

    if (remove_image_ids) {
      const idsToRemove = String(remove_image_ids)
        .split(',')
        .map((n) => Number(n.trim()))
        .filter(Boolean);
      if (idsToRemove.length) {
        const { rows: imgs } = await pool.query(
          'SELECT id, cloudinary_public_id FROM artwork_images WHERE artwork_id = $1 AND id = ANY($2::int[])',
          [artworkId, idsToRemove]
        );
        for (const img of imgs) {
          await deleteFromCloudinary(img.cloudinary_public_id);
        }
        await pool.query('DELETE FROM artwork_images WHERE artwork_id = $1 AND id = ANY($2::int[])', [
          artworkId,
          idsToRemove,
        ]);
      }
    }

    if (req.files && req.files.length) {
      const { rows: countRows } = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM artwork_images WHERE artwork_id = $1',
        [artworkId]
      );
      const cnt = countRows[0].cnt;
      const hasPrimary = cnt > 0;
      for (let i = 0; i < req.files.length; i++) {
        const uploaded = await uploadBufferToCloudinary(req.files[i].buffer, 'paintopia/artworks');
        await pool.query(
          `INSERT INTO artwork_images (artwork_id, image_url, cloudinary_public_id, is_primary, sort_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [artworkId, uploaded.secure_url, uploaded.public_id, !hasPrimary && i === 0, cnt + i]
        );
      }
    }

    res.json({ message: 'Artwork updated successfully.' });
  } catch (err) {
    console.error('Update artwork error:', err);
    res.status(500).json({ error: err.message || 'Failed to update artwork.' });
  }
});

// DELETE /api/artworks/:id - Delete artist's own artwork
router.delete('/:id', requireRole('artist', 'admin'), async (req, res) => {
  try {
    const artworkId = Number(req.params.id);
    const { rows } = await pool.query('SELECT * FROM artworks WHERE id = $1', [artworkId]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Artwork not found.' });
    }
    if (req.user.role !== 'admin' && rows[0].artist_id !== req.user.id) {
      return res.status(403).json({ error: 'You do not have permission to delete this artwork.' });
    }

    const { rows: images } = await pool.query('SELECT cloudinary_public_id FROM artwork_images WHERE artwork_id = $1', [
      artworkId,
    ]);
    for (const img of images) {
      await deleteFromCloudinary(img.cloudinary_public_id);
    }

    await pool.query('DELETE FROM artworks WHERE id = $1', [artworkId]);
    res.json({ message: 'Artwork deleted successfully.' });
  } catch (err) {
    console.error('Delete artwork error:', err);
    res.status(500).json({ error: 'Failed to delete artwork.' });
  }
});

module.exports = router;
