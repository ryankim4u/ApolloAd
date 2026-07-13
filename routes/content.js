const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');
const { parseCSV, toNumber, buildRecommendations, recommendForQuery } = require('../lib/contentRecommend');

const router = express.Router();
router.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const SAMPLE_CSV_PATH = path.join(__dirname, '..', 'public', 'sample_instagram_posts.csv');

function rowToPost(row) {
  return {
    date: row.Date || null,
    caption: row.Caption || '',
    hashtags: row.Hashtags || '',
    impressions: toNumber(row.Impressions),
    saves: toNumber(row.Saves),
    comments: toNumber(row.Comments),
    shares: toNumber(row.Shares),
    likes: toNumber(row.Likes),
    profileVisits: toNumber(row['Profile Visits']),
    follows: toNumber(row.Follows),
    conversionRate: toNumber(row['Conversion Rate']),
  };
}

async function persistJob(userId, sourceName, posts) {
  if (!posts.length) throw new Error('CSV에서 유효한 게시물을 찾지 못했습니다.');

  const [jobResult] = await pool.query(
    'INSERT INTO content_jobs (user_id, source_name, row_count) VALUES (?, ?, ?)',
    [userId, sourceName, posts.length]
  );
  const jobId = jobResult.insertId;

  const rows = posts.map((p) => [
    jobId, p.date, p.caption, p.hashtags, p.impressions, p.saves, p.comments,
    p.shares, p.likes, p.profileVisits, p.follows, p.conversionRate,
  ]);
  const [insertResult] = await pool.query(
    `INSERT INTO content_posts
      (job_id, post_date, caption, hashtags, impressions, saves, comments, shares, likes, profile_visits, follows, conversion_rate)
     VALUES ?`,
    [rows]
  );
  const firstId = insertResult.insertId;

  const recommendations = buildRecommendations(posts, 4);
  for (let i = 0; i < posts.length; i++) {
    const recs = recommendations[i].map((r) => ({ id: firstId + r.index, score: Number(r.score.toFixed(4)) }));
    await pool.query('UPDATE content_posts SET recommended_ids = ? WHERE id = ?', [JSON.stringify(recs), firstId + i]);
  }

  return jobId;
}

router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, source_name, row_count, created_at FROM content_jobs WHERE user_id = ? ORDER BY created_at DESC',
      [req.session.userId]
    );
    res.json(rows);
  } catch (err) {
    console.error('content list error:', err);
    res.status(500).json({ error: '콘텐츠 분석 목록을 불러오지 못했습니다.' });
  }
});

router.post('/sample', async (req, res) => {
  try {
    const csvText = fs.readFileSync(SAMPLE_CSV_PATH, 'utf-8');
    const parsed = parseCSV(csvText);
    const posts = parsed.rows.map(rowToPost).filter((p) => p.caption.trim());
    const jobId = await persistJob(req.session.userId, '샘플 데이터셋 (Instagram_data.csv)', posts);
    res.status(201).json({ id: jobId });
  } catch (err) {
    console.error('content sample error:', err);
    res.status(400).json({ error: err.message || '콘텐츠 분석 중 오류가 발생했습니다.' });
  }
});

router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '업로드할 CSV 파일을 선택해주세요.' });
    const csvText = req.file.buffer.toString('utf-8');
    const parsed = parseCSV(csvText);
    if (!parsed.headers.includes('Caption')) {
      return res.status(400).json({ error: 'CSV에 Caption 컬럼이 필요합니다.' });
    }
    const posts = parsed.rows.map(rowToPost).filter((p) => p.caption.trim());
    const jobId = await persistJob(req.session.userId, req.file.originalname, posts);
    res.status(201).json({ id: jobId });
  } catch (err) {
    console.error('content upload error:', err);
    res.status(400).json({ error: err.message || '콘텐츠 분석 중 오류가 발생했습니다.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const [jobRows] = await pool.query(
      'SELECT * FROM content_jobs WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!jobRows.length) return res.status(404).json({ error: '콘텐츠 분석 결과를 찾을 수 없습니다.' });

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = 12;
    const offset = (page - 1) * pageSize;

    const [posts] = await pool.query(
      'SELECT id, post_date, caption, hashtags, impressions, saves, comments, shares, likes, profile_visits, follows, conversion_rate, recommended_ids FROM content_posts WHERE job_id = ? ORDER BY likes DESC LIMIT ? OFFSET ?',
      [req.params.id, pageSize, offset]
    );
    const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM content_posts WHERE job_id = ?', [req.params.id]);

    // 추천된 게시물들의 실제 캡션/성과를 함께 반환 (recommended_ids는 id 참조만 갖고 있으므로)
    const allRecommendedIds = new Set();
    posts.forEach((p) => {
      const recs = typeof p.recommended_ids === 'string' ? JSON.parse(p.recommended_ids) : p.recommended_ids;
      (recs || []).forEach((r) => allRecommendedIds.add(r.id));
    });
    let recommendedPostsById = {};
    if (allRecommendedIds.size) {
      const [recRows] = await pool.query(
        `SELECT id, caption, likes, saves, comments, shares, conversion_rate FROM content_posts WHERE id IN (${Array.from(allRecommendedIds).map(() => '?').join(',')})`,
        Array.from(allRecommendedIds)
      );
      recommendedPostsById = Object.fromEntries(recRows.map((r) => [r.id, r]));
    }

    const postsWithRecs = posts.map((p) => {
      const recs = typeof p.recommended_ids === 'string' ? JSON.parse(p.recommended_ids) : p.recommended_ids;
      return {
        ...p,
        recommended_ids: undefined,
        recommendations: (recs || []).map((r) => ({ ...recommendedPostsById[r.id], score: r.score })),
      };
    });

    res.json({
      id: jobRows[0].id,
      sourceName: jobRows[0].source_name,
      rowCount: jobRows[0].row_count,
      createdAt: jobRows[0].created_at,
      posts: postsWithRecs,
      page, pageSize, total,
    });
  } catch (err) {
    console.error('content detail error:', err);
    res.status(500).json({ error: '콘텐츠 분석 상세 정보를 불러오지 못했습니다.' });
  }
});

router.post('/:id/query', async (req, res) => {
  try {
    const { caption } = req.body || {};
    if (!caption || !caption.trim()) return res.status(400).json({ error: '분석할 콘텐츠 아이디어(캡션)를 입력해주세요.' });

    const [jobRows] = await pool.query('SELECT id FROM content_jobs WHERE id = ? AND user_id = ?', [req.params.id, req.session.userId]);
    if (!jobRows.length) return res.status(404).json({ error: '콘텐츠 분석 결과를 찾을 수 없습니다.' });

    const [posts] = await pool.query(
      'SELECT id, caption, hashtags, impressions, saves, comments, shares, likes, conversion_rate AS conversionRate FROM content_posts WHERE job_id = ?',
      [req.params.id]
    );
    if (!posts.length) return res.status(400).json({ error: '비교할 게시물이 없습니다.' });

    const result = recommendForQuery(caption, posts, 5);
    res.json(result);
  } catch (err) {
    console.error('content query error:', err);
    res.status(500).json({ error: '콘텐츠 추천 계산 중 오류가 발생했습니다.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query('DELETE FROM content_jobs WHERE id = ? AND user_id = ?', [req.params.id, req.session.userId]);
    if (!result.affectedRows) return res.status(404).json({ error: '콘텐츠 분석 결과를 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('content delete error:', err);
    res.status(500).json({ error: '콘텐츠 분석 삭제 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
