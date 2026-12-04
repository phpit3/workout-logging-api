/**
 * Unit tests for IdempotencyService.hashBody (DESIGN.md §1.5, CLAUDE.md §6).
 *
 * Spec: "Same key + same payload hash → replay the stored response."
 * The hash must be order-independent so that two requests with the same
 * semantic payload but different JSON key ordering produce the same hash.
 *
 * In production the method receives a DTO class instance (from ValidationPipe
 * + class-transformer), not raw JSON. class-transformer's plainToInstance()
 * populates properties in class declaration order regardless of the incoming
 * JSON key order, making JSON.stringify() output deterministic.
 *
 * Tests verify that behaviour here by using plainToInstance explicitly.
 */

import { plainToInstance } from 'class-transformer';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service';
import { LogSetDto } from '../../src/modules/workouts/dto/log-set.dto';
import { LogWorkoutDto } from '../../src/modules/workouts/dto/log-workout.dto';

const service = new IdempotencyService();

describe('IdempotencyService.hashBody — deterministic on DTO instances', () => {
  it('DTO instance hashes are equal regardless of incoming JSON key order', () => {
    // Simulate ValidationPipe: plainToInstance maps raw JSON → DTO class instance.
    // class-transformer populates in class declaration order (reps, weight, unit),
    // so JSON.stringify() always yields the same string regardless of which order
    // the keys appeared in the original request JSON.
    const setA = plainToInstance(LogSetDto, {
      reps: 5,
      weight: 100,
      unit: 'kg',
    });
    const setB = plainToInstance(LogSetDto, {
      unit: 'kg',
      weight: 100,
      reps: 5,
    });

    expect(service.hashBody(setA)).toBe(service.hashBody(setB));
  });

  it('two LogWorkoutDto instances with the same data hash equally', () => {
    const raw = {
      date: '2024-01-15T10:00:00Z',
      exerciseName: 'Barbell Back Squat',
      sets: [{ reps: 5, weight: 100, unit: 'kg' }],
    };
    // Different key order for the outer object
    const rawAlt = {
      sets: [{ unit: 'kg', weight: 100, reps: 5 }],
      exerciseName: 'Barbell Back Squat',
      date: '2024-01-15T10:00:00Z',
    };

    const dto1 = plainToInstance(LogWorkoutDto, raw);
    const dto2 = plainToInstance(LogWorkoutDto, rawAlt);

    expect(service.hashBody(dto1)).toBe(service.hashBody(dto2));
  });

  it('different payloads produce different hashes', () => {
    const a = plainToInstance(LogSetDto, { reps: 5, weight: 100, unit: 'kg' });
    const b = plainToInstance(LogSetDto, { reps: 6, weight: 100, unit: 'kg' });

    expect(service.hashBody(a)).not.toBe(service.hashBody(b));
  });

  it('returns a non-empty string (SHA-256 hex = 64 chars)', () => {
    const dto = plainToInstance(LogSetDto, {
      reps: 5,
      weight: 100,
      unit: 'kg',
    });
    const hash = service.hashBody(dto);
    expect(typeof hash).toBe('string');
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('same input produces the same hash on repeated calls (deterministic)', () => {
    const dto = plainToInstance(LogSetDto, {
      reps: 5,
      weight: 100,
      unit: 'kg',
    });
    expect(service.hashBody(dto)).toBe(service.hashBody(dto));
  });
});
