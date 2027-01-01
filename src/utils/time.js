const IRAN_OFFSET = 3.5 * 60 * 60 * 1000;

const persianCalendar = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Iran is fixed at UTC+03:30. Returns { date: '2027-01-01', persianDate: '1405/10/11', time: '18:45' }.
export function iranTime(date) {
  const local = new Date(new Date(date).getTime() + IRAN_OFFSET);
  const iso = local.toISOString();
  const { year, month, day } = Object.fromEntries(
    persianCalendar.formatToParts(local).map(({ type, value }) => [type, value]),
  );
  return { date: iso.slice(0, 10), persianDate: `${year}/${month}/${day}`, time: iso.slice(11, 16) };
}
