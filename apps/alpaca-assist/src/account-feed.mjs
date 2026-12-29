import { quotes } from './markets.mjs';
import { auth } from './equity-study.mjs';

const origin = 'https://data.alpaca.markets';
const check = ok => { if (!ok) throw Error('invalid-account-feed'); };

async function capture({ current,secret,universe,start,pending,fetchImpl=fetch }) {
  if (!universe?.panel?.length || universe.at > start || start-universe.at > 36*3600000)
    return { status:'Waiting for a current issuer universe' };
  const hosts = { paper:'https://paper-api.alpaca.markets', live:'https://api.alpaca.markets' };
  check(Object.hasOwn(hosts,secret.environment));
  const signal = AbortSignal.timeout(15000);
  async function read(url) {
    await current();
    const response = await fetchImpl(new URL(url),{ method:'GET',redirect:'error',headers:auth(secret),signal });
    check(response.ok && response.body);
    let length = 0;
    const parts = [];
    for await (const chunk of response.body) {
      length += chunk.length;
      check(length <= 1024*1024);
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts));
  }
  const session = await read(hosts[secret.environment]+'/v2/clock');
  check(Math.abs(Date.parse(session.timestamp)-start)<60000 && typeof session.is_open === 'boolean');
  if (!session.is_open && !pending) return { status:'IEX · regular session closed',session };
  const rows = universe.panel.filter(r=>!pending || pending.some(p=>p.symbol===r.symbol && p.group===String(r.cik)));
  if (pending && !rows.length) return { status:'Pending listings changed',evidence:{ rows,session,packet:{ quotes:{} } } };
  check(rows.length >= (pending ? 1 : 3) && rows.length <= 100 &&
    rows.every(r=>/^[A-Z]{1,5}$/u.test(r.symbol) && r.symbol!=='SPY' && r.cik && r.exchange && Number.isFinite(r.forecast)));
  const symbols = rows.map(r=>r.symbol);
  check(new Set(symbols).size === symbols.length);
  const packet = await read(origin+'/v2/stocks/quotes/latest?feed=iex&symbols='+encodeURIComponent(symbols.join(',')));
  check(packet?.quotes && Object.keys(packet.quotes).every(key=>symbols.includes(key)));
  return { evidence:{ rows,packet,session,catalog:universe.id } };
}

function decode({ evidence:{ rows,packet,session },at }) {
  const selected = new Map(rows.map(r=>[r.symbol,{ ...r,lot:1 }]));
  const panel = quotes(packet,selected,false);
  return { quotes:panel,enter:session.is_open && Date.parse(session.next_close)>at+75*60000 };
}
export const accountFeed = { capture,decode };
