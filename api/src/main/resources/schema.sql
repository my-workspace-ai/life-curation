CREATE TABLE IF NOT EXISTS place (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    place_name   VARCHAR(255),
    address      VARCHAR(500),
    category     VARCHAR(100),
    recommended_menu VARCHAR(1000),
    mood         VARCHAR(500),
    thumbnail_url VARCHAR(2000),
    created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
