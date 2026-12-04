import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Exercise } from './exercise.entity';

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface ExerciseFilter {
  search?: string;
  muscleGroup?: string;
  limit?: number;
}

@Injectable()
export class ExerciseService {
  constructor(
    @InjectRepository(Exercise)
    private readonly exerciseRepo: Repository<Exercise>,
  ) {}

  async findAll(filter: ExerciseFilter): Promise<Exercise[]> {
    const { search, muscleGroup, limit = 100 } = filter;

    const qb = this.exerciseRepo
      .createQueryBuilder('e')
      .orderBy('e.name', 'ASC')
      .limit(limit);

    if (search) {
      const term = normalize(search);
      qb.andWhere('e.nameNormalized LIKE :term', { term: `%${term}%` });
    }

    if (muscleGroup) {
      qb.andWhere('LOWER(e.muscleGroup) = LOWER(:mg)', { mg: muscleGroup });
    }

    return qb.getMany();
  }

  async findByNormalizedName(nameNormalized: string): Promise<Exercise | null> {
    return this.exerciseRepo.findOne({ where: { nameNormalized } });
  }

  async findOrCreate(name: string): Promise<Exercise> {
    const nameNormalized = normalize(name);

    await this.exerciseRepo
      .createQueryBuilder()
      .insert()
      .into(Exercise)
      .values({ name, nameNormalized, muscleGroup: null })
      .orIgnore()
      .execute();

    return this.exerciseRepo.findOneOrFail({ where: { nameNormalized } });
  }
}
