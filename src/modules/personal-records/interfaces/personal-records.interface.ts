export interface PrRecord {
  value: string;
  weight: string;
  reps: number;
  unit: string;
  achievedAt: string;
}

export interface PrRecords {
  maxWeight: PrRecord;
  maxVolume: PrRecord;
  bestE1rm: PrRecord;
}

export interface PrDelta {
  absolute: string;
  percent: number | null;
}

export interface PrResponse {
  exerciseName: string;
  unit: string;
  range: { from: string; to: string } | null;
  records: PrRecords | null;
  message?: string;
}

export interface PrCompareResponse {
  exerciseName: string;
  unit: string;
  current: { range: { from: string; to: string }; records: PrRecords | null };
  previous: { range: { from: string; to: string }; records: PrRecords | null };
  delta: {
    maxWeight: PrDelta | null;
    maxVolume: PrDelta | null;
    bestE1rm: PrDelta | null;
  };
}
