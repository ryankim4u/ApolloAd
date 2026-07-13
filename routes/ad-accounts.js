const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');
const { getConnector } = require('../lib/connectors');
const { syncAccount } = require('../lib/adSync');

const router = express.Router();
router.use(requireAuth);

const CHANNEL_FIELDS = {
  naver: ['customerId', 'apiKey', 'secretKey'],
  meta: ['adAccountId', 'accessToken'],
  google: ['customerId', 'developerToken', 'refreshToken'],
};

function maskAccount(row) {
  const creds = typeof row.credentials === 'string' ? JSON.parse(row.credentials) : row.credentials;
  const masked = {};
  Object.entries(creds || {}).forEach(([key, value]) => {
    const str = String(value);
    masked[key] = str.length > 4 ? str.slice(0, 4) + '****' : '****';
  });
  return {
    id: row.id,
    channel: row.channel,
    name: row.name,
    status: row.status,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    credentials: masked,
  };
}

router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM ad_accounts WHERE user_id = ? ORDER BY created_at DESC',
      [req.session.userId]
    );
    res.json(rows.map(maskAccount));
  } catch (err) {
    console.error('ad-accounts list error:', err);
    res.status(500).json({ error: '연동 계정 목록을 불러오지 못했습니다.' });
  }
});

router.post('/', async (req, res) => {
  const { channel, name, credentials } = req.body || {};
  if (!channel || !name || !credentials) {
    return res.status(400).json({ error: '채널, 이름, 인증정보를 모두 입력해주세요.' });
  }
  const requiredFields = CHANNEL_FIELDS[channel];
  if (!requiredFields) {
    return res.status(400).json({ error: `지원하지 않는 채널입니다: ${channel}` });
  }
  const missing = requiredFields.filter((f) => !credentials[f]);
  if (missing.length) {
    return res.status(400).json({ error: `다음 항목이 필요합니다: ${missing.join(', ')}` });
  }

  try {
    const connector = getConnector(channel);
    await connector.testConnection(credentials); // 실제 API 호출로 자격증명 검증

    const [result] = await pool.query(
      'INSERT INTO ad_accounts (user_id, channel, name, credentials, status) VALUES (?, ?, ?, ?, "active")',
      [req.session.userId, channel, name, JSON.stringify(credentials)]
    );
    res.status(201).json({ id: result.insertId, ok: true });
  } catch (err) {
    console.error('ad-accounts create error:', err);
    res.status(400).json({ error: err.message || '연동 계정 생성 중 오류가 발생했습니다.' });
  }
});

router.post('/:id/sync', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM ad_accounts WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!rows.length) return res.status(404).json({ error: '연동 계정을 찾을 수 없습니다.' });

    const { since, until } = req.body || {};
    const result = await syncAccount(rows[0], { since, until });
    if (!result.ok) return res.status(502).json({ error: result.error });
    res.json({ ok: true, rows: result.rows });
  } catch (err) {
    console.error('ad-accounts sync error:', err);
    res.status(500).json({ error: '동기화 중 오류가 발생했습니다.' });
  }
});

router.get('/:id/logs', async (req, res) => {
  try {
    const [accountRows] = await pool.query(
      'SELECT id FROM ad_accounts WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!accountRows.length) return res.status(404).json({ error: '연동 계정을 찾을 수 없습니다.' });

    const [logs] = await pool.query(
      'SELECT id, started_at, finished_at, status, rows_upserted, error_message FROM ad_sync_logs WHERE account_id = ? ORDER BY started_at DESC LIMIT 20',
      [req.params.id]
    );
    res.json(logs);
  } catch (err) {
    console.error('ad-accounts logs error:', err);
    res.status(500).json({ error: '동기화 이력을 불러오지 못했습니다.' });
  }
});

router.get('/:id/metrics', async (req, res) => {
  try {
    const [accountRows] = await pool.query(
      'SELECT id FROM ad_accounts WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!accountRows.length) return res.status(404).json({ error: '연동 계정을 찾을 수 없습니다.' });

    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const since = new Date();
    since.setDate(since.getDate() - days + 1);
    const sinceStr = since.toISOString().slice(0, 10);

    const [rows] = await pool.query(
      `SELECT external_campaign_id, external_campaign_name,
         SUM(impressions) AS impressions, SUM(clicks) AS clicks, SUM(cost) AS cost,
         SUM(conversions) AS conversions, SUM(conversion_value) AS conversion_value
       FROM ad_raw_metrics
       WHERE account_id = ? AND metric_date >= ?
       GROUP BY external_campaign_id, external_campaign_name
       ORDER BY cost DESC`,
      [req.params.id, sinceStr]
    );
    res.json(rows.map((r) => ({
      ...r,
      cpc: r.clicks ? Math.round(r.cost / r.clicks) : null,
      ctr: r.impressions ? Number((r.clicks / r.impressions * 100).toFixed(2)) : null,
    })));
  } catch (err) {
    console.error('ad-accounts metrics error:', err);
    res.status(500).json({ error: '성과 데이터를 불러오지 못했습니다.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM ad_accounts WHERE id = ? AND user_id = ?',
      [req.params.id, req.session.userId]
    );
    if (!result.affectedRows) return res.status(404).json({ error: '연동 계정을 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('ad-accounts delete error:', err);
    res.status(500).json({ error: '연동 계정 삭제 중 오류가 발생했습니다.' });
  }
});

module.exports = router;
