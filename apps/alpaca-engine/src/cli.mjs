#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { openProductionAlpacaBrokerage } from './runtime.mjs';

const usage = 'Usage: alpaca-engine --state-root PATH --custody-root PATH --mandate REFERENCE';

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      'state-root': { type: 'string' },
      'custody-root': { type: 'string' },
      mandate: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values['state-root'] || !values['custody-root']
    || !values.mandate?.trim()) {
    throw new TypeError(usage);
  }

  const brokerage = openProductionAlpacaBrokerage({
    stateRoot: values['state-root'],
    custodyRoot: values['custody-root'],
  });
  const result = await brokerage.runMandatedPortfolio({ mandateReference: values.mandate });
  console.log(JSON.stringify(result));
}

main().catch(error => {
  console.error(error.code === 'ENOENT' ? 'A required Alpaca engine record is missing.' : error.message);
  process.exitCode = 1;
});
