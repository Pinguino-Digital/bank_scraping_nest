/**
 * Date/amount parsing helpers for the scraped, bank-specific text formats.
 * Ported from `data_service/transaction/utils.py`, adapted to produce real
 * `Date`/`number` values since the new schema uses `timestamptz`/`numeric`
 * instead of storing everything as strings.
 *
 * Caveat carried over from the original: neither bank site tags a timezone
 * in its UI, and the FastAPI version never converted to one either. We
 * treat scraped date/time components as Venezuela local time (UTC-4, no
 * DST) and store the equivalent UTC instant.
 */

const VENEZUELA_UTC_OFFSET_HOURS = -4;

function toUtcFromCaracasLocal(
  year: number,
  month: number, // 1-12
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date {
  // Date.UTC treats inputs as UTC directly; subtracting the offset converts
  // "this wall-clock time in Caracas" into the matching UTC instant.
  const utcMillis = Date.UTC(year, month - 1, day, hour, minute, second);
  return new Date(utcMillis - VENEZUELA_UTC_OFFSET_HOURS * 60 * 60 * 1000);
}

/**
 * BDV's consolidated-position modal shows dates as `DD-MM-YYYY HH:mm` (seen
 * live) or `DD/MM/YYYY[ HH:mm[:ss]]` — accepts either separator since the
 * site has used both. Falls back to `null` (caller decides how to handle)
 * rather than silently mis-parsing — better a visible gap than a wrong date.
 */
export function parseBdvDate(raw: string): Date | null {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (!match) return null;

  const [, d, m, y, h, min, s] = match;
  return toUtcFromCaracasLocal(
    Number(y),
    Number(m),
    Number(d),
    h ? Number(h) : 0,
    min ? Number(min) : 0,
    s ? Number(s) : 0,
  );
}

/**
 * Port of `convert_scraped_date_format`: BNC renders
 * `DD/MM/YYYY\nHH:MM:SS a. m./p. m.` (Spanish locale, literal newline
 * between date and time).
 */
export function parseBncDate(raw: string): Date | null {
  const parts = raw.split('\n').map((p) => p.trim());
  if (parts.length !== 2) return null;

  const [datePart, timePartRaw] = parts;
  const dateMatch = datePart.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!dateMatch) return null;
  const [, d, m, y] = dateMatch;

  const timePart = timePartRaw
    .replace(/a\.\s*m\.?/i, 'AM')
    .replace(/p\.\s*m\.?/i, 'PM');
  const timeMatch = timePart.match(/^(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)$/i);
  if (!timeMatch) return null;
  const [, hh, mm, ss, meridiem] = timeMatch;

  let hour = Number(hh) % 12;
  if (meridiem.toUpperCase() === 'PM') hour += 12;

  return toUtcFromCaracasLocal(Number(y), Number(m), Number(d), hour, Number(mm), Number(ss));
}

/**
 * Parses `DD-MM-YYYY` / `DD/MM/YYYY` query-param dates (used by
 * `GET /transaction/validate`) into a UTC day range `[start, end)`, so
 * matching becomes `fecha >= start AND fecha < end` instead of the
 * original's fragile `fecha LIKE '%date%'` string match.
 */
export function parseQueryDateToDayRange(raw: string): { start: Date; end: Date } | null {
  const match = raw.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$|^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!match) return null;

  let year: number, month: number, day: number;
  if (match[1]) {
    // YYYY-MM-DD
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    // DD/MM/YYYY or DD-MM-YYYY
    day = Number(match[4]);
    month = Number(match[5]);
    year = Number(match[6]);
  }

  const start = toUtcFromCaracasLocal(year, month, day, 0, 0, 0);
  const end = toUtcFromCaracasLocal(year, month, day, 23, 59, 59);
  return { start, end };
}

/**
 * Venezuelan bank sites render amounts as `1.234,56` (dot = thousands,
 * comma = decimal). Strips currency symbols/whitespace and normalizes to a
 * plain JS number. Returns `NaN` for unparseable input — callers should
 * check with `Number.isNaN`.
 */
export function parseVenezuelanAmount(raw: string): number {
  let cleaned = raw.trim().replace(/[^\d,.\-]/g, '');
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  return parseFloat(cleaned);
}
