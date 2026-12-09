// Explicit, dependency-injected startup policy. Tests exercise failure paths.
import {compareVersions} from './update-protocol.mjs';
export async function maintain(ops,{prepareOnly=false,native=false,online=true}={}){
 const notes=[];let probe=await ops.inspect();
 if(probe.processes.length&&!prepareOnly)return {busy:true,notes};
 if(!prepareOnly){await ops.recoverInterrupted();await ops.verifyOrRepair();}
 await ops.cleanup(!probe.processes.length);
 if(native)return {notes};
 if(online){try{await ops.refreshTheme();}catch(e){notes.push({kind:'offline',message:e.message});}}
 let status=await ops.status();
 if(!['prepared','applying','probe','ready','trial','repairing'].includes(status.native.phase)&&!['prepared','applying','trial','restoring'].includes(status.theme.phase)){
  const installed=await ops.installedVersion(probe);
  if(installed&&compareVersions(installed.version,status.appVersion)>0&&!(status.native.blockedApp===installed.version&&status.native.blockedTheme===status.buildVersion)){
   try{await ops.prepareNative(installed);}catch(e){notes.push({kind:'adapter-deferred',message:e.message});}
  }
 }
 status=await ops.status();
 if(status.native.phase!=='prepared'&&['idle','stable','rolled-back'].includes(status.theme.phase)&&compareVersions(status.buildVersion,status.themeVersion)>0){
  try{await ops.prepareTheme();}catch(e){notes.push({kind:'theme-deferred',message:e.message});}
 }
 if(prepareOnly)return {prepared:true,notes};
 status=await ops.status();
 if(status.native.phase==='prepared'){
  try{await ops.applyNative();await ops.probeNative();}catch(e){
   // No personal data has been opened. Recover before falling back to the pin.
   await ops.restoreNative();notes.push({kind:'native-restored',message:e.message});
  }
 }
 status=await ops.status();
 if(status.theme.phase==='prepared'){
  try{await ops.applyTheme();}catch(e){await ops.recoverInterrupted();await ops.verifyOrRepair();notes.push({kind:'theme-restored',message:e.message});}
 }
 await ops.verifyOrRepair();
 return {notes,automatic:true};
}
