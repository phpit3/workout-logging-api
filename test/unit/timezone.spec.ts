/**
 * Unit tests for timezone-aware UTC range computation (DESIGN.md §1.4).
 *
 * Spec: `from`/`to` as YYYY-MM-DD become a half-open interval
 *   [from 00:00 tz, (to + 1 day) 00:00 tz) converted to UTC.
 * Invalid IANA timezone → 400 INVALID_TIMEZONE.
 *
 * All expected UTC timestamps computed by hand.
 */

import {
  toUtcRange,
  validateTimezone,
} from '../../src/common/time/timezone.util';
import { AppError } from '../../src/common/errors/app-error';

describe('toUtcRange — UTC baseline (timezone = UTC)', () => {
  it('single day 2024-01-15 in UTC gives [00:00Z, 00:00Z next day)', () => {
    // start = 2024-01-15 00:00 UTC
    // end   = 2024-01-16 00:00 UTC (to + 1 day)
    const { start, end } = toUtcRange('2024-01-15', '2024-01-15', 'UTC');
    expect(start.toISOString()).toBe('2024-01-15T00:00:00.000Z');
    expect(end.toISOString()).toBe('2024-01-16T00:00:00.000Z');
  });

  it('multi-day 2024-01-13 to 2024-01-15 in UTC spans 72 hours', () => {
    // start = 2024-01-13 00:00Z, end = 2024-01-16 00:00Z → 3 days × 24h = 72h
    const { start, end } = toUtcRange('2024-01-13', '2024-01-15', 'UTC');
    expect(start.toISOString()).toBe('2024-01-13T00:00:00.000Z');
    expect(end.toISOString()).toBe('2024-01-16T00:00:00.000Z');
    const spanHours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
    expect(spanHours).toBe(72);
  });
});

describe('toUtcRange — Asia/Ho_Chi_Minh (+07:00, no DST)', () => {
  it('single day 2024-01-15 in Ho_Chi_Minh shifts by -7 hours UTC', () => {
    // 00:00 +07:00 = 17:00 previous day UTC
    // start = 2024-01-14T17:00:00Z
    // end   = 2024-01-15T17:00:00Z (to + 1 day, same offset)
    const { start, end } = toUtcRange(
      '2024-01-15',
      '2024-01-15',
      'Asia/Ho_Chi_Minh',
    );
    expect(start.toISOString()).toBe('2024-01-14T17:00:00.000Z');
    expect(end.toISOString()).toBe('2024-01-15T17:00:00.000Z');
  });

  it('span is still 24 hours (no DST means consistent offset)', () => {
    const { start, end } = toUtcRange(
      '2024-01-15',
      '2024-01-15',
      'Asia/Ho_Chi_Minh',
    );
    const spanHours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
    expect(spanHours).toBe(24);
  });
});

describe('toUtcRange — America/New_York DST end (2026-11-01, 25-hour day)', () => {
  it('gives a 25-hour span on the day clocks fall back', () => {
    // On 2026-11-01 at 2:00am EDT, clocks fall back to 1:00am EST.
    //
    // start: 2026-11-01 00:00 EDT (UTC-4) = 2026-11-01T04:00Z
    //   (midnight is before the 2am rollback, so offset is still UTC-4)
    //
    // end: 2026-11-02 00:00 EST (UTC-5) = 2026-11-02T05:00Z
    //   (after DST ended, offset is now UTC-5)
    //
    // span = 2026-11-02T05:00Z - 2026-11-01T04:00Z = 25h ✓
    const { start, end } = toUtcRange(
      '2026-11-01',
      '2026-11-01',
      'America/New_York',
    );
    expect(start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    const spanHours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
    expect(spanHours).toBe(25);
  });
});

describe('toUtcRange — last day inclusive (half-open interval)', () => {
  it('a workout at 23:59:59 on the `to` day (Ho_Chi_Minh) falls within the range', () => {
    // Range: 2024-01-15 in Ho_Chi_Minh → [2024-01-14T17:00Z, 2024-01-15T17:00Z)
    // 23:59:59 on 2024-01-15 in Ho_Chi_Minh = 2024-01-15T16:59:59Z
    // Check: 16:59:59Z >= 17:00Z prev day (start) ✓ AND 16:59:59Z < 17:00:00Z (end) ✓
    const { start, end } = toUtcRange(
      '2024-01-15',
      '2024-01-15',
      'Asia/Ho_Chi_Minh',
    );
    const workoutUtc = new Date('2024-01-15T16:59:59.000Z');
    expect(workoutUtc >= start).toBe(true);
    expect(workoutUtc < end).toBe(true);
  });

  it('a workout at exactly the `to + 1 day` midnight is excluded (half-open)', () => {
    // Range end is exclusive: a workout at exactly end is NOT included
    const { end } = toUtcRange('2024-01-15', '2024-01-15', 'Asia/Ho_Chi_Minh');
    const workoutAtEnd = new Date(end.getTime()); // exactly at end
    expect(workoutAtEnd < end).toBe(false); // not included
  });

  it('a workout at the `from` midnight is included (closed start)', () => {
    // start is inclusive
    const { start } = toUtcRange(
      '2024-01-15',
      '2024-01-15',
      'Asia/Ho_Chi_Minh',
    );
    const workoutAtStart = new Date(start.getTime());
    expect(workoutAtStart >= start).toBe(true);
  });

  it('last day in UTC: workout at 23:59:59Z on 2024-01-15 is included', () => {
    const { start, end } = toUtcRange('2024-01-15', '2024-01-15', 'UTC');
    const workoutUtc = new Date('2024-01-15T23:59:59.000Z');
    expect(workoutUtc >= start).toBe(true);
    expect(workoutUtc < end).toBe(true);
  });
});

describe('validateTimezone', () => {
  it('throws INVALID_TIMEZONE for unrecognised timezone', () => {
    expect(() => validateTimezone('Mars/Olympus')).toThrow(AppError);
    try {
      validateTimezone('Mars/Olympus');
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_TIMEZONE');
      expect((err as AppError).statusCode).toBe(400);
    }
  });

  it('does not throw for UTC', () => {
    expect(() => validateTimezone('UTC')).not.toThrow();
  });

  it('does not throw for America/New_York', () => {
    expect(() => validateTimezone('America/New_York')).not.toThrow();
  });

  it('does not throw for Asia/Ho_Chi_Minh', () => {
    expect(() => validateTimezone('Asia/Ho_Chi_Minh')).not.toThrow();
  });
});
