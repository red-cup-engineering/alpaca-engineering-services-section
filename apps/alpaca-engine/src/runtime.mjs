import { requireBrokerageAccountAuthority } from '@red-cup-engineering/financial-brokerage-engine/account-authority';
import { semanticHex, sha256Hex } from "@red-cup-engineering/semiotic-content-address-system";
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, rename, link, unlink, lstat } from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { createPrincipalAlpacaBrokerageSystem } from './system.mjs';
import { alpacaAssistBindingReference } from './assist-account.mjs';
const recordIdentity = value => typeof value==='string'?sha256Hex(value):semanticHex(value);
const reference = value => {if(typeof value!=='string'||!value.trim()||value.length>512)throw new TypeError('record-reference-required');return value;};

/** Bind the existing brokerage system to a production host's private records.
 * Keys and grants are reread for each authorized operation; this constructor
 * never creates authority, seeds capital, or exposes a credential endpoint. */
export function openProductionAlpacaBrokerage({
 stateRoot, custodyRoot, authorityCustody, fetchImpl = fetch, clock = () => new Date().toISOString(),
}) {
 if (!isAbsolute(stateRoot ?? '') || (authorityCustody === undefined && !isAbsolute(custodyRoot ?? ''))) {
  throw new TypeError('absolute-production-custody-and-state-roots-required');
 }
 if (authorityCustody !== undefined && (custodyRoot !== undefined
  || !['retrieve', 'store', 'revoke'].every(method => typeof authorityCustody?.[method] === 'function'))) {
  throw new TypeError('exactly-one-production-custody-provider-required');
 }
 const filename=(kind,id)=>{
  if(typeof kind!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(kind))throw new TypeError('record-kind-required');
  return join(stateRoot,kind,recordIdentity(reference(id))+'.json');
 };
 const ownedDirectory=async(path,create=false)=>{
  if(create)await mkdir(path,{recursive:true,mode:0o700});
  const directory=await lstat(path);
  if(!directory.isDirectory()||directory.uid!==process.getuid()||(directory.mode & 0o022)!==0)throw new TypeError('owned-record-directory-required');
 };
 const readFile=async(file,root=stateRoot)=>{
  await ownedDirectory(root);
  if(dirname(file)!==root)await ownedDirectory(dirname(file));
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{
   const info=await handle.stat({bigint:true});
   if(!info.isFile()||info.size>1048576n||(info.mode & 0o077n)!==0n||info.uid!==BigInt(process.getuid()))throw new TypeError('bounded-private-record-required');
   const bytes=Buffer.alloc(Number(info.size)+1);let bytesRead=0;
   while(bytesRead<bytes.length){const chunk=await handle.read(bytes,bytesRead,bytes.length-bytesRead,bytesRead);if(chunk.bytesRead===0)break;bytesRead+=chunk.bytesRead;}
   const after=await handle.stat({bigint:true});
   if(BigInt(bytesRead)!==info.size||after.size!==info.size||after.mtimeNs!==info.mtimeNs||after.ctimeNs!==info.ctimeNs||after.mode!==info.mode||after.uid!==info.uid)throw new RangeError('record-changed-during-read');
   try{return JSON.parse(bytes.subarray(0,bytesRead).toString('utf8'));}
   catch{throw new TypeError('record-json-invalid');}
  }finally{await handle.close();}
 };
 const read=async(kind,id)=>{const record=await readFile(filename(kind,id));if(record.id!==id)throw new TypeError('current-record-reference-mismatch');return record;};
 const encode=record=>{
  let bytes;
  try{bytes=JSON.stringify(record);}catch{throw new TypeError('record-json-invalid');}
  if(typeof bytes!=='string')throw new TypeError('record-json-invalid');
  bytes+='\n';
  if(Buffer.byteLength(bytes)>1048576)throw new TypeError('bounded-private-record-required');
  return bytes;
 };
 const write=async(kind,id,record,{replace=false}={})=>{
  const bytes=encode(record);
  const file=filename(kind,id);await ownedDirectory(stateRoot,true);await ownedDirectory(join(stateRoot,kind),true);
  const temporary=file+'.pending-'+randomUUID();
  let handle;try{
   handle=await open(temporary,'wx',0o600);await handle.writeFile(bytes);await handle.sync();await handle.close();handle=null;
   if(replace){
    try{await readFile(file);}catch(error){if(error.code!=='ENOENT')throw error;}
    await rename(temporary,file);
   }else try{await link(temporary,file);}catch(error){if(error.code!=='EEXIST')throw error;const prior=await readFile(file);if(recordIdentity(prior)!==recordIdentity(record))throw new TypeError('record-identity-reused');}
   const directory=await open(join(stateRoot,kind),'r');try{await directory.sync();}finally{await directory.close();}
  }finally{await handle?.close();await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}return {id};
 };
 const record=async(kind,value)=>{const id=recordIdentity(value);return write(kind,id,{...value,id});};
 const transport=async({method,url,headers,body})=>{
  const response=await fetchImpl(url,{method,headers:{...headers,accept:'application/json',...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"error",signal:AbortSignal.timeout(15000)});
  const chunks=[];let bytes=0;
  for await(const chunk of response.body ?? []){bytes+=chunk.byteLength;if(bytes>1048576)throw new RangeError('bounded-broker-response-required');chunks.push(chunk);}
  const text=Buffer.concat(chunks).toString('utf8');
  return {status:response.status,headers:{'x-request-id':response.headers.get('x-request-id')},body:text?JSON.parse(text):null};
 };
 const system=createPrincipalAlpacaBrokerageSystem({
  authorityCustody: authorityCustody ?? {
   retrieve:async id=>{try{return await readFile(join(custodyRoot,recordIdentity(reference(id))+'.json'),custodyRoot);}catch(error){if(error.code==='ENOENT')return null;throw error;}},
   store:async({provider,subject,secret})=>{
    reference(provider);reference(subject);
    if(!secret || typeof secret!=='object')throw new TypeError('private-credential-record-required');
    const id=`urn:authority:${provider}:${subject}:${randomUUID()}`;
    const bytes=encode({...secret,storedAt:clock()});
    await ownedDirectory(custodyRoot,true);
    const file=await open(join(custodyRoot,recordIdentity(id)+'.json'),'wx',0o600);
    try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
    return {reference:id,provider,secretBytesReturned:false};
   },
   revoke:async id=>{const file=join(custodyRoot,recordIdentity(reference(id))+'.json');try{await ownedDirectory(custodyRoot);await rename(file,file+'.revoked-'+randomUUID());return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}},
  },transport,fetchImpl,clock,
  resolveAuthorityGrant:id=>read('authority-grants',id),
  resolveContract:id=>read('contracts',id),
  resolveAssistBinding:id=>read('assist-bindings',id),
  resolveExecutionRecords:async refs=>{
   const [contract,authorityGrant,intent]=await Promise.all([read('contracts',refs.contractReference),read('authority-grants',refs.authorityGrantReference),read('intents',refs.intentReference)]);
   return {contract,authorityGrant,intent};
  },
  resolveMandate: async ({ mandateReference } = {}) => {
   const mandate = await read('mandates', mandateReference);
   if (!Array.isArray(mandate.evidencePacketReferences) || mandate.evidencePacketReferences.length === 0) {
    throw new TypeError('mandate-evidence-packet-references-required');
   }
   const [contract, authorityGrant, evidencePackets] = await Promise.all([
    read('contracts', mandate.contractReference),
    read('authority-grants', mandate.authorityGrantReference),
    Promise.all(mandate.evidencePacketReferences.map(id => read('evidence-packets', id))),
   ]);
   return {
    id: mandate.id,
    contract,
    authorityGrant,
    evidencePackets,
    targetWeights: mandate.targetWeights,
    driftTolerance: mandate.driftTolerance,
    turnoverCapFraction: mandate.turnoverCapFraction,
    minimumOrderNotional: mandate.minimumOrderNotional,
    suspended: mandate.suspended,
   };
  },
  recordCycle: value => record('portfolio-cycles', value),
  recordObservation:value=>record('observations',value),recordExecution:value=>record('executions',value),
  recordVenueOperation:receipt=>write('venue-operations',receipt.id,receipt),
  recordIntent:({intent})=>write('intents',intent.id,intent),
  resolveFleetRecords:async refs=>{
   const [contract,authorityGrant,decision,packet]=await Promise.all([read('contracts',refs.contractReference),read('authority-grants',refs.authorityGrantReference),read('decisions',refs.marketDecisionReference),read('evidence-packets',refs.evidencePacketReference)]);
   return {contract,authorityGrant,decision,evidencePackets:[packet]};
  },
 });
 const runFleetCycle=async()=>{
  let refs;
  try{
   refs=await readFile(join(stateRoot,'fleet-binding.json'));
   const keys=['contractReference','authorityGrantReference','marketDecisionReference','evidencePacketReference'];
   if(!refs||typeof refs!=='object'||Array.isArray(refs)||Object.keys(refs).length!==keys.length||Object.keys(refs).some(key=>!keys.includes(key)))throw new TypeError('exact-private-fleet-binding-required');
   keys.forEach(key=>reference(refs[key]));
  }catch(error){
   return {status:error.code==='ENOENT'?'not-configured':'refused',reason:error.code==='ENOENT'?'production-fleet-binding-absent':error.message,executionAttempted:false,tradeEffects:false};
  }
  // The binding selects records, never grants authority. Current standing,
  // decision freshness, account capacity and deterministic effect custody
  // remain the existing executor's responsibility on every invocation.
  try{
   const execution=await system.executeMarketDecision(refs);
   return {status:'completed',decision:refs.marketDecisionReference,executionAttempted:true,tradeEffects:execution.executions.length?null:false,execution};
  }catch(error){
   return {status:'refused',decision:refs.marketDecisionReference,reason:error.message,executionAttempted:true,tradeEffects:null};
  }
 };
 const bindAssistPerson=async({personSubject,contractReference,authorityGrantReference})=>{
  const id=alpacaAssistBindingReference(personSubject);
  const [contract,grant]=await Promise.all([read('contracts',contractReference),read('authority-grants',authorityGrantReference)]);
  requireBrokerageAccountAuthority(contract,grant);
  await write('assist-bindings',id,{id,type:'AlpacaAssistBinding',personIssuer:'https://accounts.google.com',personSubject,
   principal:grant.principal,contractReference,authorityGrantReference,updatedAt:clock()},{replace:true});
  return {id,principal:grant.principal,contractReference,authorityGrantReference,authorityCreated:false};
 };
 return Object.freeze({...system,runFleetCycle,bindAssistPerson,readRecord:read,recordIntent:async({intent})=>write('intents',intent.id,intent)});
}
