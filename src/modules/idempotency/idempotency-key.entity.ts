import { Column, Entity, PrimaryColumn } from 'typeorm';

export type IdempotencyStatus = 'pending' | 'done';

@Entity('idempotency_keys')
export class IdempotencyKey {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  userId!: string;

  @PrimaryColumn({ type: 'varchar', length: 128 })
  key!: string;

  @Column({ type: 'varchar', length: 64 })
  requestHash!: string;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: IdempotencyStatus;

  @Column({ type: 'int', nullable: true })
  responseStatus!: number | null;

  @Column({ type: 'jsonb', nullable: true })
  responseBody!: unknown | null;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;
}
