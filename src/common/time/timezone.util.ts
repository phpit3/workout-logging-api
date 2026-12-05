import { AppError } from '../errors/app-error';
import { ErrorCode } from '../errors/error-codes';

export function validateTimezone(tz: string): void {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
  } catch {
    throw new AppError(
      ErrorCode.INVALID_TIMEZONE,
      `Invalid timezone: '${tz}'`,
      400,
      [{ path: 'timezone', message: `'${tz}' is not a valid IANA timezone` }],
    );
  }
}

/**
 * Returns the UTC Date that corresponds to 00:00:00 on `dateStr` in `timezone`.
 * Uses pure Intl — no external date libraries.
 */
export function localMidnightToUtc(dateStr: string, timezone: string): Date {
  // Reference: midnight UTC of that date
  const ref = new Date(`${dateStr}T00:00:00Z`);

  // Format it in the target timezone to get local date/time parts
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(ref).map(({ type, value }) => [type, value]),
  );

  // Some ICU builds (e.g. Alpine Node.js) return hour='24' for midnight even
  // with hourCycle:'h23'. Normalise to '00' and keep the same date — the date
  // part is already correct; only the hour representation is non-standard.
  const hour = parts['hour'] === '24' ? '00' : parts['hour'];

  // Treat the local time as UTC to do arithmetic
  const localAtRef = new Date(
    `${parts['year']}-${parts['month']}-${parts['day']}T${hour}:${parts['minute']}:${parts['second']}Z`,
  );

  // offsetMs = ref_utc - local_time_as_utc
  const offsetMs = ref.getTime() - localAtRef.getTime();

  // UTC of local midnight = Date.UTC(y, m, d) + offsetMs
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d, 0, 0, 0) + offsetMs);
}

function addOneDay(dateStr: string): string {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * Returns a half-open UTC interval [start, end) covering the full local days
 * from `from` to `to` inclusive, in the given `timezone`.
 * i.e. start = midnight(from, tz), end = midnight(to + 1 day, tz)
 */
export function toUtcRange(
  from: string,
  to: string,
  timezone: string,
): { start: Date; end: Date } {
  const start = localMidnightToUtc(from, timezone);
  const end = localMidnightToUtc(addOneDay(to), timezone);
  return { start, end };
}
