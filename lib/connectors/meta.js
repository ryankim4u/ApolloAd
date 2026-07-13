// Meta(Facebook/Instagram) 광고 API 커넥터 - 스킵/스텁
// 실제 연동 시 Meta Marketing API (Graph API) 사용:
//   - 인증: OAuth2 (Meta 앱 등록 + 비즈니스 인증 심사 필요)
//   - 성과 조회: GET /v{version}/act_{ad_account_id}/insights
// naver.js와 동일한 인터페이스({ channel, testConnection, fetchMetrics })를 구현하면
// lib/adSync.js 오케스트레이터가 자동으로 인식합니다. normalizeRow()의 반환 스키마는
// 채널에 상관없이 ad_raw_metrics 테이블과 1:1로 맞춰야 합니다.
const CHANNEL = 'meta';

async function testConnection() {
  throw new Error('Meta 연동은 아직 지원하지 않습니다. (Meta 앱 등록 및 비즈니스 인증 필요)');
}

async function fetchMetrics() {
  throw new Error('Meta 연동은 아직 지원하지 않습니다.');
}

module.exports = { channel: CHANNEL, testConnection, fetchMetrics };
