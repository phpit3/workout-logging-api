import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVolumeIndex1796444815980 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX idx_sets_user_exercise_volume
        ON workout_sets(user_id, exercise_id, volume_kg DESC, performed_at DESC, id DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_sets_user_exercise_volume`,
    );
  }
}
