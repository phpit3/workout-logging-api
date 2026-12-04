import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity('units')
export class Unit {
  @PrimaryColumn({ type: 'varchar', length: 20 })
  code!: string;

  @Column({ type: 'varchar', length: 50 })
  name!: string;

  @Column({ type: 'numeric', precision: 18, scale: 10 })
  factorToKg!: string; // stored as string to avoid float; use decimal.js for arithmetic

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
