import {expect,test} from 'bun:test';
import {AuthClient} from '@supabase/auth-js';
import {createClient} from '@supabase/supabase-js';
import {createSessionStorage,SESSION_STORAGE_KEY} from '../ui/session-storage';

const ORIGIN='https://console.test',KEY='sb_publishable_sbarbase_local_management';
const PASSWORD_ANSWER={access_token:'access-a',refresh_token:'refresh-r',expires_in:3600,token_type:'bearer',
 expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'owner',email:'owner@example.org',aud:'authenticated',
 created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',app_metadata:{},user_metadata:{},roles:[]}};

type Call={url:string;headers:Record<string,string>};
/** A memory storage backing whose written bytes stay readable. */
function memoryBacking(){
 const map=new Map<string,string>();
 return {map,getItem:(key:string)=>map.get(key)??null,setItem:(key:string,value:string)=>void map.set(key,value),removeItem:(key:string)=>void map.delete(key)};
}
/** Builds the client a construction gives, records the requests it sends for a sign-in, and
 * returns them with the session bytes it persisted. */
async function recorded(construct:(transport:typeof fetch,backing:ReturnType<typeof memoryBacking>)=>{signInWithPassword:(input:{email:string;password:string})=>Promise<unknown>}){
 const backing=memoryBacking();
 const calls:Call[]=[];
 const transport=(async(url:any,init?:any)=>{
  const headers=init?.headers instanceof Headers?Object.fromEntries(init.headers.entries()):init?.headers??{};
  calls.push({url:String(url),headers:Object.fromEntries(Object.entries(headers).map(([key,value])=>[key.toLowerCase(),String(value)]))});
  return Response.json(PASSWORD_ANSWER,{status:200,headers:{'content-type':'application/json'}});
 }) as unknown as typeof fetch;
 const client=construct(transport,backing) as {signInWithPassword:(input:{email:string;password:string})=>Promise<{data:unknown;error:unknown}>};
 const {error}=await client.signInWithPassword({email:'owner@example.org',password:'secret'});
 expect(error).toBeNull();
 return {calls,stored:backing.map.get(SESSION_STORAGE_KEY)};
}
/** The headers the management Auth handler reads; the informational X-Client-Info differs
 * between the two constructors by design and the server never reads it. */
const serverRelevant=(call:Call)=>({url:call.url,apikey:call.headers['apikey'],authorization:call.headers['authorization']});

test('the direct GoTrue client sends the requests supabase-js produced for the same inputs',async()=>{
 const supabase=await recorded((transport,backing)=>createClient(ORIGIN+'/management',KEY,
  {auth:{persistSession:true,storage:createSessionStorage(backing),storageKey:SESSION_STORAGE_KEY,autoRefreshToken:true,detectSessionInUrl:false},global:{fetch:transport}}).auth);
 const direct=await recorded((transport,backing)=>new AuthClient({
  url:new URL('auth/v1',ORIGIN+'/management/').href,
  headers:{Authorization:'Bearer '+KEY,apikey:KEY},
  storageKey:SESSION_STORAGE_KEY,autoRefreshToken:true,persistSession:true,storage:createSessionStorage(backing),detectSessionInUrl:false,fetch:transport}));
 expect(direct.calls.length).toBe(supabase.calls.length);
 expect(serverRelevant(direct.calls[0]!)).toEqual(serverRelevant(supabase.calls[0]!));
 // The GoTrue URL under /management, the publishable key as apikey and unauthenticated bearer.
 expect(direct.calls[0]!.url).toBe(ORIGIN+'/management/auth/v1/token?grant_type=password');
 expect(direct.calls[0]!.headers['apikey']).toBe(KEY);
 expect(direct.calls[0]!.headers['authorization']).toBe('Bearer '+KEY);
 // The sign-in persists the same session under the console's storage key in both.
 expect(direct.stored).toBe(supabase.stored);
 expect(direct.stored).toContain('"access_token":"access-a"');
});

test('the console client signs in against the GoTrue URL under /management',async()=>{
 (globalThis as any).location={origin:ORIGIN};
 const {auth}=await import('../ui/api');
 const calls:Call[]=[];
 const real=globalThis.fetch;
 globalThis.fetch=(async(url:any,init?:any)=>{
  const headers=init?.headers instanceof Headers?Object.fromEntries(init.headers.entries()):init?.headers??{};
  calls.push({url:String(url),headers:Object.fromEntries(Object.entries(headers).map(([key,value])=>[key.toLowerCase(),String(value)]))});
  return Response.json(PASSWORD_ANSWER,{status:200,headers:{'content-type':'application/json'}}) as unknown as Response;
 }) as typeof fetch;
 try{
  const {error}=await auth.signInWithPassword({email:'owner@example.org',password:'secret'});
  expect(error).toBeNull();
 }finally{globalThis.fetch=real;}
 expect(calls.length).toBeGreaterThan(0);
 expect(serverRelevant(calls[0]!)).toEqual({url:ORIGIN+'/management/auth/v1/token?grant_type=password',apikey:KEY,authorization:'Bearer '+KEY});
});
