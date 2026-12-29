import {resolve} from 'node:path';
/** Every answer of this layer varies with the request's accept-encoding, so caches never mix encodings. */
const VARY={'vary':'accept-encoding'} as const;
/** The codings the build precompresses to, each with the sibling suffix it emits. */
type Coding='br'|'gzip';
const CODINGS:Coding[]=['br','gzip'];
const SIBLING:Record<Coding,string>={br:'.br',gzip:'.gz'};
/** Only build artifacts are exposed; the workspace and private state are not. */
export async function uiStatic(request:Request,buildRoot=resolve('.lab/ui')):Promise<Response|undefined> {
 const path=new URL(request.url).pathname;
 const isIndex=path==='/',isAsset=/^\/assets\/[A-Za-z0-9_.-]+\.(js|css|svg|webp|avif)$/.test(path);
 if(!isIndex&&!isAsset)return undefined;
 if(request.method!=='GET'&&request.method!=='HEAD')return new Response(null,{status:405,headers:VARY});
 const target=resolve(buildRoot,isIndex?'index.html':path.slice(1));
 const file=Bun.file(target);
 if(!await file.exists())return new Response('Console build unavailable. Run bun run build:ui.',{status:503,headers:VARY});
 const headers={
  'content-type':isIndex?'text/html; charset=utf-8':path.endsWith('.js')?'text/javascript; charset=utf-8':path.endsWith('.avif')?'image/avif':path.endsWith('.webp')?'image/webp':path.endsWith('.svg')?'image/svg+xml':'text/css; charset=utf-8',
  'cache-control':isIndex?'no-store':'public, max-age=31536000, immutable',
  'x-content-type-options':'nosniff','referrer-policy':'no-referrer','vary':'accept-encoding',
  'content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
 };
 // Precompressed siblings of the file the allowlist admitted, so an encoding is never
 // guessed from a path outside the build output. A missing sibling falls through to the
 // next accepted coding, and the raw file stays the identity fallback of last resort.
 for(const coding of acceptedEncodings(request.headers.get('accept-encoding'))) {
  const sibling=Bun.file(target+SIBLING[coding]);
  if(!await sibling.exists())continue;
  return new Response(request.method==='HEAD'?null:sibling,{headers:{...headers,'content-encoding':coding}});
 }
 return new Response(request.method==='HEAD'?null:file,{headers});
}
/** The codings of an accept-encoding header this layer can serve, br before gzip (the
 * build's own preference, whatever the q-values say as long as the coding is accepted):
 * an explicit q=0 excludes a coding even under a wildcard, and the wildcard covers the
 * codings it does not name. */
export function acceptedEncodings(header:string|null):Coding[] {
 const weights=new Map<string,number>();
 for(const item of (header??'').split(',')) {
  const [coding,...parameters]=item.trim().split(';');
  const name=(coding??'').trim().toLowerCase();
  if(!name)continue;
  let q=1;
  for(const parameter of parameters) {
   const [key,value]=parameter.trim().split('=');
   if((key??'').trim().toLowerCase()==='q'&&Number.isFinite(Number(value)))q=Math.min(1,Math.max(0,Number(value)));
  }
  weights.set(name,q);
 }
 const weight=(coding:string):number=>{const explicit=weights.get(coding);if(explicit!==undefined)return explicit;return weights.get('*')??0;};
 return CODINGS.filter(coding=>weight(coding)>0);
}
