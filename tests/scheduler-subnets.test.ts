import {afterAll,beforeAll,expect,test} from 'bun:test';
import {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {currentRules,dockerSubnets,refresh} from '../lab/scheduler';

// The scheduler's Docker spawns, counted through a fake `docker` put on PATH: `network ls -q` answers the
// ids file, `network inspect` answers the subnets file unless its fail marker exists, and every call
// appends its arguments to a log the tests count. The scheduler keeps its answer between polls in the
// module, so these tests run in one order, like the refreshes of one scheduler process do.
let bin='',log='',idsFile='',subnetsFile='',lsFail='',inspectFail='';
const path=process.env.PATH;
const saved:Record<string,string|undefined>={};
beforeAll(()=>{
 bin=mkdtempSync(join(tmpdir(),'sbar-fake-docker-'));
 log=join(bin,'calls.log');idsFile=join(bin,'ids');subnetsFile=join(bin,'subnets');
 lsFail=join(bin,'ls-fails');inspectFail=join(bin,'inspect-fails');
 writeFileSync(join(bin,'docker'),`#!/bin/sh
printf '%s\\n' "$*" >> "$SBAR_TEST_DOCKER_LOG"
if [ "$1 $2" = "network ls" ]; then
 [ -e "$SBAR_TEST_DOCKER_LS_FAIL" ] && exit 1
 cat "$SBAR_TEST_DOCKER_IDS"
 exit 0
fi
if [ "$1 $2" = "network inspect" ]; then
 [ -e "$SBAR_TEST_DOCKER_INSPECT_FAIL" ] && exit 1
 cat "$SBAR_TEST_DOCKER_SUBNETS"
 exit 0
fi
exit 1
`);
 chmodSync(join(bin,'docker'),0o755);
 for(const [key,value] of Object.entries({SBAR_TEST_DOCKER_LOG:log,SBAR_TEST_DOCKER_IDS:idsFile,SBAR_TEST_DOCKER_SUBNETS:subnetsFile,SBAR_TEST_DOCKER_LS_FAIL:lsFail,SBAR_TEST_DOCKER_INSPECT_FAIL:inspectFail})){saved[key]=process.env[key];process.env[key]=value;}
 process.env.PATH=`${bin}:${path??''}`;
});
afterAll(()=>{
 process.env.PATH=path;
 for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 rmSync(bin,{recursive:true,force:true});
});
const count=(command:string)=>readFileSync(log,'utf8').split('\n').filter(line=>line.startsWith(command)).length;
const answer=(ids:string,subnets:string)=>{writeFileSync(idsFile,ids);writeFileSync(subnetsFile,subnets);};

test('with no Docker answer at all no rules are built and no network is inspected', async()=>{
 writeFileSync(lsFail,'');
 await refresh();
 expect(currentRules()).toBeNull();
 expect(count('network ls -q')).toBe(1);
 expect(count('network inspect')).toBe(0);
});

test('three refreshes over an unchanged network list inspect the networks exactly once', async()=>{
 rmSync(lsFail,{force:true});
 answer('aaa\nbbb\n','10.1.0.0/16 10.2.0.0/16 ');
 const first=await dockerSubnets();
 expect(first).toEqual(['10.1.0.0/16','10.2.0.0/16']);
 expect(await dockerSubnets()).toBe(first);
 expect(await dockerSubnets()).toBe(first);
 expect(count('network ls -q')).toBe(4);
 expect(count('network inspect')).toBe(1);
});

test('a changed network list is inspected again', async()=>{
 answer('aaa\nbbb\nccc\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 ');
 expect(await dockerSubnets()).toEqual(['10.1.0.0/16','10.2.0.0/16','10.3.0.0/16']);
 expect(count('network inspect')).toBe(2);
});

test('a failed inspect keeps the subnets in force and the changed list is inspected again until it answers', async()=>{
 writeFileSync(inspectFail,'');
 answer('aaa\nbbb\nccc\nddd\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 10.4.0.0/16 ');
 expect(await dockerSubnets()).toBeNull();
 expect(await dockerSubnets()).toBeNull();
 expect(count('network inspect')).toBe(4);
 rmSync(inspectFail,{force:true});
 const recovered=await dockerSubnets();
 expect(recovered).toEqual(['10.1.0.0/16','10.2.0.0/16','10.3.0.0/16','10.4.0.0/16']);
 expect(count('network inspect')).toBe(5);
 // The recovered list is the one now in force: the same list at the next poll inspects nothing.
 expect(await dockerSubnets()).toBe(recovered);
 expect(count('network inspect')).toBe(5);
});

test('a list that changes back is not inspected again when the subnets in force came from exactly it', async()=>{
 answer('aaa\nbbb\nccc\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 ');
 expect(await dockerSubnets()).toEqual(['10.1.0.0/16','10.2.0.0/16','10.3.0.0/16']);
 expect(count('network inspect')).toBe(6);
 // A fourth id appears and its inspect fails: the previous answer stays in force.
 writeFileSync(inspectFail,'');
 answer('aaa\nbbb\nccc\nddd\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 10.4.0.0/16 ');
 expect(await dockerSubnets()).toBeNull();
 // The fourth id disappears again: the list equals the one the subnets in force came from, so nothing
 // is inspected and the previous answer stays.
 answer('aaa\nbbb\nccc\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 ');
 expect(await dockerSubnets()).toEqual(['10.1.0.0/16','10.2.0.0/16','10.3.0.0/16']);
 expect(count('network inspect')).toBe(7);
 rmSync(inspectFail,{force:true});
});

test('an empty network list answers no subnets without an inspect, and a network added later is inspected', async()=>{
 answer('','');
 expect(await dockerSubnets()).toEqual([]);
 expect(count('network inspect')).toBe(7);
 answer('aaa\nbbb\nccc\n','10.1.0.0/16 10.2.0.0/16 10.3.0.0/16 ');
 expect(await dockerSubnets()).toEqual(['10.1.0.0/16','10.2.0.0/16','10.3.0.0/16']);
 expect(count('network inspect')).toBe(8);
});

test('a refresh keeps the rules through a daemon that stopped answering and does not inspect an unchanged list again', async()=>{
 await refresh();
 expect(currentRules()).not.toBeNull();
 expect(count('network inspect')).toBe(8);
 writeFileSync(lsFail,'');
 await refresh();
 expect(currentRules()).not.toBeNull();
});
