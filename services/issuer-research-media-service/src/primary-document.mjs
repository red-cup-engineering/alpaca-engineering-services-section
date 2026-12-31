import { stripHtml } from '@red-cup-engineering/web-source-acquisition-engine/document-text';
import { secOrigin,directoryOrigin } from './economic-drivers.mjs';

const requireValue=(v,reason)=>{if(!v) throw Error(reason);};

// Match the exact report behind the original estimate, even if the directory
// now contains amendments or the next quarter. Never follow document links.
export function primaryReport(q,directory) {
  const [period,accession]=q.filing.split('/');
  const data=directory.data,r=data.filings?.recent;
  requireValue(Number.isSafeInteger(q.cik) && q.cik>0 && Number(data.cik)===q.cik &&
    /^\d{10}-\d{2}-\d{6}$/u.test(accession) && Date.parse(period)===q.end,'issuer-mismatch');
  const i=r.accessionNumber.indexOf(accession);
  requireValue(i>=0 && r.accessionNumber.lastIndexOf(accession)===i && r.reportDate[i]===period &&
    ['10-K','10-Q'].includes(r.form[i]),'filing-mismatch');
  const name=r.primaryDocument[i],published=Date.parse(r.acceptanceDateTime[i]);
  requireValue(/^[a-z0-9][a-z0-9_-]{0,160}\.html?$/iu.test(name) && published>=q.end &&
    published<=q.at && published<=directory.at,'invalid-filing-date-or-path');
  const url=directoryOrigin+'/Archives/edgar/data/'+q.cik+'/'+accession.replaceAll('-','')+'/'+name;
  return {url,accession,published,form:r.form[i],directory:directory.id,sic:data.sic,industry:data.sicDescription};
}

// Retain text and offsets. Estimate the direction from measurements.
const exposures=[
  ['interest rates',/\b(?:interest rates?|variable.rate debt|borrowing costs?)\b/iu,'debt service'],
  ['exchange rate',/\b(?:exchange rates?|foreign currency|currency fluctuations?)\b/iu,'currency translation'],
  ['consumer prices',/\b(?:inflation(?:ary)?|consumer prices?|rising costs?)\b/iu,'pricing power'],
  ['oil prices',/\b(?:crude oil|fuel prices?|fuel costs?|oil prices?)\b/iu,'energy costs'],
  ['employment',/\b(?:labor costs?|employment levels?|wage growth|labor market)\b/iu,'labor costs'],
  ['industrial production',/\b(?:manufacturing capacity|industrial production|production volumes?)\b/iu,'capacity utilization'],
  ['retail sales',/\b(?:consumer spending|retail sales|consumer demand)\b/iu,'consumer demand']
];
const links=[
  ['supplier',/\b(?:suppliers?|supply chain|vendors?)\b/iu],
  ['customer',/\b(?:customers?|distributors?|subscribers?)\b/iu],
  ['competition',/\b(?:competitors?|competition|competitive pressure)\b/iu],
  ['geography',/\b(?:China|Europe|Asia|Latin America|international sales)\b/iu],
  ['capacity',/\b(?:capacity|facilities|factories)\b/iu],
  ['financing',/\b(?:revolving credit|borrowings|long.term debt)\b/iu]
];

// An interest rate is also an input to asset prices. Only a passage
// about the borrower's obligations can motivate a debt-service test.
export function supportsExposure({name,quote}) {
  // A negated sensitivity, zero balance or immaterial effect cannot
  // motivate a positive transmission claim, even with intervening words.
  if(/\b(?:not|never|no|none|without|immaterial|insignificant|unaffected|negligible|insensitive|minimal)\b/iu.test(quote)) return false;
  if(name==='consumer prices') return !/inflation reduction act|inflation.adjusted|hyperinflation|food security|climate change/iu.test(quote) &&
    /cost|pricing|prices|customers|margin|demand|expenses/iu.test(quote);
  if(name==='oil prices') return /fuel|gasoline|diesel/iu.test(quote) && !/jet fuel|aviation fuel/iu.test(quote);
  if(name==='interest rates') return !/\b(?:tenants?|customers?|borrowers?|property owners?|homebuyers?|suppliers?|clients?|franchisees?)(?:['’]s?)?\s+(?:own |higher |increased |rising )?(?:borrowing costs?|debt service|borrowings|credit facilit\w+)/iu.test(quote) &&
    !/\b(?:borrowing costs?|interest expense|debt service) (?:for|of|on) (?:our |the )?(?:customers?|tenants?|borrowers?|clients?|property owners?|suppliers?|franchisees?)\b/iu.test(quote) &&
    /\b(?:borrowing costs?|interest expense|debt service|revolving (?:credit|facilit\w+)|borrowings|variable[- ]rate debt|refinanced debt|outstanding debt|debt obligations|debt financing|debt maturities|debt instruments|debt repayments|credit facilit\w+|pay interest)\b/iu.test(quote) &&
    !/\b(?:fixed.income|investments?|receivables?|fair value|discount rate|pension|market value|incremental borrowing rate|portfolio)\b/iu.test(quote);
  if(name==='exchange rate') return !/comprehensive income|translation adjustments?|pension|foreign currency translation (?:income|loss|gain)/iu.test(quote) &&
    /\b(?:revenue\w*|sales|selling prices|operating income|operating margins?|net sales|turnover)\b/iu.test(quote);
  return true;
}

function visibleReport(page) {
  const html=page.data.toString('utf8');
  requireValue(html.length<=16*1024*1024 && /<body\b/iu.test(html) && /<\/body\s*>/iu.test(html),'incomplete-document');
  const body=html.split(/<body\b[^>]*>/iu)[1].split(/<\/body\s*>/iu)[0];
  const text=stripHtml(body.replace(/<ix:(header|hidden)\b[^>]*>[\s\S]*?<\/ix:\1>/giu,' '),html.length);
  requireValue(text.length>=1000,'short-document');
  return text;
}

const generic=new Set(('total other change amount value asset current noncurrent increase decrease operating net loss income cost expense benefit financial related period due year ended quarter result cash flow activity used provided primarily adjustment payment charge tax deferred portion accrued sale revenue additional market fair investment liability term general item company included').split(' '));
const terms=value=>new Set((value.replace(/([a-z])([A-Z])/gu,'$1 $2').toLowerCase().match(/[a-z]{4,}/gu)??[])
  .map(t=>t.replace(/ies$/u,'y').replace(/(ss|x)es$/u,'$1').replace(/([^s])s$/u,'$1')).filter(t=>!generic.has(t)));

// Keep the exact sentence, source and matched word. A match suggests a
// proxy for testing. It does not establish that a reported cause is true.
function clausesFrom(page,includeDenials=false) {
  const text=visibleReport(page);
  const clauses=[];
  for(const match of text.matchAll(/[^\n.!?]+(?:\.\d+[^\n.!?]*)*/gu)) {
    const quote=match[0].trim();
    if(quote.length<55||quote.length>620||(!includeDenials && /\bnot\b/iu.test(quote)) || /\b(?:could|may|would|might|anticipated|expected|if|potentially|supplemental information|management believes|forward-looking)\b/iu.test(quote)) continue;
    const link=/\b(?:driven by|due to|resulting from|because of|as a result of|primarily attributable to|reflecting|offset by|resulted in|led to|contributed to)\b/iu.exec(quote);
    if(!link || link.index<10 || quote.length-link.index-link[0].length<9) continue;
    const left=quote.slice(0,link.index).trim(),right=quote.slice(link.index+link[0].length).trim();
    const active=/^(?:resulted in|led to|contributed to)$/iu.test(link[0]);
    // In a fronted clause the cause ends at the comma. Text after it
    // describes the outcome, even when it repeats the name of a driver.
    const fronted=!active && left.endsWith(',') && right.includes(',');
    const split=right.indexOf(',');
    const [cause,effect]=fronted?[right.slice(0,split),right.slice(split+1)]:
      active?[left,right]:[right,left];
    if(!cause.trim() || !effect.trim()) continue;
    clauses.push({quote,cause,effect,offset:match.index+match[0].indexOf(quote),source:page.id});
    if(clauses.length>=180) break;
  }
  return clauses;
}

export function causalPassages(page,fields) {
  const clauses=clausesFrom(page);
  const signatures=fields.map(f=>({tag:f.tag,words:terms(f.label+' '+f.tag)}));
  const hits=new Map();
  for(const c of clauses) {
    if(/\b(?:never|no material|insignificant|unaffected|immaterial|negligible)\b/iu.test(c.quote)) continue;
    const tokens=terms(c.cause);
    for(const {tag,words} of signatures) {
      const common=[...words].filter(t=>tokens.has(t));
      if(!common.length || common.length<Math.min(2,words.size) || common.length*2<words.size) continue;
      const score=common.length+common.length/words.size;
      if((hits.get(tag)?.score??0)<score) hits.set(tag,{...c,common,side:'cause',score});
    }
  }
  return hits;
}

// Only score terms actually present on the result side. Currency or
// valuation conventions alone cannot explain an operating response.
const outcomeWords=value=>new Set(value.replace(/([a-z])([A-Z])/gu,'$1 $2').toLowerCase()
  .match(/[a-z]{4,}/gu)?.map(w=>w.replace(/ies$/u,'y').replace(/([^s])s$/u,'$1'))
  .filter(w=>!['total','other','current','noncurrent','change','increase','decrease','amount','value','general'].includes(w)));
const signed=text=>{
  const up=/\b(?:higher|increas\w*|grew|growth|rising|rose|more)\b/iu.test(text);
  const down=/\b(?:lower|decreas\w*|declin\w*|fell|reduc\w*|less)\b/iu.test(text);
  return Number(up)-Number(down);
};
export function reportedEffect(passage,measure) {
  const words=outcomeWords(measure.label+' '+measure.tag);
  const effect=outcomeWords(passage.effect);
  const common=[...words].filter(w=>effect.has(w));
  const linked=common.length>=Math.max(1,Math.min(2,words.size),Math.ceil(words.size/2));
  const accounting=/\b(?:fair value|level [123]|carrying value|discount rate|valuation allowance|reclassification|accounting standard|adoption of|measured at)\b/iu.test(passage.quote);
  const denied=/\b(?:not|never|no material|insignificant|unaffected|immaterial|negligible)\b/iu.test(passage.quote);
  const sign=signed(passage.cause)*signed(passage.effect)*(/offset by/iu.test(passage.quote)?-1:1);
  return {common,linked,accounting,denied,sign:denied || accounting ? 0:sign};
}

export function inspectTransmission(page,branch,measure) {
  const words=branch.passage.common;
  const hits=[];
  for(const p of clausesFrom(page,true)) {
    const actual=terms(p.cause);
    if(!words.every(w=>actual.has(w))) continue;
    const result=reportedEffect(p,measure);
    const repeated=p.quote.replace(/\s+/gu,' ')===branch.passage.quote.replace(/\s+/gu,' ');
    const contrary=result.linked && !result.accounting && !repeated &&
      (result.denied || result.sign===-Math.sign(branch.equation.beta[2]));
    const supports=result.linked && !result.accounting && !repeated && !result.denied &&
      result.sign===Math.sign(branch.equation.beta[2]);
    hits.push({passage:p,result,contrary,supports,repeated});
  }
  const rank=h=>h.contrary?5:h.supports?4:h.repeated?1:h.result.linked?3:2;
  return hits.sort((a,b)=>rank(b)-rank(a))[0];
}

export function readNarrative(page) {
  const text=visibleReport(page);
  const found=new Map(),drivers=new Map(),passages=new Map();
  let scanned=0;
  for(const match of text.matchAll(/[^\n]+/gu)) {
    const line=match[0];
    if(line.length<45) continue;
    scanned++;
    for(const [name,pattern,channel] of [...links,...exposures]) {
      for(const hit of line.matchAll(new RegExp(pattern.source,'giu'))) {
        const split=line.lastIndexOf('. ',hit.index);
        const first=Math.max(0,hit.index-145);
        const start=Math.max(split<0?0:split+2,first?line.indexOf(' ',first)+1:0);
        const stop=line.indexOf('. ',hit.index+hit[0].length);
        const quote=line.slice(start,Math.min(stop<0?line.length:stop+1,hit.index+hit[0].length+210));
        if(channel && !supportsExposure({name,quote})) {
          if(name==='interest rates' && /portfolio|receivables?|investments?/iu.test(quote) && !found.has('asset valuation'))
            found.set('asset valuation',{name:'asset valuation',quote,offset:match.index+start,score:1,mentions:1});
          continue;
        }
        const amount=quote.match(/(?:\$\s?[\d,.]+\s?(?:million|billion|thousand)?|\d+(?:\.\d+)?\s?%)/iu)?.[0];
        const score=Number(Boolean(amount))*2+Number(/\b(?:increase|decline|impact|effect|revenue|sales|decrease|driven|due to|affected)\w*\b/iu.test(quote));
        const group=channel?drivers:found,prior=group.get(name);
        if(channel) {
          const offset=name==='interest rates'?/fixed.rate|rate swaps?|interest rate hedg/iu:
            name==='oil prices'?/surcharges?|fuel hedg|pass.through/iu:
            name==='exchange rate'?/currency hedg|foreign exchange contracts?/iu:
            /price increases|pass.through|surcharge/iu;
          const role=offset.test(quote)?'offset':
            /higher costs|increased|adverse|decrease|reduced|decline|pressure|unfavorable/iu.test(quote)?'pressure':'mention';
          const key=name+'/'+role;
          if(!passages.has(key)||passages.get(key).score<score) passages.set(key,{role,quote,offset:match.index+start,score});
        }
        const point={name,channel,quote,amount,offset:match.index+start,score};
        group.set(name,{...(!prior || score>prior.score?point:prior),mentions:(prior?.mentions??0)+1});
      }
    }
  }
  const sorted=m=>[...m.values()].sort((a,b)=>b.score-a.score||b.mentions-a.mentions);
  for(const d of drivers.values()) {
    d.passages=['pressure','offset','mention'].map(role=>passages.get(d.name+'/'+role)).filter(Boolean);
  }
  return {source:page.id,received:page.at,characters:text.length,scanned,drivers:sorted(drivers),links:sorted(found)};
}

export async function acquireReport(q,read) {
  const page=await read(secOrigin+'/submissions/CIK'+String(q.cik).padStart(10,'0')+'.json');
  const report=primaryReport(q,page);
  const full=await read(report.url,'bytes');
  requireValue(full.at>=page.at && full.at<q.market.close,'late-filing');
  return {...report,...readNarrative(full)};
}

// A legal entity is distinct from its product, a common noun or an
// ambiguous symbol. Keep aliases only when the directory agrees on a CIK.
const words=s=>s.toLowerCase().replace(/[^a-z0-9]+/gu,' ').trim().split(' ');
export function issuerNames(listing) {
  requireValue(listing.fields.join(',')==='cik,name,ticker,exchange','invalid-listing');
  const names=new Map();
  for(const [cik,legal,symbol,exchange] of listing.data) {
    if(!Number.isSafeInteger(cik)||!['NYSE','Nasdaq'].includes(exchange)||!/^[A-Z]{1,5}$/u.test(symbol)) continue;
    const full=words(legal.split('/')[0]);
    if(!full.length || full.length>10) continue;
    const short=full.slice();
    while(/^(?:corp|corporation|inc|incorporated|co|company|plc|ltd|limited|holdings|group)$/u.test(short.at(-1))) short.pop();
    for(const tokens of [full,short]) {
      if(!tokens.length || tokens.length===1 && (tokens[0].length<5 ||
        /^(?:international|service|services|target|first|market|range|transaction|customer|supply|trade|united|capital|general|future|enterprise|system|standard|information|support|production|products|global|partners|financial|digital|energy|sales|resources|direct|consumer|national|public|commercial|technology|materials|management|construction|american|company)$/u.test(tokens[0]))) continue;
      const k=tokens.join(' ');
      if(names.has(k) && names.get(k)?.cik!==cik) names.set(k,null);
      else names.set(k,{cik,symbol,legal});
    }
  }
  return names;
}

const roles=[
  ['customer',/\b(?:sales|shipments|deliveries|sold|sells?|supplied|supplies|shipped|delivered)\b(?:\s+[\w-]+){0,6}\s+to\s+$|\b(?:revenue|revenues|orders)\s+(?:derived\s+)?from\s+$|\b(?:our|largest|major|significant|principal)\s+(?:\w+\s+){0,2}customers?(?:\s+(?:include|includes|including|is|was|such as))?[:,]?\s+$/iu],
  ['delivery obligation',/\brequired to deliver\b.{1,105}\bto\s+$/iu],
  ['supplier',/\b(?:purchase[ds]?|purchasing|procure[ds]?|sourc(?:e[ds]?|ing)|buy|buys|obtain(?:ed|s)?)\b(?:\s+[\w-]+){0,6}\s+from\s+$|\b(?:manufactured|supplied|fabricated)\s+(?:for us\s+)?by\s+$|\b(?:our|primary|sole|major|principal)\s+(?:\w+\s+){0,2}suppliers?(?:\s+(?:include|includes|including|is|was|such as))?[:,]?\s+$/iu]
];
export function tradingLinks(page,cik,names) {
  const text=visibleReport(page),links=[];
  for(const hit of text.matchAll(/\b(?:to|from|by|customers?|suppliers?|include|includes|including|is|was|such as)\b[:,]?\s+(?=[A-Z])/gu)) {
    const end=hit.index+hit[0].length;
    const before=text.slice(Math.max(0,end-240),end).split(/[;\n!?]|\.(?=\s)/u).at(-1);
    const role=roles.find(([,pattern])=>pattern.test(before))?.[0];
    if(!role || /\b(?:could|may|would|might|potential|proposed|if|not|never|no longer|ceased|terminated|former|expected|receivable|shares|stock|debt|securities|business|asset|assets|operations|acquisition|disposal|divestiture|sale of|repay|intersegment|intercompany|competitor|lawsuit|litigation|patent|proceeds)\b/iu.test(before)) continue;
    const tail=text.slice(end,end+150).split(/[\n;()]/u)[0];
    const tokens=words(tail);
    let firm;
    for(let i=Math.min(10,tokens.length);i>=1 && !firm;i--) firm=names.get(tokens.slice(0,i).join(' '));
    if(!firm || firm.cik===cik || links.some(r=>r.cik===firm.cik&&r.role===role)) continue;
    if(/^(?:[^.\n]{0,80}\b(?:intersegment|intercompany|competitor|subsidiaries|litigation|lawsuit|hypothetical|potential|if)\b)/iu.test(tail)) continue;
    const offset=end-before.length;
    links.push({...firm,role,offset,quote:text.slice(offset,end+tail.length),source:page.id});
    if(links.length===10) break;
  }
  return links;
}
