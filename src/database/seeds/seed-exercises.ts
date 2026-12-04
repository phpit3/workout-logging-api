import { AppDataSource } from '../data-source';
import * as seedData from './exercises.seed.json';

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

async function seed(): Promise<void> {
  await AppDataSource.initialize();

  const repo = AppDataSource.getRepository('exercises');

  for (const item of seedData as Array<{ name: string; muscleGroup: string }>) {
    const nameNormalized = normalize(item.name);
    await repo
      .createQueryBuilder()
      .insert()
      .into('exercises')
      .values({
        nameNormalized: nameNormalized,
        name: item.name,
        muscleGroup: item.muscleGroup,
      })
      .orIgnore()
      .execute();
  }

  console.log(`Seeded ${seedData.length} exercises.`);
  await AppDataSource.destroy();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
