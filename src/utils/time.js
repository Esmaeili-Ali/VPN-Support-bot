const IRAN_OFFSET = 3.5 * 60 * 60 * 1000;

// Iran is fixed at UTC+03:30. Returns { date: '2027-01-01', time: '18:45' }.
export function iranTime(date) {
  const iso = new Date(new Date(date).getTime() + IRAN_OFFSET).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}
