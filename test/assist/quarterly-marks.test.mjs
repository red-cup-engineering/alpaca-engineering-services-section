import test from 'node:test';
import assert from 'node:assert/strict';
import { decimal, evaluate, holdings, score, select } from '../../src/assist/research/quarterly-marks.mjs';

const marks = entries => new Map(entries.map(([k,v]) => [k,decimal(String(v))]));
test('missing and extreme marks remain in the denominator and the hurdle is strict', () => {
  const keys = [...'ABCDE'];
  const start = marks(keys.map(k => [k,10]));
  const result = score(keys,start,marks([['A',11],['C',4],['D','10.050'],['E','10.0500000000000001']]));
  assert.deepEqual(result,{ count:5,wins:2,missing:1,extreme:1,lower:2/5,upper:4/5 });
  assert.throws(() => holdings(Buffer.from('changed'),{sha256:'wrong'}),/changed source/);
});
test('ranking uses disclosed reports and keeps vanished selections', () => {
  const keys = Array.from({length:30},(_,i) => i);
  const old = marks(keys.map(k => [k,100])), recent = marks(keys.map(k => [k,100+k]));
  assert.deepEqual(select(old,recent)[1],[27,28,29]);
  const sources = ['2025-03-31','2025-06-30','2025-09-30','2025-12-31'].map((period,i) => ({
    period,accession:period,accepted:['2025-05-01','2025-10-01','2025-11-01','2026-02-01'][i] }));
  const panels = [old,recent,old,new Map([...recent].slice(0,27))];
  assert.throws(() => evaluate(sources,panels),/lookahead/);
  sources[1].accepted = '2025-09-01';
  assert.equal(evaluate(sources,panels).periods[0].selected.missing,3);
});
