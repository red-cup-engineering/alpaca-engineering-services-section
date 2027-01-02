import { alpacaMarkets } from './markets.mjs';

export const alpacaPublic = Object.freeze({
  id: 'alpaca', name: 'Alpaca',
  dataAccess({ ALPACA_DATA_KEY_ID:key, ALPACA_DATA_SECRET_KEY:secret }) {
    return { feeds:{ intraday:true,usBars:true, equities:Boolean(key && secret) }, headers(url) {
      if (url.origin!=='https://data.alpaca.markets' || !url.pathname.startsWith('/v2/stocks/')) return;
      if (!key || !secret) throw Error('missing-deployment-feed');
      return { 'APCA-API-KEY-ID':key, 'APCA-API-SECRET-KEY':secret };
    } };
  },
  market: alpacaMarkets, stream: 'stocks', discoveryMaxAge: 36 * 3600000,
});
