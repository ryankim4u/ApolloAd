-- Apollo Ad DB 스키마
-- 사용법: mysql -u root -p < schema.sql

CREATE DATABASE IF NOT EXISTS apollo_ad
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE apollo_ad;

-- 회원가입 / 로그인용 사용자 테이블
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(100) NOT NULL,
  company VARCHAR(150),
  phone VARCHAR(30),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 문의하기(상담 신청) 폼 제출 내역
-- 필드는 public/index.html 의 #contact 섹션 폼과 1:1로 매칭됩니다.
CREATE TABLE IF NOT EXISTS contact_inquiries (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,                 -- 로그인 상태에서 접수 시 users.id, 비로그인 시 NULL
  inquiry_type VARCHAR(50) NOT NULL,  -- mi | partnership
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  company VARCHAR(150) NOT NULL,
  position VARCHAR(100) NOT NULL,
  budget VARCHAR(50) NOT NULL,
  referral VARCHAR(100) NOT NULL,
  purpose TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_contact_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 결제수단(mock) - 사용자별로 등록한 카드 목록. 실제 결제 연동 없이 UI 목업용 데이터입니다.
CREATE TABLE IF NOT EXISTS payment_cards (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  issuer VARCHAR(50) NOT NULL,
  last4 VARCHAR(4) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_card_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 캠페인 생성 마법사(광고 / 타겟 고객 / 일정 및 예산) 데이터
-- 각 단계의 세부 설정은 구조가 자유로운 JSON 컬럼에 저장합니다.
CREATE TABLE IF NOT EXISTS campaigns (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  name VARCHAR(200) NOT NULL,
  status ENUM('draft', 'pending_review') NOT NULL DEFAULT 'draft',
  current_step TINYINT NOT NULL DEFAULT 1,

  -- STEP 1: 광고
  ad_title VARCHAR(200) DEFAULT '',
  ad_description TEXT,
  landing_url VARCHAR(500),
  platforms JSON,        -- ["instagram", "facebook", ...]
  creatives JSON,        -- [{"label":"시안 A","ctr":"4.2%"}, ...]

  -- STEP 2: 타겟 고객
  goal VARCHAR(20) DEFAULT 'traffic',
  retarget JSON,         -- {"visitors":true, "lookalike":true, "interestGroups":true}
  gender JSON,           -- {"male":true, "female":true}
  regions JSON,          -- ["대한민국"]
  interests JSON,        -- ["사이클링(스포츠)", ...]
  ages JSON,             -- {"18-24":false, "25-34":true, ...}
  age_min INT DEFAULT 18,
  age_max INT DEFAULT 65,
  devices JSON,          -- {"desktop":false, "mobile":true}

  -- STEP 3: 일정 및 예산
  start_date DATE,
  end_date DATE,
  platform_budgets JSON, -- {"instagram": 50000, ...}
  payment_card_id INT NULL,

  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_campaign_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_campaign_card FOREIGN KEY (payment_card_id) REFERENCES payment_cards(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== 성과 리포트(Apollo MI) =====================
-- 실제 Meta/Google 광고 계정 연동은 OAuth 앱 등록이 필요해 이 프로젝트 범위 밖이므로,
-- 사용자별로 최초 접속 시 서버가 현실적인 데모 성과 데이터를 생성해 저장합니다(seed).
-- 이후 모든 조회는 이 테이블에 대한 실제 SQL 집계 쿼리로 동작합니다.

CREATE TABLE IF NOT EXISTS perf_campaigns (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  name VARCHAR(200) NOT NULL,
  status ENUM('active', 'ended') NOT NULL DEFAULT 'ended',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_perfcamp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS perf_ad_sets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  name VARCHAR(200) NOT NULL,
  channel ENUM('facebook', 'instagram') NOT NULL,
  status ENUM('active', 'ended') NOT NULL DEFAULT 'ended',
  CONSTRAINT fk_adset_campaign FOREIGN KEY (campaign_id) REFERENCES perf_campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS perf_creatives (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ad_set_id INT NOT NULL,
  name VARCHAR(200) NOT NULL,
  status ENUM('active', 'paused') NOT NULL DEFAULT 'paused',
  CONSTRAINT fk_creative_adset FOREIGN KEY (ad_set_id) REFERENCES perf_ad_sets(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 일자/인구통계별 원시 지표. campaign, ad_set, channel, gender, region, age 등
-- 모든 대시보드 화면은 이 표에 대한 GROUP BY 집계로 만들어집니다.
CREATE TABLE IF NOT EXISTS perf_metrics (
  id INT AUTO_INCREMENT PRIMARY KEY,
  creative_id INT NOT NULL,
  metric_date DATE NOT NULL,
  gender ENUM('male', 'female', 'unknown') NOT NULL DEFAULT 'unknown',
  region VARCHAR(50) NOT NULL DEFAULT '기타',
  age_group VARCHAR(20) NOT NULL DEFAULT 'unknown',
  spend INT NOT NULL DEFAULT 0,
  impressions INT NOT NULL DEFAULT 0,
  clicks INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_metric_creative FOREIGN KEY (creative_id) REFERENCES perf_creatives(id) ON DELETE CASCADE,
  INDEX idx_metric_date (metric_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== AI 고객 세그멘테이션 =====================
-- K-Means 기반 고객 세그멘테이션 실행 결과를 저장합니다.
-- 알고리즘은 lib/segmentation.js 에 순수 JS로 이식되어 서버에서 직접 실행됩니다.

CREATE TABLE IF NOT EXISTS segment_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  source_name VARCHAR(200) NOT NULL,
  row_count INT NOT NULL,
  k INT NOT NULL,
  inertia INT NOT NULL,
  elbow JSON NOT NULL,     -- [{"k":1,"inertia":...}, ...]
  profiles JSON NOT NULL,  -- [{"segment":0,"label":"핵심 VIP 고객","size":...,"share":...,...}]
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_segjob_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS segment_members (
  id INT AUTO_INCREMENT PRIMARY KEY,
  job_id INT NOT NULL,
  customer_ref VARCHAR(50) NOT NULL,
  segment INT NOT NULL,
  income INT NOT NULL DEFAULT 0,
  total_spend INT NOT NULL DEFAULT 0,
  age INT NOT NULL DEFAULT 0,
  education VARCHAR(50),
  marital_status VARCHAR(50),
  CONSTRAINT fk_segmember_job FOREIGN KEY (job_id) REFERENCES segment_jobs(id) ON DELETE CASCADE,
  INDEX idx_segmember_job_segment (job_id, segment)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== 광고 채널 연동 (네이버 검색광고 / 향후 Meta·Google) =====================
-- 채널별 API 인증정보와 연동 상태를 저장합니다. credentials는 채널마다 필요한 필드가 달라
-- JSON으로 유연하게 저장합니다 (네이버: customerId/apiKey/secretKey).
-- 주의: 데모 프로젝트 범위에서는 평문 JSON으로 저장합니다. 운영 환경에서는 반드시
-- 애플리케이션 레벨 암호화(KMS 등)를 적용해야 합니다.
CREATE TABLE IF NOT EXISTS ad_accounts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  channel ENUM('naver', 'meta', 'google') NOT NULL,
  name VARCHAR(200) NOT NULL,
  credentials JSON NOT NULL,
  status ENUM('active', 'paused', 'error') NOT NULL DEFAULT 'active',
  last_synced_at TIMESTAMP NULL,
  last_error TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_adaccount_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 매 동기화 실행 이력 (배치 성공/실패 관측용)
CREATE TABLE IF NOT EXISTS ad_sync_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  account_id INT NOT NULL,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  status ENUM('running', 'success', 'failed') NOT NULL DEFAULT 'running',
  rows_upserted INT NOT NULL DEFAULT 0,
  error_message TEXT NULL,
  CONSTRAINT fk_syncjob_account FOREIGN KEY (account_id) REFERENCES ad_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 채널 공통 정규화(normalized) 성과 데이터. 네이버/Meta/Google 모두 이 스키마 하나로 저장되어
-- 채널에 상관없이 동일한 방식으로 조회·집계할 수 있습니다.
CREATE TABLE IF NOT EXISTS ad_raw_metrics (
  id INT AUTO_INCREMENT PRIMARY KEY,
  account_id INT NOT NULL,
  channel ENUM('naver', 'meta', 'google') NOT NULL,
  external_campaign_id VARCHAR(100) NOT NULL,
  external_campaign_name VARCHAR(300),
  external_adgroup_id VARCHAR(100) NOT NULL DEFAULT '',
  external_adgroup_name VARCHAR(300),
  metric_date DATE NOT NULL,
  impressions INT NOT NULL DEFAULT 0,
  clicks INT NOT NULL DEFAULT 0,
  cost INT NOT NULL DEFAULT 0,
  conversions INT NOT NULL DEFAULT 0,
  conversion_value INT NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL DEFAULT 'KRW',
  synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_rawmetric_account FOREIGN KEY (account_id) REFERENCES ad_accounts(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_metric_row (account_id, external_campaign_id, external_adgroup_id, metric_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== AI 콘텐츠 추천 (Instagram 맞춤형 콘텐츠) =====================
-- TF-IDF + cosine similarity 기반 콘텐츠 추천 결과를 저장합니다.
-- 알고리즘은 lib/contentRecommend.js 에 순수 JS로 이식되어 서버에서 직접 실행됩니다.
CREATE TABLE IF NOT EXISTS content_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  source_name VARCHAR(200) NOT NULL,
  row_count INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_contentjob_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS content_posts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  job_id INT NOT NULL,
  post_date DATE NULL,
  caption TEXT NOT NULL,
  hashtags TEXT,
  impressions INT NOT NULL DEFAULT 0,
  saves INT NOT NULL DEFAULT 0,
  comments INT NOT NULL DEFAULT 0,
  shares INT NOT NULL DEFAULT 0,
  likes INT NOT NULL DEFAULT 0,
  profile_visits INT NOT NULL DEFAULT 0,
  follows INT NOT NULL DEFAULT 0,
  conversion_rate DECIMAL(6,2) NOT NULL DEFAULT 0,
  recommended_ids JSON,   -- 사전 계산된 상위 유사 게시물 id 배열 [{"id":.., "score":..}, ...]
  CONSTRAINT fk_contentpost_job FOREIGN KEY (job_id) REFERENCES content_jobs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- express-mysql-session 이 세션 저장용 테이블(sessions)을 최초 실행 시 자동 생성합니다.
