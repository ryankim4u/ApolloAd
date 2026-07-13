// 네이버 검색광고(Search Ad) API 커넥터
//
// 인증 방식 (공식 샘플 코드 기준, 검증 완료):
//   signature = base64( HMAC-SHA256(secretKey, `${timestamp}.${method}.${uri}`) )
//   headers: X-Timestamp, X-API-KEY, X-Customer, X-Signature
//
// 성과 데이터는 실시간 조회용 /stats 대신 /stat-reports(대용량 리포트, 비동기)를 사용합니다.
// 실제 연동 계정으로 테스트한 결과 /stats는 이 계정/라이선스에서 전부
// "지원하지 않는 기능"(code 11001) 오류를 반환했고, /stat-reports는 정상 동작을 확인했습니다.
//
// /stat-reports 원본 파일은 헤더 없는 TSV이며 공식 문서에 컬럼 정의가 없어,
// 실제 다운로드한 데이터를 분석해 아래와 같이 역산했습니다 (검증: cost>0 <=> clicks열>0
// 이 18개 샘플 행 전부에서 예외 없이 성립, impressions >= clicks도 전부 성립):
//   0:날짜 1:고객ID 2:캠페인ID 3:광고그룹ID 4:키워드ID 5:소재ID 6:비즈채널ID
//   7:매체/노출지면ID 8:디바이스(P/M) 9:노출수 10:클릭수 11:비용 12:(미확인 지표) 13:전환수
const crypto = require('crypto');

const BASE_URL = 'https://api.searchad.naver.com';
const CHANNEL = 'naver';

function sign(timestamp, method, uri, secretKey) {
  return crypto.createHmac('sha256', secretKey).update(`${timestamp}.${method}.${uri}`).digest('base64');
}

function buildHeaders(method, uri, credentials) {
  const timestamp = String(Date.now());
  return {
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Timestamp': timestamp,
    'X-API-KEY': credentials.apiKey,
    'X-Customer': String(credentials.customerId),
    'X-Signature': sign(timestamp, method, uri, credentials.secretKey),
  };
}

async function request(method, uri, credentials, { query, body } = {}) {
  if (!credentials || !credentials.customerId || !credentials.apiKey || !credentials.secretKey) {
    throw new Error('네이버 연동에는 customerId, apiKey, secretKey가 모두 필요합니다.');
  }
  const url = new URL(BASE_URL + uri);
  if (query) Object.entries(query).forEach(([k, v]) => { if (v !== undefined) url.searchParams.set(k, v); });

  const res = await fetch(url, {
    method,
    headers: buildHeaders(method, uri, credentials),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch (e) { parsed = text; }

  if (!res.ok) {
    const raw = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    throw new Error(`네이버 API 오류 (HTTP ${res.status}) [${method} ${uri}]: ${raw.slice(0, 500)}`);
  }
  return parsed;
}

// report-download 링크는 절대 URL(다른 쿼리 포함)로 오지만, 서명은 다른 엔드포인트와 동일하게
// method+path만 사용합니다 (쿼리스트링/authtoken은 서명 대상에 포함하지 않음, 실측 검증됨).
async function downloadReportFile(downloadUrl, credentials) {
  const urlObj = new URL(downloadUrl);
  const timestamp = String(Date.now());
  const headers = {
    'X-Timestamp': timestamp,
    'X-API-KEY': credentials.apiKey,
    'X-Customer': String(credentials.customerId),
    'X-Signature': sign(timestamp, 'GET', urlObj.pathname, credentials.secretKey),
  };
  const res = await fetch(downloadUrl, { headers });
  if (!res.ok) throw new Error(`리포트 다운로드 실패 (HTTP ${res.status})`);
  const buf = await res.arrayBuffer();
  return Buffer.from(buf).toString('utf-8');
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function testConnection(credentials) {
  await request('GET', '/ncc/campaigns', credentials);
  return true;
}

async function fetchCampaigns(credentials) {
  const result = await request('GET', '/ncc/campaigns', credentials);
  return Array.isArray(result) ? result : (result?.data || []);
}

async function fetchAdgroups(credentials, campaignId) {
  const result = await request('GET', '/ncc/adgroups', credentials, { query: { nccCampaignId: campaignId } });
  return Array.isArray(result) ? result : (result?.data || []);
}

/**
 * 하루치 AD 리포트를 생성 -> 폴링 -> 다운로드합니다.
 * @returns {Promise<string[]|null>} TSV 라인 배열. 그 날짜에 데이터가 없으면 null.
 */
async function fetchDailyReportLines(credentials, statDtCompact, { maxPolls = 8, pollIntervalMs = 1500 } = {}) {
  let created;
  try {
    created = await request('POST', '/stat-reports', credentials, { body: { reportTp: 'AD', statDt: statDtCompact } });
  } catch (err) {
    if (/10004/.test(err.message)) return null; // 해당 날짜에 지표 없음 (정상 케이스)
    throw err;
  }

  const jobId = created.reportJobId;
  for (let i = 0; i < maxPolls; i++) {
    await sleep(pollIntervalMs);
    const status = await request('GET', `/stat-reports/${jobId}`, credentials);
    if (status.status === 'BUILT') {
      const text = await downloadReportFile(status.downloadUrl, credentials);
      return text.trim().split('\n').filter(Boolean);
    }
    if (status.status === 'NONE' || status.status === 'ERROR') return null;
  }
  throw new Error(`리포트 생성이 시간 내에 완료되지 않았습니다. (statDt=${statDtCompact}, reportJobId=${jobId})`);
}

function toCompactDate(isoDate) { return isoDate.replace(/-/g, ''); }
function eachDateInRange(since, until) {
  const dates = [];
  const cursor = new Date(since);
  const end = new Date(until);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

/**
 * @param {{credentials:object, since:string, until:string}} params  since/until: 'YYYY-MM-DD'
 * @returns {Promise<Array>} 정규화된 성과 레코드 배열 (channel 공통 스키마)
 */
async function fetchMetrics({ credentials, since, until }) {
  const campaigns = await fetchCampaigns(credentials);
  const campaignById = new Map(campaigns.map((c) => [c.nccCampaignId, c]));

  const adgroupById = new Map();
  for (const campaign of campaigns) {
    const adgroups = await fetchAdgroups(credentials, campaign.nccCampaignId);
    adgroups.forEach((a) => adgroupById.set(a.nccAdgroupId, a));
  }

  const records = [];
  for (const date of eachDateInRange(since, until)) {
    const lines = await fetchDailyReportLines(credentials, toCompactDate(date));
    if (!lines) continue;

    // 캠페인+광고그룹 단위로 그 날의 지표를 합산 (원본은 키워드/소재 단위라 더 세분화되어 있음)
    const grouped = new Map();
    for (const line of lines) {
      const cols = line.split('\t');
      const campaignId = cols[2];
      const adgroupId = cols[3];
      const impressions = Number(cols[9]) || 0;
      const clicks = Number(cols[10]) || 0;
      const cost = Number(cols[11]) || 0;
      const conversions = Number(cols[13]) || 0;

      const key = `${campaignId}::${adgroupId}`;
      if (!grouped.has(key)) grouped.set(key, { campaignId, adgroupId, impressions: 0, clicks: 0, cost: 0, conversions: 0 });
      const g = grouped.get(key);
      g.impressions += impressions;
      g.clicks += clicks;
      g.cost += cost;
      g.conversions += conversions;
    }

    for (const g of grouped.values()) {
      const campaign = campaignById.get(g.campaignId);
      const adgroup = adgroupById.get(g.adgroupId);
      records.push({
        channel: CHANNEL,
        externalCampaignId: g.campaignId,
        externalCampaignName: campaign?.name || '',
        externalAdgroupId: g.adgroupId,
        externalAdgroupName: adgroup?.name || '',
        date,
        impressions: g.impressions,
        clicks: g.clicks,
        cost: Math.round(g.cost),
        conversions: g.conversions,
        conversionValue: 0,
        currency: 'KRW',
      });
    }
  }
  return records;
}

module.exports = {
  channel: CHANNEL, testConnection, fetchMetrics,
  _internal: { sign, buildHeaders, fetchCampaigns, fetchAdgroups, fetchDailyReportLines, downloadReportFile },
};
