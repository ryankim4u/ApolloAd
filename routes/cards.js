const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, issuer, last4 FROM payment_cards WHERE user_id = ? ORDER BY created_at ASC',
      [req.session.userId]
    );
    res.json(rows);
  } catch (err) {
    console.error('cards list error:', err);
    res.status(500).json({ error: '카드 목록을 불러오지 못했습니다.' });
  }
});

router.post('/', async (req, res) => {
  const { issuer, last4 } = req.body || {};
  if (!issuer || !last4 || !/^\d{4}$/.test(last4)) {
    return res.status(400).json({ error: '카드사와 카드번호 마지막 4자리를 정확히 입력해주세요.' });
  }
  try {
    const [result] = await pool.query(
      'INSERT INTO payment_cards (user_id, issuer, last4) VALUES (?, ?, ?)',
      [req.session.userId, issuer, last4]
    );
    res.status(201).json({ id: result.insertId, issuer, last4 });
  } catch (err) {
    console.error('card create error:', err);
    res.status(500).json({ error: '카드 등록 중 오류가 발생했습니다.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM payment_cards WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!result.affectedRows) return res.status(404).json({ error: '카드를 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('card delete error:', err);
    res.status(500).json({ error: '카드 삭제 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
