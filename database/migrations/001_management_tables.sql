-- Apply this migration only through database/migrate.py.
-- Direct execution bypasses migration tracking and the concurrent-run lock.

CREATE TABLE IF NOT EXISTS cards (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(255) NOT NULL,
    event_date DATE NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    active_session_card_id BIGINT UNSIGNED NULL,
    active_session_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS participants (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    source_document_id VARCHAR(1500) NOT NULL,
    source_document_key BINARY(32) NOT NULL,
    creator_name VARCHAR(255) NOT NULL,
    x_username VARCHAR(255) NULL,
    age JSON NULL,
    prefecture VARCHAR(128) NULL,
    auth_code VARCHAR(255) NOT NULL,
    message TEXT NULL,
    privacy_agree JSON NULL,
    privacy_agreed JSON NULL,
    source_created_at DATETIME(6) NULL,
    name VARCHAR(255) NOT NULL,
    question TEXT NULL,
    source_payload JSON NOT NULL,
    synced_at DATETIME(6) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_participants_source_document_key (source_document_key),
    KEY idx_participants_name (name),
    KEY idx_participants_auth_code (auth_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS creator_auth (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    auth_code VARCHAR(255) NOT NULL,
    creator_name VARCHAR(255) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    used TINYINT(1) NOT NULL,
    synced_at DATETIME(6) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_creator_auth_code (auth_code),
    KEY idx_creator_auth_expiry_used (expires_at, used)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    card_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(255) NOT NULL,
    starts_at DATETIME(6) NULL,
    ends_at DATETIME(6) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'scheduled',
    attendance_sequence BIGINT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_sessions_card_id (card_id, id),
    KEY idx_sessions_card_start (card_id, starts_at),
    CONSTRAINT fk_sessions_card
        FOREIGN KEY (card_id) REFERENCES cards (id)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT chk_sessions_time_order CHECK (
        ends_at IS NULL OR starts_at IS NULL OR ends_at >= starts_at
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE cards
    ADD CONSTRAINT fk_cards_active_session
        FOREIGN KEY (active_session_card_id, active_session_id)
        REFERENCES sessions (card_id, id)
        ON DELETE SET NULL ON UPDATE RESTRICT;

CREATE TABLE IF NOT EXISTS card_participants (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    card_id BIGINT UNSIGNED NOT NULL,
    participant_id BIGINT UNSIGNED NOT NULL,
    checked_in_at DATETIME(6) NULL,
    reception_request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_card_participants_card_person (card_id, participant_id),
    UNIQUE KEY uq_card_participants_reception_request (reception_request_id),
    KEY idx_card_participants_participant (participant_id),
    CONSTRAINT fk_card_participants_card
        FOREIGN KEY (card_id) REFERENCES cards (id)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT fk_card_participants_person
        FOREIGN KEY (participant_id) REFERENCES participants (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS qrs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    card_id BIGINT UNSIGNED NOT NULL,
    participant_id BIGINT UNSIGNED NOT NULL,
    session_id BIGINT UNSIGNED NOT NULL,
    token_hash BINARY(32) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    issued_at DATETIME(6) NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_qrs_target (card_id, participant_id, session_id),
    UNIQUE KEY uq_qrs_token_hash (token_hash),
    CONSTRAINT fk_qrs_card_participant
        FOREIGN KEY (card_id, participant_id)
        REFERENCES card_participants (card_id, participant_id)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT fk_qrs_session
        FOREIGN KEY (card_id, session_id)
        REFERENCES sessions (card_id, id)
        ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendances (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    card_id BIGINT UNSIGNED NOT NULL,
    participant_id BIGINT UNSIGNED NOT NULL,
    session_id BIGINT UNSIGNED NOT NULL,
    attendance_order BIGINT UNSIGNED NOT NULL,
    registered_at DATETIME(6) NOT NULL,
    request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_attendances_session_participant (session_id, participant_id),
    UNIQUE KEY uq_attendances_session_order (session_id, attendance_order),
    UNIQUE KEY uq_attendances_request (request_id),
    CONSTRAINT fk_attendances_card_participant
        FOREIGN KEY (card_id, participant_id)
        REFERENCES card_participants (card_id, participant_id)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT fk_attendances_session
        FOREIGN KEY (card_id, session_id)
        REFERENCES sessions (card_id, id)
        ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rollcalls (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    card_id BIGINT UNSIGNED NOT NULL,
    participant_id BIGINT UNSIGNED NOT NULL,
    session_id BIGINT UNSIGNED NOT NULL,
    checked_at DATETIME(6) NOT NULL,
    request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_rollcalls_session_participant (session_id, participant_id),
    UNIQUE KEY uq_rollcalls_request (request_id),
    CONSTRAINT fk_rollcalls_card_participant
        FOREIGN KEY (card_id, participant_id)
        REFERENCES card_participants (card_id, participant_id)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT fk_rollcalls_session
        FOREIGN KEY (card_id, session_id)
        REFERENCES sessions (card_id, id)
        ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
