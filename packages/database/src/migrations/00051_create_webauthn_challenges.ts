import type { MigrationDefinition } from "../migrator.js";

export const migration00051CreateWebAuthnChallenges: MigrationDefinition = {
  name: "00051_create_webauthn_challenges",
  up: `
    ALTER TABLE webauthn_passkeys
      ADD COLUMN IF NOT EXISTS sign_count BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS attestation_format VARCHAR(40) NOT NULL DEFAULT 'none';

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      id VARCHAR(120) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge VARCHAR(255) NOT NULL,
      ceremony_type VARCHAR(32) NOT NULL CHECK (ceremony_type IN ('REGISTRATION', 'AUTHENTICATION')),
      rp_id VARCHAR(255) NOT NULL,
      origin VARCHAR(255) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_user_type
      ON webauthn_challenges(user_id, ceremony_type, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_webauthn_challenges_challenge_unique
      ON webauthn_challenges(challenge);
  `,
  down: `
    DROP TABLE IF EXISTS webauthn_challenges CASCADE;
    ALTER TABLE webauthn_passkeys
      DROP COLUMN IF EXISTS attestation_format,
      DROP COLUMN IF EXISTS sign_count;
  `,
};
