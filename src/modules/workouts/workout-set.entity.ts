import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WorkoutEntry } from './workout-entry.entity';

@Entity('workout_sets')
export class WorkoutSet {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  entryId!: string;

  @ManyToOne(() => WorkoutEntry, (entry) => entry.sets)
  @JoinColumn({ name: 'entry_id' })
  entry!: WorkoutEntry;

  @Column({ type: 'int' })
  setIndex!: number;

  @Column({ type: 'int' })
  reps!: number;

  @Column({ type: 'numeric', precision: 10, scale: 2 })
  weight!: string; // stored as string; use decimal.js for arithmetic

  @Column({ type: 'varchar', length: 20 })
  unit!: string;

  @Column({ type: 'numeric', precision: 10, scale: 3 })
  weightKg!: string; // stored as string; use decimal.js for arithmetic

  // Denormalized for PR queries (safe: no UPDATE/DELETE)
  @Column({ type: 'varchar', length: 64 })
  userId!: string;

  @Column({ type: 'uuid' })
  exerciseId!: string;

  @Column({ type: 'timestamptz' })
  performedAt!: Date;
}
