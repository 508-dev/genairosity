// Progressive enhancement: rewrite build-time UTC dates as "3 days ago" in the reader's
// clock. Without JavaScript the absolute dates remain. No network requests are made.
const units = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["week", 604_800_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];
const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
for (const time of document.querySelectorAll("time[data-relative]")) {
  const elapsed = Date.parse(time.dateTime) - Date.now();
  if (!Number.isFinite(elapsed)) continue;
  const delta = Math.min(elapsed, 0);
  const [unit, size] = units.find(([, size]) => -delta >= size) ?? units[units.length - 1];
  time.title = time.textContent.trim();
  time.textContent = format.format(Math.round(delta / size), unit);
}
