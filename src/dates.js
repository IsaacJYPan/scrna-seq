// One unambiguous date style for the whole app: the month is spelled out, so 03/04 can't be read two ways.
const DATE_TIME = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
const DAY = { year: 'numeric', month: 'short', day: 'numeric' };

function toDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Dec 7, 2026, 3:41 AM" in the viewer's language and time zone; the raw value when it is not a date. */
export function formatDateTime(value) {
  const date = toDate(value);
  return date ? date.toLocaleString(undefined, DATE_TIME) : String(value);
}

/** "Dec 7, 2026" in the viewer's language. */
export function formatDay(value) {
  const date = toDate(value);
  return date ? date.toLocaleDateString(undefined, DAY) : String(value);
}
