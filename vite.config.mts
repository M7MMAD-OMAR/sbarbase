import {existsSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {brotliCompressSync,gzipSync,constants} from 'node:zlib';
import {defineConfig,type Plugin} from 'vite';

// Preserve dependency client directives in their containing output chunk.
// The browser console has no server components. Moving the directive to the
// Lucide chunk keeps its client boundary while normal tree shaking applies.
function clientBoundaries():Plugin {
 const clientModules=new Set<string>();
 return {
  name:'client-boundaries',apply:'build',
  buildStart(){clientModules.clear();},
  transform(code,id) {
   if(!code.includes('use client'))return;
   const statements=this.parse(code).body;
   for(const statement of statements) {
    if(statement.type!=='ExpressionStatement'||statement.expression.type!=='Literal'||typeof statement.expression.value!=='string')break;
    if(statement.expression.value==='use client') {
     clientModules.add(id);
     // Keep offsets intact for subsequent transforms.
     return {code:code.slice(0,statement.start)+code.slice(statement.start,statement.end).replace(/[^\r\n]/g,' ')+code.slice(statement.end),map:null};
    }
   }
  },
  renderChunk(code,chunk) {
   if(Object.keys(chunk.modules).some(id=>clientModules.has(id)))return {code:'"use client";\n'+code,map:null};
  }
 };
}

// Text outputs the console serves get precompressed siblings; webp and avif are
// already compressed formats, so they keep only the raw file as identity fallback.
const COMPRESSIBLE=/\.(?:js|css|svg)$/;
const COMPRESSIBLE_OUTPUT=(name:string)=>name==='index.html'||COMPRESSIBLE.test(name);

/** Brotli (quality 11) and gzip (level 9) siblings of one file's bytes. Deterministic:
 * Bun's zlib embeds no timestamp (the gzip header MTIME stays 0), so equal inputs
 * compress to equal outputs. The quality is spelled 11 because zlib.constants carries
 * no BROTLI_QUALITY_MAX on Bun. */
export function compressedSiblings(bytes:Buffer):{br:Buffer;gz:Buffer} {
 return {br:brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}),
         gz:gzipSync(bytes,{level:9})};
}

/** Writes `name.br` and `name.gz` beside every compressible file of a built directory
 * (the hashed assets and index.html). The raw files stay: they are the identity fallback. */
export function writePrecompressedSiblings(outDir:string):string[] {
 const written:string[]=[];
 const visit=(directory:string):void=>{
  for(const entry of readdirSync(directory,{withFileTypes:true})) {
   if(entry.isDirectory()) {visit(join(directory,entry.name));continue;}
   if(entry.name.endsWith('.br')||entry.name.endsWith('.gz'))continue;
   if(!COMPRESSIBLE_OUTPUT(entry.name))continue;
   const file=join(directory,entry.name);
   const {br,gz}=compressedSiblings(readFileSync(file));
   writeFileSync(file+'.br',br);writeFileSync(file+'.gz',gz);
   written.push(file+'.br',file+'.gz');
  }
 };
 visit(outDir);
 return written;
}

// Emit the precompressed siblings after every other file is on disk. configResolved
// captures the final outDir so a CLI override (the staged build of lab/console_build_check.py)
// is compressed too, not the default directory. A build that writes nothing (the analysis
// in tests/ui-client-boundaries.test.ts) writes no siblings either, whether or not a
// directory from an earlier build is still there.
export function precompressedSiblings():Plugin {
 let outDir='';let writes=true;
 return {
  name:'precompressed-siblings',apply:'build',
  configResolved(config){outDir=resolve(config.root,config.build.outDir);writes=config.build.write!==false;},
  closeBundle(){if(writes&&existsSync(outDir))writePrecompressedSiblings(outDir);}
 };
}

export default defineConfig({
 root:'ui',plugins:[clientBoundaries(),precompressedSiblings()],
 build:{outDir:'../.lab/ui',emptyOutDir:true,rolldownOptions:{output:{codeSplitting:{groups:[
  // React, its DOM renderer and scheduler share runtime initialization.
  {name:'react-runtime',test:/node_modules[\/](?:react|react-dom|scheduler)[\/]/},
  // Isolate the icon library so its retained directive marks only its chunk.
  {name:'lucide',test:/node_modules[\/]lucide-react[\/]/,includeDependenciesRecursively:false}
 ]}}}},
 server:{host:'127.0.0.1',strictPort:true}
});
