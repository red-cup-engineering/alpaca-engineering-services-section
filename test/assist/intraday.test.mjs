import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { minuteFrame, stockRedirect, intradayStocks } from '../../src/assist/intraday.mjs';

const start=Date.parse('2026-12-29T14:00Z'),isin='US0378331005',name='DGAT-pretrade-2026-12-29T14_00.json.gz';
const at=start+960000;
function quote(ms,price=10) {
  const stamp=new Date(start+ms).toISOString();
  const side=price=>[{price,quantity:100,updateDateAndTime:stamp}];
  return {venue:'XGAT',priceCurrency:'EUR',priceNotation:'MONE',instrumentIdentificationCode:isin,
    publicationDateAndTime:stamp,side:{BUYI:side(price),SELL:side(price+0.01)}};
}
const page=rows=>({id:'abc',at,data:gzipSync(rows.map(r=>JSON.stringify(r)).join('\n'))});
const shares={[isin]:'Apple'};
test('Tradegate enforces publication delay, currency, security class, quote freshness and late withdrawals',()=>{
  const first=quote(1000);
  const result=minuteFrame(page([quote(2000,11),first]),start,shares);
  assert.equal(result.rows[0].bid,11000000);
  assert.equal(result.rows[0].key,'XGAT/EUR/'+isin);
  assert.equal(result.historical,true);
  assert.throws(()=>minuteFrame({...page([first]),at:at-1},start,shares));
  for (const rows of [[{...first,priceCurrency:'USD'}],[{...first,venue:'OTHER'}],[quote(60000)],
    [{...first,instrumentIdentificationCode:'US0000000000'}],[first,quote(2000,0)]])
    assert.equal(minuteFrame(page(rows),start,shares).rows.length,0);
});
test('a signed redirect can only deliver the same file from the exchange bucket',()=>{
  const from=new URL('https://mfs.deutsche-boerse.com/api/download/'+name);
  const to=new URL('https://storage.googleapis.com/mv-cef-prod-europe-west3-private-min-by-min-files/DGAT/'+name+'?signed=test');
  assert.ok(stockRedirect(from,to));
  assert.ok(!stockRedirect(from,new URL(to.href.replace('_00','_01'))));
  assert.ok(!stockRedirect(from,new URL(to.href.replace('googleapis','example'))));
  assert.ok(!stockRedirect(new URL('https://data.alpaca.markets/v2/stocks/quotes'),to));
});
test('duplicate minutes do not train twice and failed captures retain their original receipt',async()=>{
  const prior={directory:{at,shares},study:{stream:'intraday',observations:0,training:[]},backfill:{observations:32}};
  const read=async url=>url.includes('/download/') ? page([quote(3000)]) :
    {data:{SourcePrefix:'DGAT-pretrade',CurrentFiles:[name]}};
  const first=await intradayStocks(prior,at,read);
  assert.equal(first.latest.count,1);
  const again=await intradayStocks(first,at+300000,read);
  assert.equal(again.study.observations,1);
  const failed=await intradayStocks(again,at+600000,async()=>{throw Error();});
  assert.equal(failed.status,'Capture incomplete');
  assert.deepEqual(failed.latest,first.latest);
});

test('directory accepts exchange absolute and relative downloads and rejects other origins',async()=>{
  const origin='https://www.cashmarket.deutsche-boerse.com';
  const path='/resource/blob/1528/'+'a'.repeat(32)+'/data/t7-xetr-allTradableInstruments.csv';
  const row=(symbol,type)=>['Active','Active','stock',symbol,...Array(14).fill(''),type].join(';');
  const csv=['Market:;XETR','Date Last Update:;29.12.2026',row('ISIN','Instrument Type'),row(isin,'CS'),
    ...Array.from({length:100},(_,i)=>row('US'+String(i).padStart(10,'0'),'CS'))].join('\n');
  for(const prefix of ['',origin,'https://wrong.example']){
    const urls=[];
    const state=await intradayStocks(null,at,async url=>{
      urls.push(url);
      if (urls.length===1) return {data:Buffer.from('href="'+prefix+path+'"')};
      if (url===origin+path) return {data:Buffer.from(csv),id:'csv',at};
      if (url.endsWith('DGAT-pretrade')) return {data:{SourcePrefix:'DGAT-pretrade',CurrentFiles:[name]}};
      return page([quote(1000)]);
    });
    if (prefix.includes('wrong')) {
      assert.equal(urls.length,1);
      assert.equal(state.failureStage,'security directory');
    } else {
      assert.equal(state.latest.count,1);
      assert.equal(urls[1],origin+path);
    }
  }
});
