import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { createHash } from 'crypto';
import { IdempotencyKey } from './idempotency-key.entity';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { canonicalize } from '../../common/canonicalize/canonicalize.util';

export type IdempotencyCheckResult =
  | { action: 'proceed' }
  | { action: 'replay'; responseStatus: number; responseBody: unknown };

@Injectable()
export class IdempotencyService {
  hashBody(body: unknown): string {
    return createHash('sha256')
      .update(JSON.stringify(canonicalize(body)))
      .digest('hex');
  }

  async check(
    userId: string,
    key: string,
    requestHash: string,
    manager: EntityManager,
  ): Promise<IdempotencyCheckResult> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    // If an expired row exists, delete it so we can treat this as a fresh request
    await manager
      .createQueryBuilder()
      .delete()
      .from(IdempotencyKey)
      .where('userId = :userId AND key = :key AND expiresAt < :now', {
        userId,
        key,
        now,
      })
      .execute();

    // Try to insert; ON CONFLICT DO NOTHING if key already exists
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(IdempotencyKey)
      .values({ userId, key, requestHash, status: 'pending', expiresAt })
      .orIgnore()
      .execute();

    if (result.raw.length > 0) {
      // We inserted the row — we own this request
      return { action: 'proceed' };
    }

    // Conflict — another request (or a completed one) holds the key
    const existing = await manager.findOneOrFail(IdempotencyKey, {
      where: { userId, key },
    });

    if (existing.status === 'pending') {
      throw new AppError(
        ErrorCode.IDEMPOTENCY_IN_PROGRESS,
        'A request with this Idempotency-Key is already in progress',
        409,
      );
    }

    // status === 'done'
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        'Idempotency-Key was already used with a different request payload',
        422,
      );
    }

    return {
      action: 'replay',
      responseStatus: existing.responseStatus!,
      responseBody: existing.responseBody,
    };
  }

  async markDone(
    userId: string,
    key: string,
    responseStatus: number,
    responseBody: unknown,
    manager: EntityManager,
  ): Promise<void> {
    await manager.update(
      IdempotencyKey,
      { userId, key },
      {
        status: 'done',
        responseStatus,
        responseBody: responseBody as object,
      },
    );
  }
}
