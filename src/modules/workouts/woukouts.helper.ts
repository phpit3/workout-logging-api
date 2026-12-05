import { WorkoutEntry } from './entities/workout-entry.entity';
import { WorkoutEntryResponse } from './interfaces/workouts.interface';

export function toResponse(entry: WorkoutEntry): WorkoutEntryResponse {
  return {
    id: entry.id,
    userId: entry.userId,
    exerciseName: entry.exercise.name,
    muscleGroup: entry.exercise.muscleGroup ?? null,
    date: entry.performedAt.toISOString(),
    sets: entry.sets.map((s) => ({
      id: s.id,
      setIndex: s.setIndex,
      reps: s.reps,
      weight: s.weight,
      unit: s.unit,
      weightKg: s.weightKg,
    })),
  };
}
