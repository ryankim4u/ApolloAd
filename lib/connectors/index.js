// 채널별 커넥터 레지스트리. 모든 커넥터는 동일한 인터페이스를 구현합니다:
//   { channel: string, testConnection(credentials), fetchMetrics({credentials, since, until}) }
// fetchMetrics()는 채널에 상관없이 항상 아래의 정규화된(normalized) 레코드 배열을 반환해야 합니다:
//   { channel, externalCampaignId, externalCampaignName, externalAdgroupId, externalAdgroupName,
//     date, impressions, clicks, cost, conversions, conversionValue, currency }
// 새 채널을 추가하려면 이 인터페이스를 구현하는 파일을 만들고 아래 registry에 등록하기만 하면 됩니다.
const naver = require('./naver');
const meta = require('./meta');
const google = require('./google');

const registry = { naver, meta, google };

function getConnector(channel) {
  const connector = registry[channel];
  if (!connector) throw new Error(`알 수 없는 채널입니다: ${channel}`);
  return connector;
}

module.exports = { registry, getConnector };
