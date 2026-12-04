import { AppError } from '../errors/app-error';
import { ErrorCode } from '../errors/error-codes';

interface CursorPayload {
  performedAt: string;
  id: string;
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof (decoded as CursorPayload).performedAt !== 'string' ||
      typeof (decoded as CursorPayload).id !== 'string'
    ) {
      throw new Error();
    }
    return decoded as CursorPayload;
  } catch {
    throw new AppError(
      ErrorCode.INVALID_CURSOR,
      'Invalid or corrupt cursor',
      400,
      [{ path: 'cursor', message: 'Cursor is invalid or corrupt' }],
    );
  }
}
