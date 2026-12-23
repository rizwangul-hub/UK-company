/** Escape user text so characters like "(" or "+" are searched literally instead of crashing the query. */
export const escapeRegex = (s) => String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Last millisecond (UTC) of the given day, so an end date includes everything posted on it. */
export const endOfDayUtc = (date) => {
  const d = new Date(date);
  d.setUTCHours(23, 59, 59, 999);
  return d;
};
