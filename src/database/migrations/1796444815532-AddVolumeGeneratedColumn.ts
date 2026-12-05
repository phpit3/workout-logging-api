import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVolumeGeneratedColumn1796444815532 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE workout_sets
        ADD COLUMN volume_kg NUMERIC
          GENERATED ALWAYS AS (reps * weight_kg) STORED
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE workout_sets DROP COLUMN IF EXISTS volume_kg`,
    );
  }
}
