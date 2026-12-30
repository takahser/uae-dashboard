// Maps raw quote objects from public/data-market.json into the shape the
// market panel consumes. `stale` is true when the last fetch for a symbol
// failed and the values are carried over from the previous run.
export function mapQuotes(quotes) {
  if (!quotes || typeof quotes !== 'object') return {};
  const mapped = {};
  for (const [sym, q] of Object.entries(quotes)) {
    if (!q || typeof q !== 'object') continue;
    mapped[sym] = {
      symbol: q.symbol,
      price: q.price,
      change: q.change,
      changePercent: q.changePercent,
      previousClose: q.previousClose,
      name: q.name,
      source: q.source,
      note: q.note,
      stale: q.stale === true,
    };
  }
  return mapped;
}
