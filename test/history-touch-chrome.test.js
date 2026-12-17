'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const h=require('openvibe-shared/browser-harness');
const H=require('./helpers');
if(process.env.OV_SKIP_BROWSER==='1'||!h.findChrome()){console.log('history-touch-chrome: skipped');process.exit(0)}
(async()=>{
 const app=await H.boot(); const tok=H.userToken({subject:H.subject()});
 await H.req(app,'POST','/api/v1/spaces',{token:tok,body:{name:'History',slug:'history'}});
 let r=await H.req(app,'POST','/api/v1/spaces/history/pages',{token:tok,body:{title:'History page',body:H.LONG}}); const id=r.json.page.id;
 await H.req(app,'POST',`/api/v1/pages/${id}/publish`,{token:tok,body:{}});
 await H.req(app,'POST',`/api/v1/pages/${id}/revisions`,{token:tok,body:{expected_revision:1,body:H.LONG+' Revised.'}});
 await H.req(app,'POST',`/api/v1/pages/${id}/publish`,{token:tok,body:{}});
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wiki-touch-')); const b=await h.launch({tmpDir:tmp});
 try{
  const p=await h.openPage(b,await b.newContext(),{width:390,height:844}); await p.goto(app.base+'/w/history/history-page/history');
  const m=await p.evaluate(`(()=>{const a=document.querySelector('.wk-history tbody td:nth-child(3) > a:first-child');const c=document.querySelector('.ov-breadcrumbs a');const ra=a.getBoundingClientRect(),rc=c.getBoundingClientRect();const ta=document.elementFromPoint(ra.left+ra.width/2,ra.top+ra.height/2),tc=document.elementFromPoint(rc.left+rc.width/2,rc.top+rc.height/2);return {aw:ra.width,ah:ra.height,ch:rc.height,cw:rc.width,ahit:ta===a||a.contains(ta),chit:tc===c||c.contains(tc)}})()`);
  assert.ok(m.aw>=44&&m.ah>=44,`rendered history link ${m.aw}x${m.ah}`); assert.ok(m.ahit,'history link hit at centre');
  assert.ok(m.cw>=44&&m.ch>=44,`rendered breadcrumb ${m.cw}x${m.ch}`); assert.ok(m.chit,'breadcrumb hit at centre');
  console.log(`history-touch-chrome: rendered history link ${m.aw}x${m.ah}, breadcrumb ${m.cw}x${m.ch}, both hit at 390px`);
 }finally{await b.close(); await app.stop(); fs.rmSync(tmp,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exit(1)});
