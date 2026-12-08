// Timezone helpers without dependencies.
export function tzOffsetMs(date, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(date.getTime() / 1000) * 1000;
}
export function localParts(date, tz) {
  const d = new Date(date.getTime() + tzOffsetMs(date, tz));
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
/** Local wall-clock time in tz → UTC Date. */
export function zonedToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi);
  let off = tzOffsetMs(new Date(guess), tz);
  let t = guess - off;
  const off2 = tzOffsetMs(new Date(t), tz); // DST edge correction
  if (off2 !== off) t = guess - off2;
  return new Date(t);
}
export function isValidTz(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } }

/** Next free queue slot after `from`. slots: [{weekday, minute_of_day}], taken: Set of ISO strings. */
export function nextQueueSlot(slots, tz, taken, from = new Date()) {
  if (!slots.length) return null;
  const start = localParts(from, tz);
  for (let day = 0; day < 60; day++) {
    const base = new Date(Date.UTC(start.y, start.mo, start.d + day));
    const wd = base.getUTCDay();
    const todays = slots.filter((s) => s.weekday === wd).sort((a, b) => a.minute_of_day - b.minute_of_day);
    for (const s of todays) {
      const t = zonedToUtc(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), Math.floor(s.minute_of_day / 60), s.minute_of_day % 60, tz);
      if (t.getTime() > from.getTime() + 60000 && !taken.has(t.toISOString())) return t;
    }
  }
  return null;
}
