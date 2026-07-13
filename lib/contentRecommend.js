// Instagram 콘텐츠 추천 엔진 - GitHub의 TF-IDF + cosine similarity 기반 추천 노트북을
// 순수 JavaScript로 이식한 버전입니다 (Python/scikit-learn 불필요).
//
// 원본 노트북 로직: TfidfVectorizer(stop_words='english')로 캡션을 벡터화 -> 문서간
// cosine_similarity 행렬 계산 -> 각 게시물마다 자기 자신을 제외한 상위 4개 유사 게시물 추천.
// 여기서는 그 로직을 그대로 포팅하고, Apollo Ad에 맞게 하나 더 추가했습니다:
// "새 콘텐츠 아이디어(캡션 초안)"를 입력하면 기존 게시물 중 가장 유사한 것들과 그 실제
// 성과(좋아요/저장/전환율 등)를 함께 보여줘 신규 콘텐츠의 예상 성과를 가늠할 수 있게 합니다.

const STOPWORDS = new Set([
  'a','about','above','after','again','against','all','am','an','and','any','are','as','at','be',
  'because','been','before','being','below','between','both','but','by','can','did','do','does',
  'doing','down','during','each','few','for','from','further','had','has','have','having','he',
  'her','here','hers','herself','him','himself','his','how','i','if','in','into','is','it','its',
  'itself','just','me','more','most','my','myself','no','nor','not','now','of','off','on','once',
  'only','or','other','our','ours','ourselves','out','over','own','s','same','she','should','so',
  'some','such','t','than','that','the','their','theirs','them','themselves','then','there','these',
  'they','this','those','through','to','too','under','until','up','very','was','we','were','what',
  'when','where','which','while','who','whom','why','will','with','you','your','yours','yourself',
  'yourselves','can','will','just','don','should','now',
]);

function tokenize(text) {
  return (text || '')
    .toLowerCase()
    .match(/[a-z0-9]{2,}/g)
    ?.filter((t) => !STOPWORDS.has(t)) || [];
}

function parseCSV(text) {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
  const headers = parseCSVLine(lines[0]);
  const rows = lines.slice(1).filter(Boolean).map((line) => {
    const cells = parseCSVLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (cells[i] ?? '').trim(); });
    return obj;
  });
  return { headers, rows };
}

// 캡션에 콤마가 포함될 수 있어 따옴표를 지원하는 간단한 CSV 파서
function parseCSVLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function toNumber(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; }

/** sklearn TfidfVectorizer(stop_words='english') 기본 동작(smooth idf, L2 정규화)을 재현 */
function buildTfidfModel(documents) {
  const tokenized = documents.map(tokenize);
  const df = new Map(); // document frequency per term
  tokenized.forEach((tokens) => {
    new Set(tokens).forEach((t) => df.set(t, (df.get(t) || 0) + 1));
  });

  const vocab = Array.from(df.keys()).sort();
  const vocabIndex = new Map(vocab.map((t, i) => [t, i]));
  const n = documents.length;

  // idf(t) = ln((1+n)/(1+df(t))) + 1  (smooth_idf=True, sklearn 기본값)
  const idf = vocab.map((t) => Math.log((1 + n) / (1 + df.get(t))) + 1);

  const vectors = tokenized.map((tokens) => {
    const tf = new Map();
    tokens.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
    const vec = new Float64Array(vocab.length);
    tf.forEach((count, term) => {
      const idx = vocabIndex.get(term);
      if (idx !== undefined) vec[idx] = count * idf[idx];
    });
    return l2Normalize(vec);
  });

  return { vocab, vocabIndex, idf, vectors };
}

function l2Normalize(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  const out = new Float64Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // 이미 L2 정규화되어 있으므로 내적이 곧 코사인 유사도
}

function vectorizeQuery(text, model) {
  const tokens = tokenize(text);
  const tf = new Map();
  tokens.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
  const vec = new Float64Array(model.vocab.length);
  tf.forEach((count, term) => {
    const idx = model.vocabIndex.get(term);
    if (idx !== undefined) vec[idx] = count * model.idf[idx];
  });
  return l2Normalize(vec);
}

/**
 * 게시물 배열(각 게시물은 caption 필드 필요)에 대해 게시물마다 상위 N개 유사 게시물 인덱스를 계산합니다.
 * 원본 노트북의 `x.argsort()[-5:-1]` (자기 자신 제외 상위 4개)과 동일한 결과를 냅니다.
 */
function buildRecommendations(posts, topN = 4) {
  const model = buildTfidfModel(posts.map((p) => p.caption));
  const n = posts.length;

  return posts.map((_, i) => {
    const sims = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      sims.push({ index: j, score: cosineSimilarity(model.vectors[i], model.vectors[j]) });
    }
    sims.sort((a, b) => b.score - a.score);
    return sims.slice(0, topN);
  });
}

/**
 * 새 콘텐츠 아이디어(캡션 초안)를 기존 게시물 코퍼스와 비교해 가장 유사한 게시물들과
 * 그 실제 성과를 반환합니다. 유사 게시물들의 평균 성과를 "예상 성과"로 함께 계산합니다.
 */
function recommendForQuery(queryCaption, posts, topN = 5) {
  const model = buildTfidfModel(posts.map((p) => p.caption));
  const queryVec = vectorizeQuery(queryCaption, model);

  const sims = posts.map((post, i) => ({
    index: i,
    score: cosineSimilarity(queryVec, model.vectors[i]),
  }));
  sims.sort((a, b) => b.score - a.score);
  const top = sims.slice(0, topN).filter((s) => s.score > 0);

  // DB에서 온 DECIMAL 컬럼(예: conversion_rate)은 mysql2가 문자열로 반환하므로 Number()로 강제 변환
  const avg = (key) => top.length
    ? top.reduce((sum, s) => sum + (Number(posts[s.index][key]) || 0), 0) / top.length
    : 0;

  return {
    similarPosts: top.map((s) => ({ ...posts[s.index], similarity: Number(s.score.toFixed(4)) })),
    predictedEngagement: {
      likes: Math.round(avg('likes')),
      saves: Math.round(avg('saves')),
      comments: Math.round(avg('comments')),
      shares: Math.round(avg('shares')),
      impressions: Math.round(avg('impressions')),
      conversionRate: Number(avg('conversionRate').toFixed(2)),
    },
  };
}

module.exports = { parseCSV, tokenize, buildTfidfModel, cosineSimilarity, buildRecommendations, recommendForQuery, toNumber };
