import { chartOrigin } from '@red-cup-engineering/financial-brokerage-engine/bars';
import { fundOrigin,volumeOrigin } from '@red-cup-engineering/financial-brokerage-engine/equity-evidence';
import {inquiryReport,indexOrigin,catalogOrigin,labor,philadelphia,observeLiquidity} from '@red-cup-engineering/financial-brokerage-engine/investigations';
import { currentStocks, minutePrices, stockReportWithVolume } from './current-stocks.mjs';
import {stockInvestigations,pricingOrigin} from './issuer-pricing.mjs';
import { issuerDrivers } from './issuer-drivers.mjs';
import { researchReport } from '@red-cup-engineering/financial-brokerage-engine/source-research';
import { rates, snapshot, treasury } from './rates.mjs';
import { economicReport } from '@red-cup-engineering/financial-brokerage-engine/economic-research';
import { revenueStudy, revenueReport } from './revenue-study.mjs';
import { fit, unit, digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import {timingStudy,informationReport,kraken} from '@red-cup-engineering/financial-brokerage-engine/information';
import {cryptoSignals,stockInformation} from './information.mjs';
import { stockSearch } from './stock-search.mjs';
import { regularWindow } from './issuer-pricing.mjs';
import { marketFrame,seek,searchResults,observe,portfolioReport } from '@red-cup-engineering/financial-brokerage-engine/portfolio';

import { rankingReport, refreshChallenger, researchHypotheses } from '@red-cup-engineering/financial-brokerage-engine/ranking';
import { archivedStocks, issuerPanel, dailyStocks,stockReport } from './daily-stocks.mjs';
import { intradayStocks, intradayReport, stockOrigins, stockRedirect } from './intraday.mjs';
import { deepen,recoverSweep,usBars, usReport, barOrigin, barChanges, archivedChanges } from './us-bars.mjs';
import { insiderFilings,filingReport } from './insider-filings.mjs';
import { settlementPrices } from './settlement-prices.mjs';
import { issuerReturns } from './issuer-returns.mjs';
import { advanceMargins, marginReport } from './margin-search.mjs';

import { alpacaEvents } from './events.mjs';
const sec = 'https://data.sec.gov', feed = 'https://data.alpaca.markets';
const revenue = ['RevenueFromContractWithCustomerExcludingAssessedTax','Revenues'];
const income = 'OperatingIncomeLoss';
const day = 86400000;
const clamp = v => Math.min(1,Math.max(-1,v));
const valid = ok => { if (!ok) throw Error('invalid-xbrl'); };
const supported = new Set(['Nasdaq','NYSE','CBOE','TXSE']);
const lots = { BTC: 0.0001, ETH: 0.001, SOL: 0.01, LTC: 0.1, LINK: 0.1, DOGE: 10, AVAX: 0.1,
  SHIB: 100000, BCH: 0.01, BAT: 10, CRV: 1, SUSHI: 1, UNI: 1, XRP: 1, DOT: 1, AAVE: 0.01,
  XTZ: 1, GRT: 10, YFI: 0.001, USDC: 1, USDT: 1, ADA: 1 };

function quarters(at) {
  // Full calendar frames with an 80-day reporting allowance. SEC frames
  // can contain later restatements. Receipt time is the sole as-of boundary.
  const d = new Date(at - 80 * day);
  const end = d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3) - 1;
  return Array.from({ length: 12 }, (_,i) => {
    const n = end - 11 + i;
    return 'CY' + Math.floor(n / 4) + 'Q' + (n % 4 + 1);
  });
}
export function comparable(a,b) {
  if (!a || !b || a.tag !== b.tag || Math.abs((a.end - b.end) / day - 365) > 12 ||
      Math.abs(a.days - b.days) > 8) return null;
  const growth = a.sales / b.sales - 1, margin = a.op / a.sales, delta = margin - b.op / b.sales;
  const eligible = Math.min(a.sales,b.sales) >= 10000000 && Math.abs(margin) <= 1 &&
    Math.abs(b.op / b.sales) <= 1 && Math.abs(growth) <= 1;
  return { eligible, growth, margin, delta, x: [1, clamp(growth), clamp(margin), clamp(delta),
    clamp(growth) * clamp(delta)] };
}
async function frame(read, q) {
  const facts = new Map();
  for (const tag of [income,...revenue]) {
    const { data: packet } = await read(sec + '/api/xbrl/frames/us-gaap/' + tag + '/USD/' + q + '.json');
    valid(packet.tag === tag && packet.ccp === q && packet.taxonomy === 'us-gaap' &&
      packet.uom === 'USD' && packet.pts === packet.data.length && packet.pts > 0);
    const seen = new Set();
    for (const f of packet.data) {
      valid(Number.isSafeInteger(f.cik) && !seen.has(f.cik));
      seen.add(f.cik);
      const end = Date.parse(f.end), days = (end - Date.parse(f.start)) / day + 1;
      if (!(days >= 75 && days <= 105 && Number.isFinite(f.val)) || !f.accn) continue;
      if (tag === income) facts.set(f.cik,{ op: f.val, end, days, filing: f.accn });
      else {
        const r = facts.get(f.cik);
        if (r && !r.tag && r.end === end && r.days === days && f.val > 0 && r.filing === f.accn)
          Object.assign(r,{ sales: f.val, tag });
      }
    }
  }
  for (const [k,f] of facts) if (!f.tag) facts.delete(k);
  return facts;
}
const predict = (beta,x) => beta.reduce((s,b,i) => s + b * x[i], 0);
export function panelModel(frames, periods, groups) {
  // Train on all comparable CIKs, including names no longer in the listing
  // directory. The current directory is used only for the forward watchlist.
  const pairs = frames.map((m,i) => {
    const rows = new Map();
    if (i >= 4) for (const [cik,a] of m) {
      const pair = comparable(a,frames[i-4].get(cik));
      if (pair) rows.set(cik,pair);
    }
    return rows;
  });
  const train = [], evaluation = [];
  let beta;
  for (let i = 4; i < pairs.length - 1; i++) {
    const test = i >= pairs.length - 4;
    if (test && !beta) {
      if (train.length < 100) throw Error('short-training-panel');
      beta = fit(train,5);
    }
    const labels = [];
    let count = 0, squared = 0, prior = 0, persistence = 0;
    for (const [cik,r] of pairs[i]) {
      const next = pairs[i+1].get(cik);
      if (!r.eligible || !next || Math.abs((frames[i+1].get(cik).end - frames[i].get(cik).end) / day - 91) > 15) continue;
      const target = clamp(next.delta);
      if (groups) labels.push([r.x,target]);
      if (!test) train.push({ x: r.x, target, prior: 0 });
      else {
        squared += (target - predict(beta,r.x)) ** 2;
        prior += target ** 2;
        persistence += (target - clamp(r.delta)) ** 2;
        count++;
      }
    }
    if (groups) groups.push({ at:periods[i+1],rows:labels });
    if (test) {
      if (!count) throw Error('empty-evaluation-panel');
      evaluation.push({ target: periods[i+1], count, mse: squared / count, flat: prior / count, persistence: persistence / count });
    }
  }
  return { beta, training: train.length, evaluation, pairs: pairs.at(-1) };
}

async function discover({ at, read, catalog, research }) {
  const { data: listing } = await read('https://www.sec.gov/files/company_tickers_exchange.json');
  valid(listing.fields.join(',') === 'cik,name,ticker,exchange');
  const listed = new Map();
  for (const [cik,name,ticker,exchange] of listing.data) {
    if (supported.has(exchange) && /^[A-Z][A-Z.-]{0,9}$/u.test(ticker) && !listed.has(cik))
      listed.set(cik,{ name, symbol: ticker, exchange });
  }
  const periods = quarters(at), frames = [];
  let received = at;
  const capture = async url => {
    const page = await read(url);
    received = page.at ?? received;
    return page;
  };
  for (const q of periods) frames.push(await frame(capture,q));
  const groups = [];
  const { pairs, ...model } = panelModel(frames,periods,groups);
  const rows = [];
  let comparable = 0;
  for (const [cik,r] of pairs) {
    if (!listed.has(cik)) continue;
    comparable++;
    if (!r.eligible) continue;
    const current = frames.at(-1).get(cik), previous = frames.at(-5).get(cik);
    const listing = listed.get(cik);
    const identity = digest([cik,listing.symbol,listing.exchange]);
    rows.push({ cik, ...listing, identity, observedAt:received, growth: r.growth, margin: r.margin, change: r.delta,
      forecast: predict(model.beta,r.x), filing: current.filing, prior: previous.filing,
      periodEnd: current.end, tag: current.tag, sales: current.sales, operatingIncome: current.op });
  }
  rows.sort((a,b) => b.forecast - a.forecast || a.cik - b.cik);
  valid(rows.length > 0);
  const result = { at, periods, listed: listed.size, comparable, rows, model };
  result.margins = advanceMargins({ prior:catalog?.margins, period:periods.at(-1),
    at:received, source:research, groups, pairs, frame:frames.at(-1), rows });
  if (result.margins?.active?.eligible) {
    const predictions = new Map(result.margins.active.predictions.map(([cik,end,tag,,value]) => [cik,{ end,tag,value }]));
    for (const row of rows) {
      const frozen = predictions.get(row.cik);
      if (frozen?.end === row.periodEnd && frozen.tag === row.tag) {
        row.forecast = frozen.value;
        row.trial = result.margins.active.id;
      }
    }
    rows.sort((a,b) => b.forecast-a.forecast || a.cik-b.cik);
  }
  return result;
}
export function quotes(packet, selected, crypto) {
  if (!packet.quotes) throw Error('missing-quote-panel');
  const out = [];
  for (const [key,q] of Object.entries(packet.quotes)) {
    const meta = selected.get(key);
    if (!meta) throw Error('wrong-quote-symbol');
    const { symbol, lot } = meta;
    if (![q.ap,q.bp,q.bs,q.as].every(v => Number.isFinite(v) && v > 0)) continue;
    const ask = Math.ceil(q.ap * unit * lot);
    out.push({ symbol, group: String(meta.cik ?? key), sector: meta.exchange ?? meta.sector ?? 'crypto',
      rule:crypto ? key + ':' + lot : digest([key,String(meta.cik),meta.exchange,lot]),
      bid: Math.floor(q.bp * unit * lot), ask, buySize: q.bs / lot, sellSize: q.as / lot, time: Date.parse(q.t),
      signal: meta.forecast ?? 0, fee: Math.ceil(ask * (crypto ? 0.0025 : 0.0001)) });
  }
  return out;
}
const cryptoPath=feed+'/v1beta3/crypto/us/latest/quotes?symbols=';
const cryptoFrame=(page,rows)=>marketFrame(page.at,rows.map(q=>({...q,source:page.id})));
export function cryptoHistory(earlierSamples) {
  const frames=[];
  for(const old of [...earlierSamples('search')].slice(-252)) {
    const page=old.pages.find(p=>!p.failed && p.url.startsWith(cryptoPath));
    if(!page) continue;
    const data=old.decode(page);
    let rows;
    try {rows=quotes(data,cryptoLots(),true);} catch {continue;}
    frames.push(cryptoFrame(page,rows));
  }
  return frames;
}
function cryptoLots() {
  return new Map(Object.entries(lots).map(([symbol,lot]) => [symbol + '/USD',{symbol, lot}]));
}
async function sample({ read, state, catalog, feeds, research, at, earlierSamples, archive }) {
  const result = { information:state?.information,alpha:state?.alpha, crypto:state?.crypto ?? null, stocks:state?.stocks ?? null,
    equityFeed:'No deployment stock feed', gaps:[] };
  async function collect(stream, work) {
    try { result[stream] = await work(); }
    catch (error) {
      if (error.message !== 'feed-unavailable') throw error;
      result.gaps.push({ stream,at, retryAfter:at + 300000 });
    }
  }
  async function packet(url) {
    const response = await read(url).catch(() => null);
    if (!response?.data?.quotes) throw Error('feed-unavailable');
    return response;
  }
  if (feeds.equities && catalog) await collect('stocks',async () => {
    const listings = new Map(catalog.rows.map(r => [r.symbol,r]));
    const wanted = new Map();
    const names = [...catalog.rows.slice(0,100), ...catalog.rows.slice(-100)];
    for (const r of names) wanted.set(r.symbol,{ ...r,lot:1 });
    for (const prior of state?.stocks?.pending?.rows ?? []) {
      const current = listings.get(prior.symbol);
      if (!current || String(current.cik) !== prior.group) {
        wanted.delete(prior.symbol);
        result.gaps.push({ stream:'stocks',reason:'listing changed or missing',symbol:prior.symbol,at });
      } else wanted.set(prior.symbol,{ ...current,lot:1 });
    }
    const rows = [];
    let now = at;
    for (let i = 0; i < wanted.size; i += 100) {
      const symbols = [...wanted.keys()].slice(i,i+100).join(',');
      const page = await packet(feed + '/v2/stocks/quotes/latest?feed=iex&symbols=' + encodeURIComponent(symbols));
      now = page.at;
      rows.push(...quotes(page.data,wanted,false));
    }
    const parts = new Intl.DateTimeFormat('en-US',{ timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit' });
    const hour = Number(parts.format(now));
    result.equityFeed = 'IEX deployment feed';
    return observe(state?.stocks, rows, now, hour >= 10 && hour < 14 && now - catalog.at < 36 * 3600000,
      { ...research, stream:'stocks' });
  });
  if (feeds.equities && catalog)
    result.issuers = await issuerReturns(state?.issuers,catalog,at,read);
  await collect('crypto',async () => {
    const crypto=cryptoLots();
    const evidence=feeds.usBars && read.sent && earlierSamples?await cryptoSignals(state?.information,crypto,feed,read):null;
    const response=await packet(cryptoPath+[...crypto.keys()].join(','));
    const rows=quotes(response.data,crypto,true);
    const frame=cryptoFrame(response,rows);
    if(evidence) {
      const book={rows:frame.rows.map(q=>({...q,sent:read.sent()})),at:frame.at};
      result.information=timingStudy(state?.information,'crypto',book,()=>cryptoHistory(earlierSamples),evidence);
    }
    if(feeds.usBars && earlierSamples) result.alpha=await seek(state?.alpha,'crypto',frame,()=>cryptoHistory(earlierSamples));
    return observe(state?.crypto, rows, response.at,true,
      { ...research,stream:'crypto' });
  });
  result.settlements = await settlementPrices(state?.settlements,at,read);
  if (result.settlements.status !== 'Current release')
    result.gaps.push({ stream:'SEC settlement prices',reason:result.settlements.status,retryAfter:result.settlements.retryAt });
  if (catalog) {
    result.filings = await insiderFilings(state?.filings,catalog,at,read);
    if (result.filings.status === 'Daily index unavailable')
      result.gaps.push({ stream:'Form 4',reason:result.filings.status,retryAfter:result.filings.next });
  }
  const frames=[];
  result.daily=await dailyStocks(state?.daily,at,read,f=>frames.push(snapshot(f)));
  if (!result.daily.study.archive && earlierSamples && state?.daily?.date) {
    const archive=archivedStocks(state.daily,earlierSamples);
    if (archive) result.daily={...result.daily,study:{...result.daily.study,archive}};
  }
  const issuers=issuerPanel(state?.daily?.issuers,result.daily,catalog,at);
  if (issuers) result.daily={...result.daily,issuers};
  refreshChallenger(result.daily.study,at);
  await researchHypotheses(result.daily.study,Math.max(at,result.daily.received ?? 0));
  if (feeds.usBars) {
    result.rates=await rates(state?.rates,result.daily,state?.daily,frames,at,read,earlierSamples);
    const pages=[];
    result.revenue=await revenueStudy(state?.revenue,catalog,result.daily,at,read,row=>pages.push(row));
    result.discovery=await issuerDrivers(state?.discovery,pages,result.rates.frames,catalog,result.daily,at,read);
    result.investigations=await stockInvestigations(state?.investigations,pages,result.daily,result.rates.frames,catalog,at,read,archive,minutePrices);
    if(!result.investigations.seeded) {
      observeLiquidity(result.investigations,archivedChanges(earlierSamples,at));
      result.investigations.seeded=true;
    }
    const directory=result.investigations.network?.directory;
    const universe=directory && directory.expires>at && archive?{rows:archive(directory.id).data
      .filter(([cik,name,symbol,exchange])=>Number.isSafeInteger(cik) && supported.has(exchange) && /^[A-Z]{1,5}$/u.test(symbol))
      .map(([cik,name,symbol,exchange])=>({cik,symbol,exchange,identity:digest([cik,symbol,exchange])}))}:catalog;
    result.currentStocks=await currentStocks(state?.currentStocks,at,universe,result.daily,read);
    if(read.sent && universe && archive)
      result.stockInformation=await stockInformation(state?.stockInformation,universe,result.currentStocks,at,read,archive,result.filings?.notices);
    result.us=await usBars(recoverSweep(state?.us,earlierSamples,at),at,universe,result.daily,read,
      sheet=>observeLiquidity(result.investigations,barChanges(sheet)));
    result.stockAlpha=await stockSearch(state?.stockAlpha,at,universe,result.daily,read,earlierSamples);
    await deepen(result.us,at,universe,read,archive,regularWindow(at)?16:208);
    if (result.us.failed) result.gaps.push({stream:'US five-minute bars',reason:result.us.failed+' unavailable',retryAfter:result.us.retry});
  }
  if (feeds.intraday) {
    result.intraday=await intradayStocks(state?.intraday,at,read);
    if (result.intraday.status==='Capture incomplete')
      result.gaps.push({stream:'Tradegate',reason:result.intraday.status,retryAfter:result.intraday.retry});
  }
  if (result.daily.status!=='Awaiting next trading date')
    result.gaps.push({ stream:'Daily US stocks',reason:result.daily.status,retryAfter:result.daily.next });
  if (!feeds.equities) result.equityFeed=result.daily.count ?
    'Daily US fund valuations through '+result.daily.date : 'Daily US stock data unavailable';
  if (result.gaps.some(g => g.stream === 'stocks' && !g.symbol)) result.equityFeed = 'Deployment stock feed unavailable';
  return result;
}
function report({ catalog, state }) {
  return { title: 'Operating margin research', information:[state?.stockInformation,state?.information].map(informationReport).filter(Boolean), alpha:[state?.stockAlpha,state?.alpha].map(searchResults).filter(Boolean), coverage: { listed: catalog?.listed ?? 0, comparable: catalog?.comparable ?? 0, eligible: catalog?.rows.length ?? 0,
    quarters: catalog?.periods.length ?? 0, feedGaps:state?.gaps ?? [], crypto: state?.crypto?.available ?? 0 },
    panel: catalog && [...new Map([...catalog.rows.slice(0,50), ...catalog.rows.slice(-50)]
      .filter(r=>/^[A-Z]{1,5}$/u.test(r.symbol) && r.symbol!=='SPY')
      .map(({symbol,cik,exchange,forecast})=>[symbol,{symbol,cik,exchange,forecast}])).values()],
    selection: catalog?.rows.filter(r => r.forecast > 0 && /^[A-Z]{1,5}$/u.test(r.symbol))
      .sort((a,b) => b.sales - a.sales || a.cik - b.cik).slice(0,32)
      .map(({ symbol, cik, forecast, filing, identity, observedAt }) => ({ symbol, cik, forecast, filing, identity, observedAt })),
    investigations:inquiryReport(state?.investigations),discoveryResearch:researchReport(state?.discovery),economics:economicReport(state?.rates),revenue:revenueReport(state?.revenue),currentStocks:stockReportWithVolume(state?.currentStocks),us:usReport(state?.us),intraday:intradayReport(state?.intraday),stockStudy:stockReport(state?.daily), ranking:rankingReport(state?.daily?.study),
    settlements:state?.settlements,filings:filingReport(state?.filings),
    returns:state?.issuers && { start:state.issuers.cohort?.at, count:state.issuers.cohort?.names.length,
      last:state.issuers.last,retryAt:state.issuers.retryAt },
    marginResearch:marginReport(catalog?.margins), model: catalog?.model, periods: catalog?.periods, leaders: catalog?.rows.slice(0,12),
    laggards: catalog?.rows.slice(-12).reverse(), equityFeed: state?.equityFeed,
    portfolios: { crypto: portfolioReport(state?.crypto), stocks: portfolioReport(state?.stocks) } };
}
export const alpacaMarkets = { id: 'alpaca', events:alpacaEvents(feed,lots), redirect:stockRedirect, timeout:url=>url.origin===kraken || url.pathname.includes('browse-edgar') || url.pathname.endsWith('/trades') ? 6500 : [volumeOrigin,catalogOrigin,philadelphia].includes(url.origin)?14000:url.pathname.startsWith('/Archives/edgar/')?16000:[chartOrigin,indexOrigin,pricingOrigin].includes(url.origin)?6500:url.origin===barOrigin ? 9000 : url.pathname.startsWith("/api/xbrl/company") ? 6500 : 30000, origins: [kraken,chartOrigin,volumeOrigin,catalogOrigin,labor,philadelphia,indexOrigin,pricingOrigin,treasury,barOrigin,sec,'https://www.sec.gov',feed,fundOrigin,...stockOrigins],
  refresh: 86400000, needsDiscovery:catalog => !catalog.margins ||
    !catalog.rows?.length || catalog.rows.some(r=>!r.identity || !Number.isSafeInteger(r.observedAt)),
  discover, sample, report };
