export interface WorkoutSetResponse {
  id: string;
  setIndex: number;
  reps: number;
  weight: string;
  unit: string;
  weightKg: string;
}

export interface WorkoutEntryResponse {
  id: string;
  userId: string;
  exerciseName: string;
  muscleGroup: string | null;
  date: string;
  sets: WorkoutSetResponse[];
}

export interface HistoryResponse {
  data: WorkoutEntryResponse[];
  pagination: { limit: number; nextCursor: string | null };
  message?: string;
}
