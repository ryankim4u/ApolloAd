const CAMPAIGNS = [
  { name: '설날+세일', hasData: true },
  { name: '고빅투어2026', hasData: true },
  { name: '새해맞이 패밀리 세일', hasData: false },
  { name: '시즌 온 세일', hasData: false },
];

const AD_SET_TEMPLATES = [
  { name: 'AdSet_instagram_lookalike', channel: 'instagram' },
  { name: 'AdSet_facebook_remarketing', channel: 'facebook' },
  { name: 'AdSet_facebook', channel: 'facebook' },
  { name: 'AdSet_instagram', channel: 'instagram' },
  { name: 'AdSet_instagram_remarketing', channel: 'instagram' },
];

const REGIONS_WEIGHTED = [
  'Gyeonggi-do', 'Gyeonggi-do', 'Gyeonggi-do', 'Seoul', 'Seoul', 'Seoul',
  'Gyeongsangnam-do', 'Incheon', 'Busan', 'Daegu', 'Gyeongsangbuk-do',
  'Chungcheongnam-do', 'Gangwon-do', 'Chungcheongbuk-do', 'Daejeon', 'Gwangju', 'Jeollanam-do', 'Jeju',
];
const AGE_GROUPS_WEIGHTED = ['35-44', '35-44', '35-44', '45-54', '45-54', '45-54', '25-34', '25-34', '55-64', '18-24'];
const GENDERS_WEIGHTED = ['male', 'male', 'male', 'male', 'male', 'male', 'female', 'female', 'female', 'unknown'];

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function choice(arr) { return arr[randInt(0, arr.length - 1)]; }
function isoDaysAgo(offset) {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
}

async function ensureSeeded(pool, userId) {
  const [existing] = await pool.query('SELECT id FROM perf_campaigns WHERE user_id = ? LIMIT 1', [userId]);
  if (existing.length) return;

  for (const camp of CAMPAIGNS) {
    const [campResult] = await pool.query(
      "INSERT INTO perf_campaigns (user_id, name, status) VALUES (?, ?, 'ended')",
      [userId, camp.name]
    );
    if (!camp.hasData) continue;
    const campaignId = campResult.insertId;

    const adSetCount = randInt(4, 5);
    const metricRows = [];

    for (let i = 0; i < adSetCount; i++) {
      const template = AD_SET_TEMPLATES[i % AD_SET_TEMPLATES.length];
      const [adSetResult] = await pool.query(
        "INSERT INTO perf_ad_sets (campaign_id, name, channel, status) VALUES (?, ?, ?, 'ended')",
        [campaignId, template.name, template.channel]
      );
      const adSetId = adSetResult.insertId;

      const creativeCount = randInt(2, 3);
      for (let c = 0; c < creativeCount; c++) {
        const creativeName = 'ad_' + randInt(3780000, 3789999);
        const status = Math.random() < 0.8 ? 'paused' : 'active';
        const [creativeResult] = await pool.query(
          'INSERT INTO perf_creatives (ad_set_id, name, status) VALUES (?, ?, ?)',
          [adSetId, creativeName, status]
        );
        const creativeId = creativeResult.insertId;

        const burstCount = randInt(3, 6);
        for (let b = 0; b < burstCount; b++) {
          const startOffset = randInt(0, 358);
          const length = randInt(2, 9);
          for (let d = 0; d < length; d++) {
            const dayOffset = startOffset + d;
            if (dayOffset > 364) continue;
            const dateStr = isoDaysAgo(dayOffset);

            const rowsToday = randInt(1, 2);
            for (let r = 0; r < rowsToday; r++) {
              const impressions = randInt(50, 2000);
              const clicks = Math.max(0, Math.round(impressions * (randInt(3, 12) / 100)));
              const cpc = randInt(70, 140);
              const spend = clicks * cpc;
              metricRows.push([
                creativeId, dateStr,
                choice(GENDERS_WEIGHTED), choice(REGIONS_WEIGHTED), choice(AGE_GROUPS_WEIGHTED),
                spend, impressions, clicks,
              ]);
            }
          }
        }
      }
    }

    if (metricRows.length) {
      await pool.query(
        `INSERT INTO perf_metrics
          (creative_id, metric_date, gender, region, age_group, spend, impressions, clicks)
         VALUES ?`,
        [metricRows]
      );
    }
  }
}

module.exports = { ensureSeeded };
