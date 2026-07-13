const express = require('express');
const pool = require('../db');

const router = express.Router();

const REQUIRED_FIELDS = [
  'inquiryType', 'firstName', 'lastName', 'email',
  'phone', 'company', 'position', 'budget', 'referral', 'purpose',
];

router.post('/contact', async (req, res) => {
  const body = req.body || {};
  const missing = REQUIRED_FIELDS.filter((field) => !body[field]);
  if (missing.length) {
    return res.status(400).json({ error: '모든 필수 항목을 입력해주세요.' });
  }

  const {
    inquiryType, firstName, lastName, email,
    phone, company, position, budget, referral, purpose,
  } = body;

  try {
    const userId = req.session && req.session.userId ? req.session.userId : null;
    await pool.query(
      `INSERT INTO contact_inquiries
        (user_id, inquiry_type, first_name, last_name, email, phone, company, position, budget, referral, purpose)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, inquiryType, firstName, lastName, email, phone, company, position, budget, referral, purpose]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('contact error:', err);
    res.status(500).json({ error: '문의 접수 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
