const pool = require('../db');
const { getConnector } = require('./connectors');

function parseCredentials(raw) {
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}

function todayISO() { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * 계정 하나를 동기화합니다: 커넥터에서 데이터를 가져와 ad_raw_metrics에 배치 upsert.
 * 최근 7일치를 매번 다시 가져와 집계 보정(late conversion 등)을 반영합니다.
 * @param {object} account
 * @param {{since?:string, until?:string}} [dateRange] 수동 동기화 시 특정 기간을 지정하고 싶을 때 사용 (진단용)
 */
async function syncAccount(account, dateRange = {}) {
  const connector = getConnector(account.channel);
  const [logResult] = await pool.query(
    'INSERT INTO ad_sync_logs (account_id, status) VALUES (?, "running")',
    [account.id]
  );
  const logId = logResult.insertId;

  try {
    const credentials = parseCredentials(account.credentials);
    const since = dateRange.since || daysAgoISO(7);
    const until = dateRange.until || todayISO();

    const records = await connector.fetchMetrics({ credentials, since, until });

    const rows = records
      .filter((r) => r.date)
      .map((r) => [
        account.id, r.channel,
        r.externalCampaignId, r.externalCampaignName || null,
        r.externalAdgroupId || '', r.externalAdgroupName || null,
        r.date,
        r.impressions || 0, r.clicks || 0, r.cost || 0,
        r.conversions || 0, r.conversionValue || 0, r.currency || 'KRW',
      ]);

    if (rows.length) {
      await pool.query(
        `INSERT INTO ad_raw_metrics
          (account_id, channel, external_campaign_id, external_campaign_name,
           external_adgroup_id, external_adgroup_name, metric_date,
           impressions, clicks, cost, conversions, conversion_value, currency)
         VALUES ?
         ON DUPLICATE KEY UPDATE
           external_campaign_name = VALUES(external_campaign_name),
           external_adgroup_name = VALUES(external_adgroup_name),
           impressions = VALUES(impressions),
           clicks = VALUES(clicks),
           cost = VALUES(cost),
           conversions = VALUES(conversions),
           conversion_value = VALUES(conversion_value),
           synced_at = CURRENT_TIMESTAMP`,
        [rows]
      );
    }

    await pool.query(
      'UPDATE ad_sync_logs SET status = "success", finished_at = CURRENT_TIMESTAMP, rows_upserted = ? WHERE id = ?',
      [rows.length, logId]
    );
    await pool.query(
      'UPDATE ad_accounts SET status = "active", last_synced_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?',
      [account.id]
    );
    return { ok: true, rows: rows.length };
  } catch (err) {
    const message = String(err.message || err).slice(0, 1000);
    await pool.query(
      'UPDATE ad_sync_logs SET status = "failed", finished_at = CURRENT_TIMESTAMP, error_message = ? WHERE id = ?',
      [message, logId]
    );
    await pool.query(
      'UPDATE ad_accounts SET status = "error", last_error = ? WHERE id = ?',
      [message, account.id]
    );
    return { ok: false, error: message };
  }
}

/** 스케줄러가 매 시간 호출하는 진입점: paused가 아닌 모든 계정을 순차 동기화 */
async function syncAllAccounts() {
  const [accounts] = await pool.query("SELECT * FROM ad_accounts WHERE status != 'paused'");
  const results = [];
  for (const account of accounts) {
    const result = await syncAccount(account);
    results.push({ accountId: account.id, channel: account.channel, ...result });
  }
  return results;
}

module.exports = { syncAccount, syncAllAccounts };
