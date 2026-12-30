import { estimate, propose } from '@red-cup-engineering/financial-brokerage-engine/strategy-search';
import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';

const clip = n => Math.min(1,Math.max(-1,n));
function score(trial,period,pairs,frame,at) {
  let count = 0, error = 0, flat = 0, persistence = 0;
  if (trial.target === period) for (const [cik,end,tag,prior,prediction] of trial.predictions) {
    const next = pairs.get(cik), source = frame.get(cik);
    if (!next || source.tag !== tag || Math.abs((source.end-end)/86400000-91) > 15) continue;
    const realized = clip(next.delta);
    count++;
    error += (realized-prediction)**2;
    flat += realized**2;
    persistence += (realized-prior)**2;
  }
  const missing = trial.predictions.length-count;
  const outcome = count < 100 || count < 0.7*trial.predictions.length ? 'inconclusive' :
    error < Math.min(flat,persistence) ? (trial.replication ? 'replicated' : 'replication required') : 'rejected';
  return { id:trial.id, number:trial.number, name:trial.model.rule.name, at, target:trial.target, count, missing,
    mse:count ? error/count : null, flat:count ? flat/count : null,
    persistence:count ? persistence/count : null, outcome };
}

// A daily refresh may revise a previously seen quarter. The registry keeps
// the first forecast vintage and only scores a later quarter once.
export function advanceMargins({ prior,period,at,source,groups,pairs,frame,rows }) {
  if (prior && prior.period === period) return prior;
  if (prior && prior.period > period) throw Error('period-regression');
  const history = [...(prior?.history ?? [])];
  if (prior?.active) history.push(score(prior.active,period,pairs,frame,at));
  const last = history.at(-1);
  const registry = { period, history:history.slice(-8), screened:prior?.screened ?? 0,
    active:null, action:'Wait for a comparable quarterly panel' };
  if (groups.length < 6 || groups.some(g => g.rows.length < 100) || rows.length < 100) return registry;
  const replication = ['replication required','replicated'].includes(last?.outcome);
  // Keep the exact estimator while evaluating another unseen vintage.
  const proposal = replication ? { model:prior.active.model,board:prior.active.board,
    evidence:prior.active.evidence,split:prior.active.split,screen:prior.active.screen } : propose('margins',groups,history.slice(-3).map(r => r.name),
    last?.outcome === 'rejected' ? 'unstable' : 'initial');
  if (!proposal) return registry;
  const predictions = rows.map(({ cik,periodEnd,tag }) => {
    const pair = pairs.get(cik);
    return [cik,periodEnd,tag,clip(pair.delta),clip(estimate(proposal.model,pair.x))];
  });
  const quarter = Number(period.at(-1)), year = Number(period.slice(2,6));
  const target = 'CY' + (year + Number(quarter === 4)) + 'Q' + (quarter%4+1);
  const spec = { ...proposal, replication, eligible:last?.outcome === 'replicated', at, source, parent:last?.id ?? null, number:(last?.number ?? 0)+1,
    target, predictions, objective:'Lower margin-change MSE than zero change and persistence',
    rationale:replication ? 'Forward replication of unchanged model' : last?.outcome === 'rejected' ? 'Prefer simpler alternatives by worst-quarter performance' :
      'Compare alternative models on later historical quarters' };
  registry.active = { ...spec, id:digest(spec) };
  if (!replication) registry.screened += proposal.board.length;
  registry.action = 'Score the first available ' + target + ' panel against both benchmarks';
  return registry;
}
export function marginReport(registry) {
  if (!registry?.active) return registry;
  const { predictions,board,...rule } = registry.active;
  return { ...registry, active:{ ...rule, companies:predictions.length, winner:board[0], alternatives:board.slice(1,5) } };
}
