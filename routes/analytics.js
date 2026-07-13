const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');
const { ensureSeeded } = require('../lib/seedAnalytics');

const router = express.Router();
router.use(requireAuth);

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };

function sinceDateStr(days) {
  const d = new Date();
  d.setDate(d.getDate() - days + 1);
  return d.toISOString().slice(0, 10);
}

function withRates(row) {
  const spend = Number(row.spend) || 0;
  const impressions = Number(row.impressions) || 0;
  const clicks = Number(row.clicks) || 0;
  return {
    ...row,
    spend, impressions, clicks,
    cpc: clicks ? Math.round(spend / clicks) : null,
    ctr: impressions ? Number((clicks / impressions * 100).toFixed(2)) : null,
    cpm: impressions ? Math.round(spend / impressions * 1000) : null,
  };
}

function summarize(rows) {
  const spend = rows.reduce((s, r) => s + Number(r.spend), 0);
  const impressions = rows.reduce((s, r) => s + Number(r.impressions), 0);
  const clicks = rows.reduce((s, r) => s + Number(r.clicks), 0);
  return withRates({ spend, impressions, clicks });
}

function bucketize(rows, bucketDays) {
  if (!rows.length) return [];
  const start = new Date(rows[0].date);
  const buckets = new Map();
  rows.forEach((r) => {
    const d = new Date(r.date);
    const offset = Math.floor((d - start) / 86400000);
    const bucketIndex = Math.floor(offset / bucketDays);
    const bucketStart = new Date(start);
    bucketStart.setDate(bucketStart.getDate() + bucketIndex * bucketDays);
    const key = bucketStart.toISOString().slice(0, 10);
    buckets.set(key, (buckets.get(key) || 0) + Number(r.clicks));
  });
  return Array.from(buckets.entries()).map(([date, clicks]) => ({ date, clicks }));
}

router.get('/campaigns', async (req, res) => {
  try {
    await ensureSeeded(pool, req.session.userId);
    const days = RANGE_DAYS[req.query.range] || 30;
    const since = sinceDateStr(days);

    const [campaignRows] = await pool.query(
      `SELECT c.id, c.name, c.status,
         COALESCE(SUM(m.spend),0) AS spend,
         COALESCE(SUM(m.impressions),0) AS impressions,
         COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_campaigns c
       LEFT JOIN perf_ad_sets s ON s.campaign_id = c.id
       LEFT JOIN perf_creatives cr ON cr.ad_set_id = s.id
       LEFT JOIN perf_metrics m ON m.creative_id = cr.id AND m.metric_date >= ?
       WHERE c.user_id = ?
       GROUP BY c.id, c.name, c.status
       ORDER BY spend DESC`,
      [since, req.session.userId]
    );

    const [adSetRows] = await pool.query(
      `SELECT s.id, s.name, s.channel, s.status,
         COALESCE(SUM(m.spend),0) AS spend,
         COALESCE(SUM(m.impressions),0) AS impressions,
         COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_ad_sets s
       JOIN perf_campaigns c ON c.id = s.campaign_id
       LEFT JOIN perf_creatives cr ON cr.ad_set_id = s.id
       LEFT JOIN perf_metrics m ON m.creative_id = cr.id AND m.metric_date >= ?
       WHERE c.user_id = ?
       GROUP BY s.id, s.name, s.channel, s.status
       ORDER BY spend DESC`,
      [since, req.session.userId]
    );

    res.json({
      campaigns: campaignRows.map(withRates),
      adSets: adSetRows.map(withRates),
      summary: summarize(campaignRows),
    });
  } catch (err) {
    console.error('analytics/campaigns error:', err);
    res.status(500).json({ error: '캠페인 리포트를 불러오지 못했습니다.' });
  }
});

router.get('/channels', async (req, res) => {
  try {
    await ensureSeeded(pool, req.session.userId);
    const days = RANGE_DAYS[req.query.range] || 365;
    const since = sinceDateStr(days);

    const [channelRows] = await pool.query(
      `SELECT s.channel,
         COALESCE(SUM(m.spend),0) AS spend,
         COALESCE(SUM(m.impressions),0) AS impressions,
         COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_ad_sets s
       JOIN perf_campaigns c ON c.id = s.campaign_id
       LEFT JOIN perf_creatives cr ON cr.ad_set_id = s.id
       LEFT JOIN perf_metrics m ON m.creative_id = cr.id AND m.metric_date >= ?
       WHERE c.user_id = ?
       GROUP BY s.channel`,
      [since, req.session.userId]
    );

    const [timeseriesRows] = await pool.query(
      `SELECT m.metric_date AS date, COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_metrics m
       JOIN perf_creatives cr ON cr.id = m.creative_id
       JOIN perf_ad_sets s ON s.id = cr.ad_set_id
       JOIN perf_campaigns c ON c.id = s.campaign_id
       WHERE c.user_id = ? AND m.metric_date >= ?
       GROUP BY m.metric_date
       ORDER BY m.metric_date ASC`,
      [req.session.userId, since]
    );

    const bucketDays = Math.max(1, Math.round(days / 20));

    res.json({
      channels: channelRows.map(withRates),
      summary: summarize(channelRows),
      timeseries: bucketize(timeseriesRows, bucketDays),
    });
  } catch (err) {
    console.error('analytics/channels error:', err);
    res.status(500).json({ error: '채널 리포트를 불러오지 못했습니다.' });
  }
});

router.get('/audience', async (req, res) => {
  try {
    await ensureSeeded(pool, req.session.userId);
    const days = RANGE_DAYS[req.query.range] || 30;
    const since = sinceDateStr(days);

    async function groupBy(column) {
      const [rows] = await pool.query(
        `SELECT m.${column} AS label,
           COALESCE(SUM(m.spend),0) AS spend,
           COALESCE(SUM(m.impressions),0) AS impressions,
           COALESCE(SUM(m.clicks),0) AS clicks
         FROM perf_metrics m
         JOIN perf_creatives cr ON cr.id = m.creative_id
         JOIN perf_ad_sets s ON s.id = cr.ad_set_id
         JOIN perf_campaigns c ON c.id = s.campaign_id
         WHERE c.user_id = ? AND m.metric_date >= ?
         GROUP BY m.${column}
         ORDER BY spend DESC`,
        [req.session.userId, since]
      );
      return rows.map(withRates);
    }

    const [gender, region, age] = await Promise.all([
      groupBy('gender'), groupBy('region'), groupBy('age_group'),
    ]);

    res.json({ gender, region, age, summary: summarize(gender) });
  } catch (err) {
    console.error('analytics/audience error:', err);
    res.status(500).json({ error: '오디언스 리포트를 불러오지 못했습니다.' });
  }
});

router.get('/creatives', async (req, res) => {
  try {
    await ensureSeeded(pool, req.session.userId);
    const days = RANGE_DAYS[req.query.range] || 30;
    const since = sinceDateStr(days);

    const [creativeRows] = await pool.query(
      `SELECT cr.id, cr.name, cr.status, s.channel,
         COALESCE(SUM(m.spend),0) AS spend,
         COALESCE(SUM(m.impressions),0) AS impressions,
         COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_creatives cr
       JOIN perf_ad_sets s ON s.id = cr.ad_set_id
       JOIN perf_campaigns c ON c.id = s.campaign_id
       LEFT JOIN perf_metrics m ON m.creative_id = cr.id AND m.metric_date >= ?
       WHERE c.user_id = ?
       GROUP BY cr.id, cr.name, cr.status, s.channel
       ORDER BY spend DESC`,
      [since, req.session.userId]
    );

    const [dailyRows] = await pool.query(
      `SELECT m.metric_date AS date,
         COALESCE(SUM(m.spend),0) AS spend,
         COALESCE(SUM(m.impressions),0) AS impressions,
         COALESCE(SUM(m.clicks),0) AS clicks
       FROM perf_metrics m
       JOIN perf_creatives cr ON cr.id = m.creative_id
       JOIN perf_ad_sets s ON s.id = cr.ad_set_id
       JOIN perf_campaigns c ON c.id = s.campaign_id
       WHERE c.user_id = ? AND m.metric_date >= ?
       GROUP BY m.metric_date
       ORDER BY m.metric_date ASC`,
      [req.session.userId, since]
    );

    res.json({
      creatives: creativeRows.map(withRates),
      summary: summarize(creativeRows),
      sparkline: dailyRows.map(withRates),
    });
  } catch (err) {
    console.error('analytics/creatives error:', err);
    res.status(500).json({ error: '소재 리포트를 불러오지 못했습니다.' });
  }
});

module.exports = router;
