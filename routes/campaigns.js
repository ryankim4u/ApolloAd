const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();
router.use(requireAuth);

const MIN_PLATFORM_BUDGET = 5000;

const JSON_FIELDS = new Set([
  'platforms', 'creatives', 'retarget', 'gender',
  'regions', 'interests', 'ages', 'devices', 'platform_budgets',
]);

const FIELD_MAP = {
  name: 'name',
  adTitle: 'ad_title',
  adDescription: 'ad_description',
  landingUrl: 'landing_url',
  platforms: 'platforms',
  creatives: 'creatives',
  goal: 'goal',
  retarget: 'retarget',
  gender: 'gender',
  regions: 'regions',
  interests: 'interests',
  ages: 'ages',
  ageMin: 'age_min',
  ageMax: 'age_max',
  devices: 'devices',
  startDate: 'start_date',
  endDate: 'end_date',
  platformBudgets: 'platform_budgets',
  paymentCardId: 'payment_card_id',
  currentStep: 'current_step',
};

const DEFAULT_INTERESTS = [
  '사이클링(스포츠)', '자전거(치장)', '산악자전거(자전거)', '자전거 여행',
  '도로 자전거 경기(사이클링)', '트레일 러닝(달리기)', '달리기(스포츠)',
  '장거리 달리기(달리기)', '운동(피트니스)', '철인 3종 경기',
];

function parseJsonFields(row) {
  const parsed = { ...row };
  JSON_FIELDS.forEach((field) => {
    if (typeof parsed[field] === 'string') {
      try { parsed[field] = JSON.parse(parsed[field]); } catch (e) { /* leave as-is */ }
    }
  });
  return parsed;
}

router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, status, current_step, updated_at FROM campaigns WHERE user_id = ? ORDER BY updated_at DESC',
      [req.session.userId]
    );
    res.json(rows);
  } catch (err) {
    console.error('campaign list error:', err);
    res.status(500).json({ error: '캠페인 목록을 불러오지 못했습니다.' });
  }
});

router.post('/', async (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) {
    return res.status(400).json({ error: '캠페인 이름을 입력해주세요.' });
  }

  // 광고 시작일은 최소 내일부터 선택 가능하도록 기본값도 맞춰 생성합니다.
  const startObj = new Date();
  startObj.setDate(startObj.getDate() + 1);
  const start = startObj.toISOString().slice(0, 10);
  const endObj = new Date(startObj);
  endObj.setDate(endObj.getDate() + 6);
  const end = endObj.toISOString().slice(0, 10);

  try {
    const [result] = await pool.query(
      `INSERT INTO campaigns
        (user_id, name, status, current_step, ad_title, ad_description, landing_url,
         platforms, creatives, goal, retarget, gender, regions, interests, ages,
         age_min, age_max, devices, start_date, end_date, platform_budgets)
       VALUES (?, ?, 'draft', 1, '', '', '', ?, ?, 'traffic', ?, ?, ?, ?, ?, 26, 58, ?, ?, ?, ?)`,
      [
        req.session.userId, name.trim(),
        JSON.stringify(['instagram']), JSON.stringify([]),
        JSON.stringify({ visitors: true, lookalike: true, interestGroups: true }),
        JSON.stringify({ male: true, female: true }),
        JSON.stringify(['대한민국']),
        JSON.stringify(DEFAULT_INTERESTS),
        JSON.stringify({ '18-24': false, '25-34': true, '35-44': true, '45-54': true, '55-99': false }),
        JSON.stringify({ desktop: false, mobile: true }),
        start, end,
        JSON.stringify({ instagram: 50000 }),
      ]
    );
    const [rows] = await pool.query('SELECT * FROM campaigns WHERE id = ?', [result.insertId]);
    res.status(201).json(parseJsonFields(rows[0]));
  } catch (err) {
    console.error('campaign create error:', err);
    res.status(500).json({ error: '캠페인 생성 중 오류가 발생했습니다.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM campaigns WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!rows.length) return res.status(404).json({ error: '캠페인을 찾을 수 없습니다.' });
    res.json(parseJsonFields(rows[0]));
  } catch (err) {
    console.error('campaign fetch error:', err);
    res.status(500).json({ error: '캠페인 정보를 불러오지 못했습니다.' });
  }
});

router.put('/:id', async (req, res) => {
  const updates = [];
  const values = [];
  for (const [clientKey, value] of Object.entries(req.body || {})) {
    const dbKey = FIELD_MAP[clientKey];
    if (!dbKey) continue;
    updates.push(`${dbKey} = ?`);
    values.push(JSON_FIELDS.has(dbKey) ? JSON.stringify(value) : value);
  }
  if (!updates.length) {
    return res.status(400).json({ error: '수정할 필드가 없습니다.' });
  }
  values.push(req.params.id, req.session.userId);

  try {
    const [result] = await pool.query(
      `UPDATE campaigns SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
      values
    );
    if (!result.affectedRows) return res.status(404).json({ error: '캠페인을 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('campaign update error:', err);
    res.status(500).json({ error: '캠페인 저장 중 오류가 발생했습니다.' });
  }
});

router.post('/:id/submit', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT ad_title, platforms, platform_budgets FROM campaigns WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!rows.length) return res.status(404).json({ error: '캠페인을 찾을 수 없습니다.' });
    const campaign = parseJsonFields(rows[0]);
    if (!campaign.ad_title || !campaign.ad_title.trim()) {
      return res.status(400).json({ error: '광고 제목을 입력해주세요.' });
    }
    if (!Array.isArray(campaign.platforms) || !campaign.platforms.length) {
      return res.status(400).json({ error: '광고를 게재할 플랫폼을 선택해주세요.' });
    }
    const budgets = campaign.platform_budgets || {};
    const underMinPlatform = campaign.platforms.find((id) => (budgets[id] || 0) < MIN_PLATFORM_BUDGET);
    if (underMinPlatform) {
      return res.status(400).json({ error: `각 채널별 광고비는 최소 ${MIN_PLATFORM_BUDGET.toLocaleString('ko-KR')}원/일 이상이어야 합니다.` });
    }
    await pool.query(
      "UPDATE campaigns SET status = 'pending_review' WHERE id = ? AND user_id = ?",
      [req.params.id, req.session.userId]
    );
    res.json({ ok: true, status: 'pending_review' });
  } catch (err) {
    console.error('campaign submit error:', err);
    res.status(500).json({ error: '캠페인 제출 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
