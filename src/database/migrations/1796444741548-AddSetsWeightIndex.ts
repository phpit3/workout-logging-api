import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSetsWeightIndex1796444741548 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX idx_sets_user_exercise_weight
        ON workout_sets(user_id, exercise_id, weight_kg DESC, performed_at DESC, id DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_sets_user_exercise_weight`,
    );
  }
}
