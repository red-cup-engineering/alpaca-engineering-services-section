import test from 'node:test';
import assert from 'node:assert/strict';
import { fitRidgeDesign, fitDeterministicRidge, predictDeterministicRidge } from '@red-cup-engineering/deterministic-ridge-fit-service';

test('an explicit intercept is penalized and preserves the frozen experiment coefficients', () => {
  assert.deepEqual(fitRidgeDesign({rows:[[1],[1]],targets:[2,4]}),[2]);
  const rows = Array.from({length:4},(_,i)=>[1,Math.sin(i+5)*5,Math.sin(i+7)*5]);
  const targets = rows.map((_,i)=>Math.cos(i)-0.12);
  assert.deepEqual(fitRidgeDesign({rows,targets}),
    [-0.08025231063485261,-0.16901053427581408,0.052852502013719244]);
  assert.throws(()=>fitRidgeDesign({rows,targets:[0]}));
  assert.throws(()=>fitRidgeDesign({rows:[[1],[1,2]],targets:[0,1]}));
  assert.throws(()=>fitRidgeDesign({rows:[[NaN]],targets:[0]}));
});

test('standardized ridge adds its own unpenalized intercept', () => {
  const model = fitDeterministicRidge({samples:[{features:[1],target:2},{features:[1],target:4}]});
  assert.equal(predictDeterministicRidge(model,[1]),3);
});
