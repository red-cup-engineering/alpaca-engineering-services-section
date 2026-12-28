import { listenInvitedAssist } from '@red-cup-engineering/assist/web/invited-host';
import { createAlpacaAssistHostedApplication } from '../src/application.mjs';

const listener = await listenInvitedAssist(createAlpacaAssistHostedApplication(), Number(process.env.PORT));
console.log('Alpaca ASSIST listening on 127.0.0.1:' + listener.port);
