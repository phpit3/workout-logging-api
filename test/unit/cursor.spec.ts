/**
 * Unit tests for cursor encode/decode (DESIGN.md §1.6, §1.7.1).
 *
 * Spec: keyset cursor on (performed_at DESC, id DESC), encoded as an opaque
 * base64url string containing a JSON payload with `performedAt` and `id`.
 * Invalid or structurally wrong cursors → 400 INVALID_CURSOR.
 */

import { encodeCursor, decodeCursor } from '../../src/common/pagination/cursor';
import { AppError } from '../../src/common/errors/app-error';

const PAYLOAD = { performedAt: '2024-01-15T10:00:00.000Z', id: 'abc-123' };

describe('encodeCursor / decodeCursor — round-trip', () => {
  it('decodes to the original payload', () => {
    const decoded = decodeCursor(encodeCursor(PAYLOAD));
    expect(decoded.performedAt).toBe(PAYLOAD.performedAt);
    expect(decoded.id).toBe(PAYLOAD.id);
  });

  it('encoded string is a valid base64url token (no +, /, = chars)', () => {
    const token = encodeCursor(PAYLOAD);
    // base64url uses - and _ instead of + and /; no padding =
    expect(token).toMatch(/^[A-Za-z0-9\-_]+$/);
  });

  it('round-trip preserves an ISO timestamp exactly', () => {
    const ts = '2026-11-01T04:00:00.000Z';
    const { performedAt } = decodeCursor(
      encodeCursor({ performedAt: ts, id: 'x' }),
    );
    expect(performedAt).toBe(ts);
  });
});

describe('decodeCursor — rejects malformed input', () => {
  it('throws INVALID_CURSOR for a string that is not valid base64url', () => {
    expect(() => decodeCursor('not!!valid@@')).toThrow(AppError);
    try {
      decodeCursor('not!!valid@@');
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_CURSOR');
      expect((err as AppError).statusCode).toBe(400);
    }
  });

  it('throws INVALID_CURSOR for valid base64url that decodes to wrong JSON structure', () => {
    // base64url('{"foo":"bar"}') — valid encoding, but missing both required fields
    const token = Buffer.from('{"foo":"bar"}', 'utf8').toString('base64url');
    expect(() => decodeCursor(token)).toThrow(AppError);
    try {
      decodeCursor(token);
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_CURSOR');
    }
  });

  it('throws INVALID_CURSOR when `id` field is absent', () => {
    // Has performedAt but no id
    const token = Buffer.from(
      '{"performedAt":"2024-01-15T10:00:00.000Z"}',
      'utf8',
    ).toString('base64url');
    expect(() => decodeCursor(token)).toThrow(AppError);
    try {
      decodeCursor(token);
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_CURSOR');
    }
  });

  it('throws INVALID_CURSOR when `performedAt` field is absent', () => {
    const token = Buffer.from('{"id":"abc-123"}', 'utf8').toString('base64url');
    expect(() => decodeCursor(token)).toThrow(AppError);
    try {
      decodeCursor(token);
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_CURSOR');
    }
  });

  it('throws INVALID_CURSOR when payload is a JSON array, not an object', () => {
    const token = Buffer.from('[1,2,3]', 'utf8').toString('base64url');
    expect(() => decodeCursor(token)).toThrow(AppError);
    try {
      decodeCursor(token);
    } catch (err) {
      expect((err as AppError).code).toBe('INVALID_CURSOR');
    }
  });

  it('throws INVALID_CURSOR for an empty string', () => {
    expect(() => decodeCursor('')).toThrow(AppError);
  });
});
