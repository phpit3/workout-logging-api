import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddE1rmIndex1796444903533 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX idx_sets_user_exercise_e1rm
        ON workout_sets(user_id, exercise_id, e1rm_kg DESC, performed_at DESC, id DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_sets_user_exercise_e1rm`);
  }
}
