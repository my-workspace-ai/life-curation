CREATE TABLE IF NOT EXISTS users (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    kakao_id      VARCHAR(255) NOT NULL UNIQUE,
    email         VARCHAR(255),
    nickname      VARCHAR(100),
    profile_image VARCHAR(2000),
    created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_plan (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id      BIGINT NOT NULL UNIQUE,
    plan         VARCHAR(20) NOT NULL DEFAULT 'free',  -- free(기본) | premium(결제·유료) | admin(무제한·무료)
    started_at   TIMESTAMP,
    expires_at   TIMESTAMP,
    created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    target_id    BIGINT NOT NULL,        -- 변경 대상 유저
    action       VARCHAR(50) NOT NULL,   -- PLAN_CHANGE
    before_value VARCHAR(50),
    after_value  VARCHAR(50),
    created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS place (
    id               BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id          BIGINT,
    place_name       VARCHAR(255),
    address          VARCHAR(500),
    category         VARCHAR(100),
    recommended_menu VARCHAR(1000),
    mood             VARCHAR(500),
    thumbnail_url    VARCHAR(2000),
    created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
