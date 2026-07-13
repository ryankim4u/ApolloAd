const cron = require('node-cron');
const { syncAllAccounts } = require('./adSync');

let running = false;

async function runSyncTick() {
  if (running) {
    console.log('[scheduler] 이전 동기화가 아직 진행 중이라 이번 실행은 건너뜁니다.');
    return;
  }
  running = true;
  const startedAt = new Date().toISOString();
  try {
    const results = await syncAllAccounts();
    const ok = results.filter((r) => r.ok).length;
    const failed = results.length - ok;
    console.log(`[scheduler] ${startedAt} 동기화 완료 - 계정 ${results.length}개 (성공 ${ok}, 실패 ${failed})`);
  } catch (err) {
    console.error('[scheduler] 동기화 중 예기치 못한 오류:', err);
  } finally {
    running = false;
  }
}

function startScheduler() {
  // 매시 정각 실행 (분 0, 매시간)
  cron.schedule('0 * * * *', runSyncTick);
  console.log('[scheduler] 광고 데이터 동기화 스케줄 등록됨 (매시 정각)');
}

module.exports = { startScheduler, runSyncTick };
