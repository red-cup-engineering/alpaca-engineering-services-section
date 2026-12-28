export function alpacaTransport(fetchImpl) {
 return async({method,url,headers,body})=>{
  const response=await fetchImpl(url,{method,headers:{...headers,accept:'application/json',...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"error",signal:AbortSignal.timeout(15000)});
  const chunks=[];let bytes=0;
  for await(const chunk of response.body ?? []){bytes+=chunk.byteLength;if(bytes>1048576)throw new RangeError('bounded-broker-response-required');chunks.push(chunk);}
  const text=Buffer.concat(chunks).toString('utf8');
  return {status:response.status,headers:{'x-request-id':response.headers.get('x-request-id')},body:text?JSON.parse(text):null};
 };
}
