import test from 'node:test';
import assert from 'node:assert/strict';
import {reference} from '../dist/reference.mjs';
import {normalizeConfig,serializeConfig,changeTheme} from '../src/core.mjs';

const glass = c => [c.opacity,c.cardBlur,c.composerOpacity,c.composerBlur];
test('v7 glass migration copies each resolved theme independently, preserving zero and ignoring stale active aliases',()=>{
  const old={schemaVersion:7,theme:'plum',opacity:95,cardBlur:24,duration:120,
    companionPosition:'free',companionFreePosition:{x:.2,y:.7},companionSize:96,
    pinnedProjects:[{key:'local:local:one',name:'Pinned'},null,null,null],
    themeAdjustments:{plum:{opacity:0,cardBlur:5,duration:15,wallpaperId:'plum-last'},rose:{opacity:87,cardBlur:0,duration:60,wallpaperId:'rose-last'}}};
  const untouched=structuredClone(old),c=normalizeConfig(old,reference,[]);
  assert.equal(c.schemaVersion,8);assert.deepEqual(glass(c),[0,5,0,5]);assert.equal(c.duration,15);
  assert.deepEqual(c.pinnedProjects,old.pinnedProjects);assert.deepEqual(c.companionFreePosition,old.companionFreePosition);assert.equal(c.companionPosition,'free');
  changeTheme(c,'rose',reference.themes);assert.deepEqual(glass(c),[87,0,87,0]);assert.equal(c.duration,60);assert.equal(c.wallpaperId,'rose-last');
  assert.deepEqual(normalizeConfig(serializeConfig(c),reference,[]),c);assert.deepEqual(old,untouched);
});

test('pre-v7 active aliases resolve before the independent composer values are seeded',()=>{
  const c=normalizeConfig({schemaVersion:6,theme:'rose',opacity:85,cardBlur:5,haloBlur:3,themeAdjustments:{rose:{opacity:80,cardBlur:2},plum:{opacity:10,cardBlur:0}}},reference,[]);
  assert.deepEqual(glass(c),[85,5,85,5]);changeTheme(c,'plum',reference.themes);assert.deepEqual(glass(c),[10,0,10,0]);assert.equal(c.haloBlur,3);
  const fresh=normalizeConfig(null,reference,[]);assert.deepEqual(glass(fresh),[72,4,72,4]);
  changeTheme(fresh,'rose',reference.themes);assert.deepEqual(glass(fresh),[30,0,30,0]);
});

test('v8 card and composer values survive theme switches and export/import without rejoining',()=>{
  const c=normalizeConfig({schemaVersion:7,theme:'plum',opacity:44,cardBlur:5},reference,[]);
  Object.assign(c,{opacity:10,cardBlur:0,composerOpacity:90,composerBlur:18});
  changeTheme(c,'rose',reference.themes);Object.assign(c,{opacity:80,cardBlur:17,composerOpacity:0,composerBlur:0});
  const exported=serializeConfig(c);exported.composerOpacity=95;exported.composerBlur=24;
  const restored=normalizeConfig(exported,reference,[]);assert.deepEqual(glass(restored),[80,17,0,0]);
  changeTheme(restored,'plum',reference.themes);assert.deepEqual(glass(restored),[10,0,90,18]);
  assert.deepEqual(normalizeConfig(serializeConfig(restored),reference,[]),restored);
});

test('composer glass bounds and invalid values do not change the card settings',()=>{
  const c=normalizeConfig({schemaVersion:8,theme:'plum',themeAdjustments:{plum:{opacity:44,cardBlur:5,composerOpacity:-4,composerBlur:100},rose:{opacity:81,cardBlur:2,composerOpacity:Infinity,composerBlur:'bad'}}},reference,[]);
  assert.deepEqual(glass(c),[44,5,0,24]);assert.equal(c.themeAdjustments.rose.opacity,81);assert.equal(c.themeAdjustments.rose.cardBlur,2);
  assert.ok(Number.isFinite(c.themeAdjustments.rose.composerOpacity));assert.ok(Number.isFinite(c.themeAdjustments.rose.composerBlur));
});
