const host = 'https://data.sec.gov';
const lookback = 72 * 3600000;
export const issuerSources = {
  origins: { [host]: () => ({ 'User-Agent': '561 Group Alpaca ASSIST ops@561.group' }) },
  intervals: { [host]: 220 }, sourceBytes: 8000000,
};
const valid = ok => { if (!ok) throw new Error('incomplete-issuer-evidence'); };

export async function issuerEvents(read, symbol, cutoff, issuer) {
  valid(Number.isSafeInteger(issuer) && issuer > 0);
  const cik = String(issuer).padStart(10,'0');
  const { value, receivedAt } = await read(host + '/submissions/CIK' + cik + '.json');
  valid(value.cik === cik && value.tickers.includes(symbol));
  const { accessionNumber, form, acceptanceDateTime, items } = value.filings.recent;
  valid(Array.isArray(form) && form.length > 0 && [accessionNumber, acceptanceDateTime, items]
    .every(column => Array.isArray(column) && column.length === form.length));
  const records = [], seen = new Set();
  let earliest = Infinity;
  for (let i = 0; i < form.length; i++) {
    const accepted = Date.parse(acceptanceDateTime[i]);
    valid(Number.isSafeInteger(accepted) && /Z$/u.test(acceptanceDateTime[i]));
    earliest = Math.min(earliest, accepted);
    if (!['8-K','8-K/A'].includes(form[i]) || accepted > cutoff || accepted < cutoff - 90 * 86400000) continue;
    const accession = accessionNumber[i];
    valid(/^\d{10}-\d{2}-\d{6}$/u.test(accession) && !seen.has(accession) && typeof items[i] === 'string');
    seen.add(accession);
    records.push({ accession, accepted, form: form[i], items: items[i].split(',').map(x => x.trim()).filter(Boolean) });
  }
  valid(earliest <= cutoff - lookback);
  records.sort((a,b) => b.accepted - a.accepted || a.accession.localeCompare(b.accession));
  const window = records.filter(row => row.accepted >= cutoff - lookback);
  return { symbol, cik, receivedAt, latest: records[0] ?? null, window };
}
