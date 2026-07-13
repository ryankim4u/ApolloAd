const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db');

const router = express.Router();

const STRONG_PASSWORD = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/;

router.post('/signup', async (req, res) => {
  const { email, password, name, company, phone } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: '이메일과 비밀번호는 필수입니다.' });
  }
  if (!STRONG_PASSWORD.test(password)) {
    return res.status(400).json({ error: '비밀번호는 영문, 숫자, 특수문자를 포함해 12자 이상이어야 합니다.' });
  }

  try {
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length) {
      return res.status(409).json({ error: '이미 가입된 이메일입니다.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const displayName = name || email.split('@')[0];
    const [result] = await pool.query(
      'INSERT INTO users (email, password_hash, name, company, phone) VALUES (?, ?, ?, ?, ?)',
      [email, passwordHash, displayName, company || null, phone || null]
    );

    req.session.userId = result.insertId;
    req.session.userName = displayName;
    res.status(201).json({ id: result.insertId, name: displayName, email });
  } catch (err) {
    console.error('signup error:', err);
    res.status(500).json({ error: '회원가입 처리 중 오류가 발생했습니다.' });
  }
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: '이메일과 비밀번호를 입력해주세요.' });
  }

  try {
    const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
    if (!rows.length) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }

    const user = rows[0];
    const matches = await bcrypt.compare(password, user.password_hash);
    if (!matches) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }

    req.session.userId = user.id;
    req.session.userName = user.name;
    res.json({ id: user.id, name: user.name, email: user.email });
  } catch (err) {
    console.error('login error:', err);
    res.status(500).json({ error: '로그인 처리 중 오류가 발생했습니다.' });
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('apollo_ad_sid');
    res.json({ ok: true });
  });
});

router.get('/me', (req, res) => {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: '로그인이 필요합니다.' });
  }
  res.json({ id: req.session.userId, name: req.session.userName });
});

module.exports = router;
