// Fixed identifiers for the prospective cohort. Never infer a historical
// listing from today's ticker, or silently replace an issuer on delisting.
const issuers = Object.freeze({
  AAPL: '0000320193', AMD: '0000002488', JPM: '0000019617', MSFT: '0000789019',
});
const host = 'https://data.sec.gov';
const lookback = 72 * 3600000;
export const issuerSources = {
  origins: { [host]: () => ({ 'User-Agent': '561 Group Alpaca ASSIST ops@561.group' }) },
  intervals: { [host]: 220 }, sourceBytes: 8000000,
};
const valid = ok => { if (!ok) throw new Error('incomplete-issuer-evidence'); };

export async function issuerEvents(read, symbol, cutoff) {
  valid(Object.hasOwn(issuers, symbol));
  const cik = issuers[symbol];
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

// This public archive has no access to broker credentials or order routing.
// A signal separately re-reads the selected issuer at its actual cutoff.
export const issuerArchive = {
  ...issuerSources, public: true,
  spec: { version: 1, title: 'SEC issuer observations', kind: 'reference', issuers, lookback, features: [] },
  async collect({ read, startedAt }) {
    const issuers = [];
    for (const symbol of Object.keys(issuerArchive.spec.issuers)) issuers.push(await issuerEvents(read, symbol, startedAt));
    return { skip: 'Issuer filings observed', issuers };
  },
};
