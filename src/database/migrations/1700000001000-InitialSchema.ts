import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1700000001000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- Extensions ---
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    // --- units ---
    await queryRunner.query(`
      CREATE TABLE units (
        code          VARCHAR(20)      PRIMARY KEY,
        name          VARCHAR(50)      NOT NULL,
        factor_to_kg  NUMERIC(18,10)   NOT NULL,
        is_active     BOOLEAN          NOT NULL DEFAULT TRUE,
        created_at    TIMESTAMPTZ      NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      INSERT INTO units (code, name, factor_to_kg) VALUES
        ('kg', 'Kilogram', 1.0000000000),
        ('lb', 'Pound',    0.4535923700)
    `);

    // --- exercises ---
    await queryRunner.query(`
      CREATE TABLE exercises (
        id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
        name            VARCHAR(200)  NOT NULL,
        name_normalized VARCHAR(200)  NOT NULL,
        muscle_group    VARCHAR(100),
        created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_exercises_name_normalized UNIQUE (name_normalized)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX idx_exercises_name_normalized_trgm
        ON exercises USING GIN (name_normalized gin_trgm_ops)
    `);

    // --- workout_entries ---
    await queryRunner.query(`
      CREATE TABLE workout_entries (
        id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      VARCHAR(64)  NOT NULL,
        exercise_id  UUID         NOT NULL REFERENCES exercises(id),
        performed_at TIMESTAMPTZ  NOT NULL,
        created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX idx_entries_user_performed
        ON workout_entries (user_id, performed_at DESC, id DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX idx_entries_user_exercise
        ON workout_entries (user_id, exercise_id, performed_at DESC)
    `);

    // --- workout_sets ---
    await queryRunner.query(`
      CREATE TABLE workout_sets (
        id           UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
        entry_id     UUID           NOT NULL REFERENCES workout_entries(id),
        set_index    INT            NOT NULL,
        reps         INT            NOT NULL,
        weight       NUMERIC(10,2)  NOT NULL,
        unit         VARCHAR(20)    NOT NULL REFERENCES units(code),
        weight_kg    NUMERIC(10,3)  NOT NULL,
        user_id      VARCHAR(64)    NOT NULL,
        exercise_id  UUID           NOT NULL,
        performed_at TIMESTAMPTZ    NOT NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX idx_sets_user_exercise_performed
        ON workout_sets (user_id, exercise_id, performed_at DESC)
    `);

    // --- idempotency_keys ---
    await queryRunner.query(`
      CREATE TABLE idempotency_keys (
        user_id         VARCHAR(64)   NOT NULL,
        key             VARCHAR(128)  NOT NULL,
        request_hash    VARCHAR(64)   NOT NULL,
        status          VARCHAR(10)   NOT NULL DEFAULT 'pending',
        response_status INT,
        response_body   JSONB,
        expires_at      TIMESTAMPTZ   NOT NULL,
        PRIMARY KEY (user_id, key)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX idx_idempotency_expires
        ON idempotency_keys (expires_at)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS idempotency_keys`);
    await queryRunner.query(`DROP TABLE IF EXISTS workout_sets`);
    await queryRunner.query(`DROP TABLE IF EXISTS workout_entries`);
    await queryRunner.query(`DROP TABLE IF EXISTS exercises`);
    await queryRunner.query(`DROP TABLE IF EXISTS units`);
  }
}
