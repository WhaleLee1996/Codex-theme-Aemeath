import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {normalizeConfig} from '../src/core.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('production build is self-contained without preview, history, diagnostics or personal files',async t=>{
  const parent=path.join(root,'.test-tmp');fs.mkdirSync(parent,{recursive:true});
  const workspace=fs.mkdtempSync(path.join(parent,'production-build-'));
  t.after(()=>{assert.ok(fs.realpathSync(workspace).startsWith(fs.realpathSync(parent)+path.sep));fs.rmSync(workspace,{recursive:true});});
  for(const dir of ['src','adapters'])fs.cpSync(path.join(root,dir),path.join(workspace,dir),{recursive:true});
  fs.mkdirSync(path.join(workspace,'scripts'));
  fs.copyFileSync(path.join(root,'scripts/build.mjs'),path.join(workspace,'scripts/build.mjs'));
  fs.copyFileSync(path.join(root,'package.json'),path.join(workspace,'package.json'));
  const run=spawnSync(process.execPath,['scripts/build.mjs'],{cwd:workspace,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  const {reference,template}=await import(pathToFileURL(path.join(workspace,'dist/reference.mjs')).href);
  const config=normalizeConfig({},reference,[]);
  assert.deepEqual(config.pinnedProjects,[null,null,null,null]);assert.equal(config.welcomeWidth,760);
  assert.equal(config.themeAdjustments.rose.opacity,30);assert.equal(config.themeAdjustments.plum.opacity,72);
  assert.equal(config.themeAdjustments.plum.cardBlur,4);assert.equal(config.breathPeriod,6);
  assert.ok(template.includes('data-companion-position="left"'));assert.ok(template.includes('data-setting="enabled"'));
  assert.equal(fs.existsSync(path.join(workspace,'handoff')),false);
  assert.equal(fs.existsSync(path.join(workspace,'data')),false);
  // Removing a required token from both themes must not silently shrink the contract.
  const themePath=path.join(workspace,'src/themes.json'),themes=JSON.parse(fs.readFileSync(themePath,'utf8'));
  for(const theme of Object.values(themes))delete theme.tokens.ink;
  fs.writeFileSync(themePath,JSON.stringify(themes));
  const invalid=spawnSync(process.execPath,['scripts/build.mjs'],{cwd:workspace,encoding:'utf8'});
  assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/Missing theme token: rose.ink/);

});
