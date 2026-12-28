import test from 'node:test';
import assert from 'node:assert/strict';
import { alpacaAssistTools } from '../src/application.mjs';
import { alpacaAssistBindingReference } from '@red-cup-engineering/alpaca-engine/assist-account';

test('the account tool uses only the verified subject and projects private evidence', async () => {
  let reads = 0;
  const tools = alpacaAssistTools({
    async observe(request) {
      reads++;
      assert.deepEqual(request, { bindingReference: alpacaAssistBindingReference('person') });
      return { id: 'record', account: { payload: { cash: '10', account_number: 'private' } },
        positions: { payload: [{ symbol: 'SAMPLE', qty: '4', account_id: 'private' }] } };
    },
  });
  const account = tools.find(tool => tool.operation.id === 'alpaca_account');
  await assert.rejects(account.handler({ principal: { id: 1, subject: 'person' } }), /verified/);
  const principal = { id: 1, subject: 'person', verifiedIdentity: {
    issuer: 'https://accounts.google.com', subject: 'person', emailVerified: true } };
  const result = await account.handler({ principal }, { bindingReference: 'other' });
  assert.equal(reads, 1);
  assert.equal(result.data.account.cash, '10');
  assert.equal(result.data.positions[0].quantity, '4');
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
