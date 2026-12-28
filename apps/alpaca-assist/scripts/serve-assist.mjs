import { listenInvitedAssist } from '@red-cup-engineering/assist/web/invited-host';
import { createAlpacaAssistHostedApplication } from '../src/application.mjs';
import { runFinancialService } from '@red-cup-engineering/assist/web/financial-research';

await runFinancialService(createAlpacaAssistHostedApplication(), listenInvitedAssist, Number(process.env.PORT), process.argv[2]);
