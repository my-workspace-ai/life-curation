CREATE TABLE IF NOT EXISTS users (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    kakao_id      VARCHAR(255) NOT NULL UNIQUE,
    email         VARCHAR(255),
    nickname      VARCHAR(100),
    profile_image VARCHAR(2000),
    created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
