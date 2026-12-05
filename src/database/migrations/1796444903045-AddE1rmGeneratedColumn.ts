import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddE1rmGeneratedColumn1796444903045 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE workout_sets
        ADD COLUMN e1rm_kg NUMERIC
          GENERATED ALWAYS AS (weight_kg * (1.0 + reps / 30.0)) STORED
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE workout_sets DROP COLUMN IF EXISTS e1rm_kg`,
    );
  }
}
