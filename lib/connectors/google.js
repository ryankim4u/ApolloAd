// Google Ads API 커넥터 - 스킵/스텁
// 실제 연동 시 Google Ads API 사용:
//   - 인증: OAuth2 + Developer Token (Google Ads API 액세스 신청 필요)
//   - 성과 조회: GoogleAdsService.SearchStream + GAQL (Google Ads Query Language)
// naver.js와 동일한 인터페이스({ channel, testConnection, fetchMetrics })를 구현하면
// lib/adSync.js 오케스트레이터가 자동으로 인식합니다.
const CHANNEL = 'google';

async function testConnection() {
  throw new Error('Google Ads 연동은 아직 지원하지 않습니다. (Google Ads API 개발자 토큰 신청 필요)');
}

async function fetchMetrics() {
  throw new Error('Google Ads 연동은 아직 지원하지 않습니다.');
}

module.exports = { channel: CHANNEL, testConnection, fetchMetrics };
