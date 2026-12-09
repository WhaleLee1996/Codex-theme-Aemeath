import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const program=`import sys,json,hashlib
sys.path.insert(0,'scripts')
from native_patches import native_replacements
case=json.loads(sys.stdin.read())
name=case.get('file','webview/assets/fixture.js')
raw=case.get('source','prefix ORIGINAL suffix').encode()
class Source:
 def read(self,path): return raw
patch={'id':'fixture-fix','file':name,'before':'ORIGINAL','after':'CORRECTED'}
patch.update(case.get('patch',{}))
adapter={'sourceFiles':{name:hashlib.sha256(raw).hexdigest()},'nativePatches':[patch]}
if case.get('hashMismatch'): adapter['sourceFiles'][name]='0'*64
if case.get('unpin'): adapter['sourceFiles']={}
if case.get('duplicateId'): adapter['nativePatches'].append(dict(patch))
if case.get('noPatches'): adapter.pop('nativePatches')
try:
 replacements,records=native_replacements(Source(),adapter)
 print(json.dumps({'result':{k:v.decode() for k,v in replacements.items()},'records':records}))
except ValueError as error:
 print(json.dumps({'error':str(error)}))
`;
function run(data){const result=spawnSync('python',['-B','-c',program],{cwd:root,input:JSON.stringify(data),encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);}
test('native fix changes exactly the pinned statement and records both digests',()=>{
 const r=run({});assert.equal(r.result['webview/assets/fixture.js'],'prefix CORRECTED suffix');assert.equal(r.records.length,1);assert.notEqual(r.records[0].sourceSha256,r.records[0].resultSha256);
});
test('native fix rejects a changed source hash',()=>assert.match(run({hashMismatch:true}).error,/hash changed/));
test('native fix rejects missing, repeated and already-applied targets',()=>{
 for(const source of['prefix absent suffix','ORIGINAL ORIGINAL','CORRECTED','ORIGINAL CORRECTED'])assert.match(run({source}).error,/exactly one unchanged target/);
});
test('native fix requires a pinned renderer path',()=>{
 assert.match(run({unpin:true}).error,/Unpinned/);
 for(const file of['../fixture.js','webview/assets/../../host.js','.vite/build/main.js','webview/assets/a\\b.js'])assert.match(run({file}).error,/Unpinned/);
});
test('native fix rejects duplicate IDs and empty replacements',()=>{
 assert.match(run({duplicateId:true}).error,/duplicate/);
 assert.match(run({patch:{after:''}}).error,/exactly one/);
});
test('adapters without native fixes keep their native bundles unchanged',()=>assert.deepEqual(run({noPatches:true}),{result:{},records:[]}));
