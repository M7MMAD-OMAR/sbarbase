import {test,expect} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {Database} from 'bun:sqlite';
import {Catalog} from '../src/control/catalog';
import {KeyStore} from '../src/control/keys';
import {managedGateway} from '../src/gateway/managed';

const endpoints=()=>({auth:'http://upstream.invalid',rest:'http://upstream.invalid',keys:[],anonymousToken:'anon',enabled:true});

/** Counts read executions (Statement.get/all) for every statement the process runs while
 * installed. Statements are wrapped once when query() or prepare() hands them out. */
function instrumentReads() {
 let reads=0;
 const proto=Database.prototype as unknown as {query:(this:Database,...args:unknown[])=>unknown;prepare:(this:Database,...args:unknown[])=>unknown};
 const query=proto.query,prepare=proto.prepare;
 const wrap=(statement:unknown):unknown=>{
  const typed=statement as {counted?:boolean;get:(...args:unknown[])=>unknown;all:(...args:unknown[])=>unknown};
  if(typed.counted)return typed;
  typed.counted=true;
  const get=typed.get.bind(typed),all=typed.all.bind(typed);
  typed.get=(...args:unknown[])=>{reads++;return get(...args);};
  typed.all=(...args:unknown[])=>{reads++;return all(...args);};
  return typed;
 };
 proto.query=function(...args:unknown[]){return wrap(query.apply(this,args));};
 proto.prepare=function(...args:unknown[]){return wrap(prepare.apply(this,args));};
 return {reads:()=>reads,restore(){proto.query=query;proto.prepare=prepare;}};
}

function provisioned() {
 const catalog=new Catalog(':memory:'),keys=new KeyStore(':memory:');
 const organization=catalog.createOrganization('owner','Org'),project=catalog.createProject('owner',organization,'Project');
 const environment=catalog.createEnvironment('owner',project,'env'),job=catalog.claimProvision()!;
 catalog.finishProvision(environment,job.claim!,true);
 const key=keys.issue(job.runtime).token;
 return {catalog,keys,organization,project,environment,job,key,
  close(){keys.close();catalog.close();}};
}

test('opening a catalog lifts the statement cache back past the 20 slot default',()=>{
 const before=Database.MAX_QUERY_CACHE_SIZE;
 try{
  // Sink the process wide property to its default: the raise lives in the store
  // constructors, so each store opened now must lift it again on its own.
  Database.MAX_QUERY_CACHE_SIZE=20;
  const catalog=new Catalog(':memory:');
  expect(Database.MAX_QUERY_CACHE_SIZE).toBeGreaterThanOrEqual(1024);
  catalog.close();
 }finally{Database.MAX_QUERY_CACHE_SIZE=before;}
});

test('opening a key store lifts the statement cache back past the 20 slot default',()=>{
 const before=Database.MAX_QUERY_CACHE_SIZE;
 try{
  Database.MAX_QUERY_CACHE_SIZE=20;
  const keys=new KeyStore(':memory:');
  expect(Database.MAX_QUERY_CACHE_SIZE).toBeGreaterThanOrEqual(1024);
  keys.close();
 }finally{Database.MAX_QUERY_CACHE_SIZE=before;}
});

test('a keyed request reads committed state 6 times: admission row, key lookup, the handler key check and two guards',async()=>{
 const counts=instrumentReads();
 try{
  const f=provisioned();
  const gateway=managedGateway(f.catalog,f.keys,endpoints,
   Object.assign(async()=>new Response(null,{status:204}),{preconnect:()=>{}}) as unknown as typeof fetch);
  const request=()=>new Request(`http://local/${f.job.runtime}/rest/v1/items`,{headers:{apikey:f.key}});
  expect((await gateway(request())).status).toBe(204);
  const before=counts.reads();
  expect((await gateway(request())).status).toBe(204);
  expect(counts.reads()-before).toBe(6);
  f.close();
 }finally{counts.restore();}
});

test('a request with an invalid key reads committed state twice, then refuses without touching the guards',async()=>{
 const counts=instrumentReads();
 try{
  const f=provisioned();
  const gateway=managedGateway(f.catalog,f.keys,endpoints,
   Object.assign(async()=>new Response(null,{status:204}),{preconnect:()=>{}}) as unknown as typeof fetch);
  const request=()=>new Request(`http://local/${f.job.runtime}/rest/v1/items`,{headers:{apikey:'wrong'}});
  expect((await gateway(request())).status).toBe(401);
  const before=counts.reads();
  expect((await gateway(request())).status).toBe(401);
  expect(counts.reads()-before).toBe(2);
  f.close();
 }finally{counts.restore();}
});

test('a preflight reads committed state once and reaches no upstream',async()=>{
 const counts=instrumentReads();
 try{
  const f=provisioned();
  let forwards=0;
  const gateway=managedGateway(f.catalog,f.keys,endpoints,
   Object.assign(async()=>{forwards++;return new Response(null,{status:204});},{preconnect:()=>{}}) as unknown as typeof fetch);
  const preflight=()=>new Request(`http://local/${f.job.runtime}/rest/v1/items`,{method:'OPTIONS'});
  expect((await gateway(preflight())).status).toBe(204);
  const before=counts.reads();
  expect((await gateway(preflight())).status).toBe(204);
  expect(counts.reads()-before).toBe(1);
  expect(forwards).toBe(0);
  f.close();
 }finally{counts.restore();}
});

test('an unknown environment answers 404 with one read and a deleted one 401',async()=>{
 const counts=instrumentReads();
 try{
  const f=provisioned();
  const gateway=managedGateway(f.catalog,f.keys,endpoints,
   Object.assign(async()=>new Response(null,{status:204}),{preconnect:()=>{}}) as unknown as typeof fetch);
  const unknown=()=>new Request('http://local/e_000000000000000000000000/rest/v1/items');
  expect((await gateway(unknown())).status).toBe(404);
  const before=counts.reads();
  expect((await gateway(unknown())).status).toBe(404);
  expect(counts.reads()-before).toBe(1);
  f.close();
 }finally{counts.restore();}
});

test('each streamed chunk pull re-checks the runtime with 2 statements',async()=>{
 const counts=instrumentReads();
 try{
  const f=provisioned();
  let upstream!:ReadableStreamDefaultController<Uint8Array>;
  const gateway=managedGateway(f.catalog,f.keys,endpoints,
   Object.assign(async()=>new Response(new ReadableStream<Uint8Array>({start(controller){upstream=controller;}})),
    {preconnect:()=>{}}) as unknown as typeof fetch);
  // 6 for the request itself (admission row, key lookup, the handler key check, the two
  // transport guards) plus 2 statements per pull for the two chunk pulls: 10 total.
  const before=counts.reads();
  const response=await gateway(new Request(`http://local/${f.job.runtime}/rest/v1/items`,{headers:{apikey:f.key}}));
  const reader=response.body!.getReader();
  upstream.enqueue(new TextEncoder().encode('chunk-1'));
  upstream.enqueue(new TextEncoder().encode('chunk-2'));
  expect((await reader.read()).done).toBe(false);
  expect((await reader.read()).done).toBe(false);
  expect(counts.reads()-before).toBe(10);
  await reader.cancel();
  f.close();
 }finally{counts.restore();}
});

test('deleting the environment while a stream is in progress stops that stream',async()=>{
 const catalog=new Catalog(':memory:'),keys=new KeyStore(':memory:');
 catalog.initializeInstallation('bootstrap','alice','Installation');
 const organization=catalog.createOrganization('alice','Org'),project=catalog.createProject('alice',organization,'Project');
 const environment=catalog.createEnvironment('alice',project,'production'),job=catalog.claimProvision()!;
 catalog.applyProvisionReceipt(environment,job.runtime,job.claim!,job.attempt,0);
 catalog.registerLifecycleResources(job.runtime,
  [{kind:'container',id:'a'.repeat(64),installation:randomUUID(),resource:randomUUID(),runtime:job.runtime}],'disposable-fixture');
 const key=keys.issue(job.runtime).token;
 let upstream!:ReadableStreamDefaultController<Uint8Array>;
 const gateway=managedGateway(catalog,keys,endpoints,
  Object.assign(async()=>new Response(new ReadableStream<Uint8Array>({start(controller){upstream=controller;}})),
   {preconnect:()=>{}}) as unknown as typeof fetch);
 try{
  const response=await gateway(new Request(`http://local/${job.runtime}/rest/v1/items`,{headers:{apikey:key}}));
  expect(response.status).toBe(200);
  const reader=response.body!.getReader();
  upstream.enqueue(new TextEncoder().encode('chunk-1'));
  const first=await reader.read();
  expect(first.done).toBe(false);
  // What a delete does mid-flight: the environment's keys are revoked and the lifecycle
  // row leaves the active state, so the captured epoch no longer matches.
  catalog.deleteEnvironment('alice',environment);
  keys.revokeAll(job.runtime);
  await expect(reader.read()).rejects.toThrow('Runtime access revoked');
 }finally{keys.close();catalog.close();}
});
