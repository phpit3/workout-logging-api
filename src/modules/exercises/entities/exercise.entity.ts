import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('exercises')
export class Exercise {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 200 })
  name!: string;

  @Column({ type: 'varchar', length: 200, unique: true })
  nameNormalized!: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  muscleGroup!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
