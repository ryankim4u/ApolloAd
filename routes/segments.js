const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');
const { parseCSV, runSegmentation } = require('../lib/segmentation');

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

const SAMPLE_CSV_PATH = path.join(__dirname, '..', 'public', 'sample_customers.csv');

async function persistJob(userId, sourceName, result) {
  const [jobResult] = await pool.query(
    `INSERT INTO segment_jobs (user_id, source_name, row_count, k, inertia, elbow, profiles)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      userId, sourceName, result.rowCount, result.k, result.inertia,
      JSON.stringify(result.elbow), JSON.stringify(result.profiles),
    ]
  );
  const jobId = jobResult.insertId;

  const memberRows = result.members.map((m) => [
    jobId, m.customerId, m.segment, m.income, m.totalSpend, m.age, m.education, m.maritalStatus,
  ]);
  if (memberRows.length) {
    await pool.query(
      `INSERT INTO segment_members
        (job_id, customer_ref, segment, income, total_spend, age, education, marital_status)
       VALUES ?`,
      [memberRows]
    );
  }
  return jobId;
}

router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, source_name, row_count, k, created_at FROM segment_jobs WHERE user_id = ? ORDER BY created_at DESC',
      [req.session.userId]
    );
    res.json(rows);
  } catch (err) {
    console.error('segments list error:', err);
    res.status(500).json({ error: '세그먼트 목록을 불러오지 못했습니다.' });
  }
});

router.post('/sample', async (req, res) => {
  try {
    const k = Math.min(8, Math.max(2, parseInt(req.body?.k, 10) || 5));
    const csvText = fs.readFileSync(SAMPLE_CSV_PATH, 'utf-8');
    const parsed = parseCSV(csvText);
    const result = runSegmentation(parsed, k);
    const jobId = await persistJob(req.session.userId, '샘플 데이터셋 (customer_personality.csv)', result);
    res.status(201).json({ id: jobId, ...result, members: undefined });
  } catch (err) {
    console.error('segments sample error:', err);
    res.status(400).json({ error: err.message || '세그멘테이션 처리 중 오류가 발생했습니다.' });
  }
});

router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '업로드할 CSV 파일을 선택해주세요.' });
    const k = Math.min(8, Math.max(2, parseInt(req.body?.k, 10) || 5));
    const csvText = req.file.buffer.toString('utf-8');
    const parsed = parseCSV(csvText);
    const result = runSegmentation(parsed, k);
    const jobId = await persistJob(req.session.userId, req.file.originalname, result);
    res.status(201).json({ id: jobId, ...result, members: undefined });
  } catch (err) {
    console.error('segments upload error:', err);
    res.status(400).json({ error: err.message || '세그멘테이션 처리 중 오류가 발생했습니다.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const [jobRows] = await pool.query(
      'SELECT * FROM segment_jobs WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!jobRows.length) return res.status(404).json({ error: '세그먼트 결과를 찾을 수 없습니다.' });
    const job = jobRows[0];

    const segmentFilter = req.query.segment !== undefined ? parseInt(req.query.segment, 10) : null;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = 20;
    const offset = (page - 1) * pageSize;

    const params = [req.params.id];
    let where = 'job_id = ?';
    if (segmentFilter !== null && !Number.isNaN(segmentFilter)) {
      where += ' AND segment = ?';
      params.push(segmentFilter);
    }

    const [memberRows] = await pool.query(
      `SELECT customer_ref, segment, income, total_spend, age, education, marital_status
       FROM segment_members WHERE ${where} ORDER BY id ASC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM segment_members WHERE ${where}`,
      params
    );

    res.json({
      id: job.id,
      sourceName: job.source_name,
      rowCount: job.row_count,
      k: job.k,
      inertia: job.inertia,
      elbow: typeof job.elbow === 'string' ? JSON.parse(job.elbow) : job.elbow,
      profiles: typeof job.profiles === 'string' ? JSON.parse(job.profiles) : job.profiles,
      createdAt: job.created_at,
      members: memberRows,
      page, pageSize, total,
    });
  } catch (err) {
    console.error('segments detail error:', err);
    res.status(500).json({ error: '세그먼트 상세 정보를 불러오지 못했습니다.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM segment_jobs WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!result.affectedRows) return res.status(404).json({ error: '세그먼트 결과를 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('segments delete error:', err);
    res.status(500).json({ error: '세그먼트 삭제 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
