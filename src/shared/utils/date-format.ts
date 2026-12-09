import { translations } from '../../core/translations';
import { Language } from '../../types';

/**
 * Returns local calendar YYYY-MM-DD in Asia/Kolkata timezone (avoids 00:00-05:29 AM UTC drift).
 */
export function getIstDateStr(date: Date = new Date()): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Returns YYYY-MM month string in Asia/Kolkata timezone.
 */
export function getIstMonthStr(date: Date = new Date()): string {
  return getIstDateStr(date).slice(0, 7);
}

/**
 * Parses a YYYY-MM-DD string as local midnight (never UTC midnight).
 */
export function parseLocalDate(dateStr?: string | null): Date | null {
  if (!dateStr) return null;
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d);
  return isNaN(dt.getTime()) ? null : dt;
}

/**
 * Computes worked hours between two HH:MM[:SS] strings.
 * Wraps across midnight (+24h) when checkOutTime < checkInTime (night shifts).
 */
export function computeWorkedHours(
  checkInTime?: string | null,
  checkOutTime?: string | null
): number | null {
  if (!checkInTime || !checkOutTime) return null;
  const inParts = String(checkInTime).split(':').map(Number);
  const outParts = String(checkOutTime).split(':').map(Number);
  if (inParts.length < 2 || outParts.length < 2 || inParts.some(isNaN) || outParts.some(isNaN)) {
    return null;
  }
  const inSecs = inParts[0] * 3600 + inParts[1] * 60 + (inParts[2] || 0);
  const outSecs = outParts[0] * 3600 + outParts[1] * 60 + (outParts[2] || 0);
  const diffSecs = outSecs >= inSecs ? outSecs - inSecs : (outSecs + 86400) - inSecs;
  return parseFloat((diffSecs / 3600).toFixed(2));
}

export function generateMonthOptions(startYear: number, startMonth: number): string[] {
  const options: string[] = [];
  const [currentYear, currentMonth] = getIstMonthStr().split('-').map(Number);

  for (let year = currentYear; year >= startYear; year--) {
    const endMonth = year === currentYear ? currentMonth : 12;
    const beginMonth = year === startYear ? startMonth : 1;

    for (let month = endMonth; month >= beginMonth; month--) {
      const monthStr = month < 10 ? `0${month}` : `${month}`;
      options.push(`${year}-${monthStr}`);
    }
  }

  return options;
}

export function formatMonth(monthString: string, language: Language): string {
  if (!monthString) return '';
  const parts = monthString.split('-');
  if (parts.length !== 2) return monthString;

  const year = parts[0];
  const monthNum = parseInt(parts[1], 10);

  const monthKeys = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'
  ];

  const monthKey = monthKeys[monthNum - 1];
  const translatedMonth = translations[language][monthKey] || monthKey;

  return `${translatedMonth} ${year}`;
}
