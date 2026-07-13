// 고객 세그멘테이션 엔진 - Python/scikit-learn 노트북(K-Means + StandardScaler + LabelEncoder)을
// 순수 JavaScript로 그대로 이식한 버전입니다. 외부 ML 런타임(Python) 없이 Node.js 서버 안에서 동작합니다.
//
// 원본 노트북 대비 수정한 부분 (의도적인 개선):
// 1) 원본은 StandardScaler로 스케일링한 데이터를 만들어놓고 실제 KMeans 학습에는 스케일링 전
//    원본 데이터(df)를 사용하는 실수가 있었습니다. 여기서는 실제로 표준화된 데이터로 학습합니다.
// 2) 원본은 의미 없는 'ID' 컬럼까지 클러스터링 피처에 포함시켰습니다. 여기서는 ID를 피처에서 제외합니다.
// 3) 원본은 클러스터를 숫자(0~4)로만 남겨두고 비즈니스 라벨을 붙이지 않았습니다. 여기서는 세그먼트별
//    평균 소득/지출/구매 패턴을 바탕으로 규칙 기반 라벨(예: "핵심 VIP 고객")을 자동 생성합니다.

const REQUIRED_COLUMNS = [
  'Income', 'Kidhome', 'Teenhome', 'Recency',
  'MntWines', 'MntFruits', 'MntMeatProducts', 'MntFishProducts', 'MntSweetProducts', 'MntGoldProds',
  'NumDealsPurchases', 'NumWebPurchases', 'NumCatalogPurchases', 'NumStorePurchases', 'NumWebVisitsMonth',
];

function parseCSV(text) {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
  const headers = lines[0].split(',').map((h) => h.trim());
  const rows = lines.slice(1).filter(Boolean).map((line) => {
    const cells = line.split(',');
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (cells[i] ?? '').trim(); });
    return obj;
  });
  return { headers, rows };
}

function validateColumns(headers) {
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length) {
    throw new Error(`CSV에 필요한 컬럼이 없습니다: ${missing.join(', ')}`);
  }
}

function toNumber(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function labelEncode(values) {
  const uniq = Array.from(new Set(values)).sort();
  const map = new Map(uniq.map((v, i) => [v, i]));
  return { encoded: values.map((v) => map.get(v)), classes: uniq };
}

function standardize(matrix) {
  const n = matrix.length;
  const d = matrix[0].length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const row of matrix) for (let j = 0; j < d; j++) mean[j] += row[j];
  for (let j = 0; j < d; j++) mean[j] /= n;
  for (const row of matrix) for (let j = 0; j < d; j++) std[j] += (row[j] - mean[j]) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] / n) || 1;
  return {
    scaled: matrix.map((row) => row.map((v, j) => (v - mean[j]) / std[j])),
    mean, std,
  };
}

function euclideanDistSq(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return s;
}

// mulberry32 - 결정론적(seedable) 의사난수 생성기. sklearn의 random_state와 같은 역할.
function makeRng(seed) {
  let s = seed >>> 0;
  return function () {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function kmeansPlusPlusInit(data, k, rng) {
  const centroids = [data[Math.floor(rng() * data.length)]];
  while (centroids.length < k) {
    const dists = data.map((p) => Math.min(...centroids.map((c) => euclideanDistSq(p, c))));
    const sum = dists.reduce((a, b) => a + b, 0);
    let r = rng() * sum;
    let idx = 0;
    for (; idx < dists.length; idx++) { r -= dists[idx]; if (r <= 0) break; }
    centroids.push(data[Math.min(idx, data.length - 1)]);
  }
  return centroids;
}

function kmeans(data, k, { maxIter = 500, seed = 22 } = {}) {
  const rng = makeRng(seed);
  let centroids = kmeansPlusPlusInit(data, k, rng);
  let assignments = new Array(data.length).fill(-1);

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;
    for (let i = 0; i < data.length; i++) {
      let best = 0, bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const dist = euclideanDistSq(data[i], centroids[c]);
        if (dist < bestDist) { bestDist = dist; best = c; }
      }
      if (assignments[i] !== best) { assignments[i] = best; changed = true; }
    }

    const dims = data[0].length;
    const sums = Array.from({ length: k }, () => new Array(dims).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < data.length; i++) {
      counts[assignments[i]]++;
      for (let j = 0; j < dims; j++) sums[assignments[i]][j] += data[i][j];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      centroids[c] = sums[c].map((v) => v / counts[c]);
    }
    if (!changed && iter > 0) break;
  }

  let inertia = 0;
  for (let i = 0; i < data.length; i++) inertia += euclideanDistSq(data[i], centroids[assignments[i]]);
  return { assignments, centroids, inertia };
}

function computeElbow(scaledData, maxK = 10) {
  const points = [];
  for (let k = 1; k <= maxK; k++) {
    const { inertia } = kmeans(scaledData, k, { maxIter: 100 });
    points.push({ k, inertia: Math.round(inertia) });
  }
  return points;
}

const SPEND_COLUMNS = ['MntWines', 'MntFruits', 'MntMeatProducts', 'MntFishProducts', 'MntSweetProducts', 'MntGoldProds'];

// 세그먼트끼리 상대 순위를 매겨 라벨을 붙입니다. (전역 평균과의 단순 비교는 세그먼트가
// 여러 개 "평균 이상"에 몰릴 경우 같은 라벨이 중복되는 문제가 있어, 세그먼트 간 순위 기반으로 변경)
function assignSegmentLabels(profiles) {
  const active = profiles.filter((p) => p.size > 0);
  if (!active.length) return profiles;

  const rankOf = (key, desc = true) => {
    const sorted = [...active].sort((a, b) => (desc ? b[key] - a[key] : a[key] - b[key]));
    const rank = new Map();
    sorted.forEach((p, i) => rank.set(p.segment, i));
    return rank;
  };

  const spendRank = rankOf('avgTotalSpend');
  const incomeRank = rankOf('avgIncome');
  const recencyRank = rankOf('avgRecency'); // 0등 = 가장 오래 발길이 끊긴 세그먼트
  const dealsRank = rankOf('avgDeals');

  active.forEach((p) => {
    const sr = spendRank.get(p.segment);
    const ir = incomeRank.get(p.segment);
    const rr = recencyRank.get(p.segment);
    const dr = dealsRank.get(p.segment);

    if (sr === 0) p.label = '핵심 VIP 고객';
    else if (ir === 0 && sr > 1) p.label = '잠재 고소득 고객';
    else if (sr === 1) p.label = '우수 고객';
    else if (rr === 0) p.label = '이탈 위험 고객';
    else if (dr === 0) p.label = '할인 민감 고객';
    else p.label = '일반 고객';
  });
  return profiles;
}

/**
 * @param {{headers:string[], rows:object[]}} parsed
 * @param {number} k
 */
function runSegmentation(parsed, k) {
  validateColumns(parsed.headers);

  // 1) 결측치(Income) 제거 - 원본 노트북과 동일
  const cleanRows = parsed.rows.filter((r) => toNumber(r.Income) !== null);
  if (cleanRows.length < k * 2) {
    throw new Error('유효한 데이터 행이 너무 적습니다. (Income 값이 비어있는 행이 많습니다)');
  }

  // 2) Dt_Customer 파싱 (day/month/year), Year_Birth -> 나이
  const hasDt = parsed.headers.includes('Dt_Customer');
  const dtParts = cleanRows.map((r) => {
    if (!hasDt || !r.Dt_Customer) return { day: 1, month: 1, year: 2013 };
    const [day, month, year] = r.Dt_Customer.split('-').map((v) => parseInt(v, 10));
    return { day: day || 1, month: month || 1, year: year || 2013 };
  });

  // 3) 범주형 라벨 인코딩 (Education, Marital_Status)
  const educationEncoded = parsed.headers.includes('Education')
    ? labelEncode(cleanRows.map((r) => r.Education)).encoded
    : cleanRows.map(() => 0);
  const maritalEncoded = parsed.headers.includes('Marital_Status')
    ? labelEncode(cleanRows.map((r) => r.Marital_Status)).encoded
    : cleanRows.map(() => 0);

  // 4) 피처 매트릭스 구성 (ID는 의도적으로 제외 - 원본 노트북의 버그 수정)
  const featureMatrix = cleanRows.map((r, i) => {
    const spend = SPEND_COLUMNS.reduce((s, col) => s + (toNumber(r[col]) || 0), 0);
    return [
      toNumber(r.Year_Birth) || 1970,
      educationEncoded[i],
      maritalEncoded[i],
      toNumber(r.Income) || 0,
      toNumber(r.Kidhome) || 0,
      toNumber(r.Teenhome) || 0,
      toNumber(r.Recency) || 0,
      ...SPEND_COLUMNS.map((col) => toNumber(r[col]) || 0),
      toNumber(r.NumDealsPurchases) || 0,
      toNumber(r.NumWebPurchases) || 0,
      toNumber(r.NumCatalogPurchases) || 0,
      toNumber(r.NumStorePurchases) || 0,
      toNumber(r.NumWebVisitsMonth) || 0,
      toNumber(r.AcceptedCmp3) || 0,
      toNumber(r.AcceptedCmp4) || 0,
      toNumber(r.AcceptedCmp5) || 0,
      toNumber(r.AcceptedCmp1) || 0,
      toNumber(r.AcceptedCmp2) || 0,
      toNumber(r.Response) || 0,
      dtParts[i].day, dtParts[i].month, dtParts[i].year,
      spend,
    ];
  });

  // 5) 표준화 (StandardScaler)
  const { scaled } = standardize(featureMatrix);

  // 6) 엘보우 방법 (k=1..10)
  const elbow = computeElbow(scaled, Math.min(10, cleanRows.length - 1));

  // 7) 최종 K-Means 클러스터링
  const { assignments, inertia } = kmeans(scaled, k, { maxIter: 500, seed: 22 });

  // 8) 세그먼트별 프로파일 집계
  const totalSpendArr = featureMatrix.map((row) => row[row.length - 1]);

  const profiles = [];
  for (let seg = 0; seg < k; seg++) {
    const idxs = assignments.map((a, i) => (a === seg ? i : -1)).filter((i) => i !== -1);
    if (!idxs.length) {
      profiles.push({ segment: seg, size: 0, share: 0, label: '데이터 없음' });
      continue;
    }
    const profile = {
      segment: seg,
      size: idxs.length,
      share: Number((idxs.length / cleanRows.length * 100).toFixed(1)),
      avgIncome: Math.round(average(idxs.map((i) => toNumber(cleanRows[i].Income) || 0))),
      avgTotalSpend: Math.round(average(idxs.map((i) => totalSpendArr[i]))),
      avgRecency: Math.round(average(idxs.map((i) => toNumber(cleanRows[i].Recency) || 0))),
      avgDeals: Number(average(idxs.map((i) => toNumber(cleanRows[i].NumDealsPurchases) || 0)).toFixed(1)),
      avgWebVisits: Number(average(idxs.map((i) => toNumber(cleanRows[i].NumWebVisitsMonth) || 0)).toFixed(1)),
      avgAge: Math.round(2026 - average(idxs.map((i) => toNumber(cleanRows[i].Year_Birth) || 1970))),
    };
    profiles.push(profile);
  }
  assignSegmentLabels(profiles);
  profiles.sort((a, b) => b.avgTotalSpend - a.avgTotalSpend);

  const members = cleanRows.map((r, i) => ({
    customerId: r.ID || String(i + 1),
    segment: assignments[i],
    income: Math.round(toNumber(r.Income) || 0),
    totalSpend: Math.round(totalSpendArr[i]),
    age: 2026 - (toNumber(r.Year_Birth) || 1970),
    education: r.Education || '-',
    maritalStatus: r.Marital_Status || '-',
  }));

  return {
    rowCount: cleanRows.length,
    k,
    inertia: Math.round(inertia),
    elbow,
    profiles,
    members,
  };
}

function average(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

module.exports = { parseCSV, runSegmentation, REQUIRED_COLUMNS };
