import {test,expect} from 'bun:test';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {brotliDecompressSync,gunzipSync} from 'node:zlib';
import {uiStatic} from '../lab/ui-static';
import {compressedSiblings,precompressedSiblings,writePrecompressedSiblings} from '../vite.config.mts';

test('static console exposes only index and generated asset names with a restrictive policy',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'sbarbase-ui-'));
 try {
  mkdirSync(join(dir,'assets'));writeFileSync(join(dir,'index.html'),'<html>console</html>');writeFileSync(join(dir,'assets/app-123.js'),'export const ready=true;');
  writeFileSync(join(dir,'assets/cactus-123.svg'),'<svg xmlns="http://www.w3.org/2000/svg"/>');
  const logo=await uiStatic(new Request('http://local/assets/cactus-123.svg'),dir);
  expect(logo?.status).toBe(200);expect(logo?.headers.get('content-type')).toBe('image/svg+xml');
  expect(logo?.headers.get('x-content-type-options')).toBe('nosniff');
  expect(logo?.headers.get('vary')).toBe('accept-encoding');
  writeFileSync(join(dir,'assets/photo-123.webp'),new Uint8Array([82,73,70,70]));
  const photo=await uiStatic(new Request('http://local/assets/photo-123.webp'),dir);
  expect(photo?.status).toBe(200);expect(photo?.headers.get('content-type')).toBe('image/webp');
  writeFileSync(join(dir,'assets/photo-123.avif'),new Uint8Array([0,0,0,32]));
  const avif=await uiStatic(new Request('http://local/assets/photo-123.avif'),dir);
  expect(avif?.status).toBe(200);expect(avif?.headers.get('content-type')).toBe('image/avif');
  expect(avif?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  const avifHead=await uiStatic(new Request('http://local/assets/photo-123.avif',{method:'HEAD'}),dir);
  expect(avifHead?.headers.get('content-type')).toBe('image/avif');expect(await avifHead?.text()).toBe('');
  const index=await uiStatic(new Request('http://local/'),dir);
  expect(index?.status).toBe(200);expect(index?.headers.get('cache-control')).toBe('no-store');
  expect(index?.headers.get('vary')).toBe('accept-encoding');
  expect(index?.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(index?.headers.get('content-security-policy')).toContain("script-src 'self'");
  const asset=await uiStatic(new Request('http://local/assets/app-123.js'),dir);
  expect(asset?.headers.get('content-type')).toContain('javascript');expect(await asset?.text()).toContain('ready=true');
  expect(await (await uiStatic(new Request('http://local/',{method:'HEAD'}),dir))?.text()).toBe('');
  const refused=(await uiStatic(new Request('http://local/',{method:'POST'}),dir));
  expect(refused?.status).toBe(405);expect(refused?.headers.get('vary')).toBe('accept-encoding');
  for(const path of ['/.secrets/upstream/runtime.json','/src/control/catalog.ts','/assets/nested/file.js','/assets/../index.html','/assets/%2e%2e%2fsecret.js'])
   expect(await uiStatic(new Request('http://local'+path),dir)).toBeUndefined();
 }finally{rmSync(dir,{recursive:true});}
});

const APP='export const ready=true;';

/** A fixture that mirrors the built directory: the raw asset plus the siblings the build emits. */
function builtAssetFixture(siblings:{br:boolean;gz:boolean}):string {
 const dir=mkdtempSync(join(tmpdir(),'sbarbase-ui-enc-'));
 mkdirSync(join(dir,'assets'));
 writeFileSync(join(dir,'index.html'),'<html>console</html>');
 writeFileSync(join(dir,'assets/app-123.js'),APP);
 const {br,gz}=compressedSiblings(Buffer.from(APP));
 if(siblings.br)writeFileSync(join(dir,'assets/app-123.js.br'),br);
 if(siblings.gz)writeFileSync(join(dir,'assets/app-123.js.gz'),gz);
 return dir;
}

test('a client that accepts brotli or gzip is served the matching sibling with the plain headers',async()=>{
 const dir=builtAssetFixture({br:true,gz:true});
 try {
  const {br,gz}=compressedSiblings(Buffer.from(APP));
  const ask=(coding?:string)=>uiStatic(new Request('http://local/assets/app-123.js',{headers:coding===undefined?{}:{'accept-encoding':coding}}),dir);
  const brotli=await ask('br');
  expect(brotli?.headers.get('content-encoding')).toBe('br');
  expect(new Uint8Array(await brotli!.arrayBuffer())).toEqual(new Uint8Array(br));
  expect(brotli?.headers.get('content-type')).toContain('javascript');
  expect(brotli?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  expect(brotli?.headers.get('vary')).toBe('accept-encoding');
  expect(brotli?.headers.get('x-content-type-options')).toBe('nosniff');
  const gzip=await ask('gzip');
  expect(gzip?.headers.get('content-encoding')).toBe('gzip');
  expect(new Uint8Array(await gzip!.arrayBuffer())).toEqual(new Uint8Array(gz));
  // Both accepted: the server prefers br over gzip whatever the q-values say.
  expect((await ask('gzip;q=1.0, br;q=0.9'))?.headers.get('content-encoding')).toBe('br');
  expect((await ask('gzip, br'))?.headers.get('content-encoding')).toBe('br');
 }finally{rmSync(dir,{recursive:true});}
});

test('an excluded or unknown coding never serves a sibling, and identity stays the last resort',async()=>{
 const dir=builtAssetFixture({br:true,gz:true});
 try {
  const ask=(coding?:string)=>uiStatic(new Request('http://local/assets/app-123.js',{headers:coding===undefined?{}:{'accept-encoding':coding}}),dir);
  // q=0 excludes a coding even under a wildcard; the wildcard covers the rest.
  expect((await ask('br;q=0, gzip'))?.headers.get('content-encoding')).toBe('gzip');
  expect((await ask('br;q=0, *'))?.headers.get('content-encoding')).toBe('gzip');
  expect((await ask('br;q=0, gzip;q=0, *'))?.headers.get('content-encoding')).toBeNull();
  expect((await ask('br;q=0.000, gzip;q=0'))?.headers.get('content-encoding')).toBeNull();
  // A wildcard alone accepts the strongest coding the build emitted.
  expect((await ask('*'))?.headers.get('content-encoding')).toBe('br');
  // Codings the build does not emit are ignored.
  expect((await ask('zstd, deflate'))?.headers.get('content-encoding')).toBeNull();
  // No header keeps the raw file, and every answer announces vary.
  const identity=await ask();
  expect(identity?.headers.get('content-encoding')).toBeNull();
  expect(await identity?.text()).toBe(APP);
  expect(identity?.headers.get('vary')).toBe('accept-encoding');
  // HEAD serves the same headers with an empty body.
  const head=await uiStatic(new Request('http://local/assets/app-123.js',{method:'HEAD',headers:{'accept-encoding':'br'}}),dir);
  expect(head?.headers.get('content-encoding')).toBe('br');
  expect(await head?.text()).toBe('');
 }finally{rmSync(dir,{recursive:true});}
});

test('a missing sibling falls back to the next accepted coding and then to identity',async()=>{
 const dir=builtAssetFixture({br:false,gz:true});
 try {
  const ask=(coding:string)=>uiStatic(new Request('http://local/assets/app-123.js',{headers:{'accept-encoding':coding}}),dir);
  expect((await ask('br, gzip'))?.headers.get('content-encoding')).toBe('gzip');
  expect(await (await ask('br'))?.text()).toBe(APP);
  expect((await ask('gzip'))?.headers.get('content-encoding')).toBe('gzip');
 }finally{rmSync(dir,{recursive:true});}
});

test('the build emits br and gz siblings for every compressible output and none for compressed formats',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sbarbase-ui-siblings-'));
 try {
  mkdirSync(join(dir,'assets'));
  writeFileSync(join(dir,'index.html'),'<html>console</html>');
  writeFileSync(join(dir,'assets/app-123.js'),APP);
  writeFileSync(join(dir,'assets/index-123.css'),'body{margin:0}');
  writeFileSync(join(dir,'assets/mark-123.svg'),'<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dir,'assets/photo-123.webp'),new Uint8Array([82,73,70,70]));
  writeFileSync(join(dir,'assets/photo-123.avif'),new Uint8Array([0,0,0,32]));
  const first=writePrecompressedSiblings(dir);
  for(const name of ['index.html','assets/app-123.js','assets/index-123.css','assets/mark-123.svg']) {
   expect(existsSync(join(dir,name+'.br'))).toBe(true);expect(existsSync(join(dir,name+'.gz'))).toBe(true);
  }
  for(const name of ['assets/photo-123.webp','assets/photo-123.avif']) {
   expect(existsSync(join(dir,name+'.br'))).toBe(false);expect(existsSync(join(dir,name+'.gz'))).toBe(false);
  }
  // Each sibling decompresses back to the built bytes, and a re-emission is byte for byte
  // identical: no timestamp is embedded, so a rebuild cannot churn the served artifacts.
  const source=readFileSync(join(dir,'assets/app-123.js'));
  expect(brotliDecompressSync(readFileSync(join(dir,'assets/app-123.js.br'))).equals(source)).toBe(true);
  expect(gunzipSync(readFileSync(join(dir,'assets/app-123.js.gz'))).equals(source)).toBe(true);
  const brotliBefore=readFileSync(join(dir,'assets/app-123.js.br'));
  const gzipBefore=readFileSync(join(dir,'assets/app-123.js.gz'));
  writePrecompressedSiblings(dir);
  expect(readFileSync(join(dir,'assets/app-123.js.br')).equals(brotliBefore)).toBe(true);
  expect(readFileSync(join(dir,'assets/app-123.js.gz')).equals(gzipBefore)).toBe(true);
  expect(first.length).toBe(8);
 }finally{rmSync(dir,{recursive:true});}
});

test('a build that writes nothing writes no siblings, even beside a directory an earlier build left',()=>{
 const root=mkdtempSync(join(tmpdir(),'sbarbase-ui-writeless-'));
 const outDir=join(root,'.lab/ui');
 const hooks=()=>precompressedSiblings() as unknown as {configResolved:(config:unknown)=>void;closeBundle:()=>void};
 try {
  mkdirSync(outDir,{recursive:true});
  writeFileSync(join(outDir,'index.html'),'<html>earlier</html>');
  const writeless=hooks();
  writeless.configResolved({root,build:{outDir:'.lab/ui',write:false}});
  writeless.closeBundle();
  expect(existsSync(join(outDir,'index.html.br'))).toBe(false);expect(existsSync(join(outDir,'index.html.gz'))).toBe(false);
  // A build that writes, over the same existing directory, still compresses what it wrote.
  const writing=hooks();
  writing.configResolved({root,build:{outDir:'.lab/ui'}});
  writing.closeBundle();
  expect(existsSync(join(outDir,'index.html.br'))).toBe(true);expect(existsSync(join(outDir,'index.html.gz'))).toBe(true);
 }finally{rmSync(root,{recursive:true});}
});
