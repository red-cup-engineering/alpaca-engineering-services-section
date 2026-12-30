import { strategyProgramLots } from './synthesis.mjs';
import { assayStrategyProgram } from './strategy-program-candidate-assay.mjs';
import { inferRegressionTree } from '@red-cup-engineering/computer-inference-engine/regression-tree';
import { makeNiUri } from '@red-cup-engineering/semiotic-content-address-system';

const provider='urn:local:cart-regression-v1';
const identify = value => makeNiUri(Buffer.from(JSON.stringify(value)));
function expression(node) {
  if (Number.isFinite(node)) return String(node);
  return '(input.x['+node.feature+']<='+node.threshold+'?'+expression(node.below)+':'+expression(node.above)+')';
}

// A single local author. Only finite, fitted splits and scores enter the
// source. Consumers evaluate the tree as data and never import the source.
export function synthesizeRegressionProgram({subject,features,groups,failures,incumbent,generation,tests,depth}) {
  const facts={subject,features,groups,depth};
  const request={customerActor:'urn:research:'+subject,contextProduct:identify(facts),
    incumbentProgram:identify(incumbent),acceptanceSuite:identify(tests),
    abi:'export function decide(input) -> plain JSON target scores or weights',
    populationSize:1,maxTokensPerCandidate:1024,maximumWallClockMs:2000,generation,
    evidenceFacts:[facts],allowedFeatureDependencies:features,failureHistory:failures};
  const lots=strategyProgramLots(request);
  const {value:lot}=lots.next();
  const context=JSON.parse(lot.context);
  const [data]=context.evidenceFacts;
  const rows=data.groups.flatMap(g=>g.rows);
  const result=inferRegressionTree({request:lot.workLotId,subject:data.subject,rows,depth:data.depth,
    observedAt:new Date(data.groups.at(-1).at).toISOString(),minimum:Math.max(4,Math.ceil(rows.length/24))});
  const {tree,width}=JSON.parse(result.message.content);
  if (width!==features.length || typeof tree==='number') return null;
  const strategySource='export function decide(input){return {score:'+expression(tree)+'}}';
  const output=lots.next({provider,resultNi:result.id,candidate:{strategySource,falsifiers:tests}});
  if (!output.done || output.value.candidates.length!==1) throw Error('local-population-invalid');
  const entry=output.value.candidates[0];
  const assay=assayStrategyProgram({source:entry.candidate.strategySource,authorActor:entry.provider});
  if (!assay.admitted) throw Error('local-program-refused');
  return {version:1,tree,model:result.model,call:result.call,result:entry.receipt,context:request.contextProduct,
    program:assay.source,author:entry.provider,source:strategySource,falsifiers:entry.candidate.falsifiers,
    through:data.groups.at(-1).at,rows:rows.length,depth,generation};
}
