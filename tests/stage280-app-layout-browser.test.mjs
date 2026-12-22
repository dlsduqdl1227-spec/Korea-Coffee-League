import assert from 'node:assert/strict';
import fs from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createAllDebriefFixture} from './helpers/all-debrief-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';

const api=await createAllDebriefFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
const out='tmp/stage280-qa';fs.mkdirSync(out,{recursive:true});
const before=JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all()),report=[];
async function check(page,label,root='body'){
 for(const width of [360,768,1440]){
  await page.setViewportSize({width,height:950});
  const info=await inspectPage(page),contrast=await auditTextContrast(page,root);
  report.push({label,width,pageOverflow:info.pageOverflow,contrast});
  assert.equal(info.pageOverflow,false,label+' horizontal overflow at '+width);
  assert.deepEqual(contrast,[],label+' text contrast at '+width);
  assert.deepEqual(info.brokenImages,[],label+' image');
  assert.deepEqual(page.qaErrors,[],label+' script');assert.deepEqual(page.qaMissing,[],label+' asset');
  if(width!==768)await page.screenshot({path:out+'/'+label+'-'+width+'.png'});
 }
}
try{
 const home=await qa.page();await home.goto(qa.origin+'/');
 await home.waitForFunction(()=>!document.documentElement.classList.contains('kcl-home-intro'));
 const title='KCL 평가시스템',labels=['대회 평가','선수 디브리핑','회원가입','운영센터'];
 const welcome=home.locator('.home-welcome');
 assert.deepEqual(await home.getByRole('heading',{level:1}).allTextContents(),[title]);
 assert.equal(await home.title(),'KOREA COFFEE LEAGUE · KCL 평가시스템');
 assert.equal(await home.getByRole('heading',{level:1}).evaluate(el=>el.closest('[lang]').lang),'ko');
 assert.equal(await welcome.locator('#home-title').innerText(),title);
 const menu=home.getByRole('navigation',{name:'홈 메뉴'});
 assert.equal((await menu.innerText()).replace(/[→\s]+/g,''),labels.join('').replace(/\s+/g,''),'the entry menu needs no explanatory copy');
 for(const label of labels)assert.equal(await menu.getByRole('link',{name:label,exact:true}).count(),1);
 const brand=welcome.locator('.home-welcome-brand');
 assert.equal(await brand.textContent(),'KOREA COFFEE LEAGUE');
 assert.ok(await brand.evaluate(el=>getComputedStyle(el).fontFamily===getComputedStyle(el.nextElementSibling).fontFamily),'both lines use the same typeface');
 assert.equal(await home.locator('.home-coffee-art').count(),0);
 const guide=home.getByRole('region',{name:'대회 안내',exact:true}),sandbox={window:{}};
 runInNewContext(fs.readFileSync('public/assets/competition-catalog.js','utf8'),sandbox);
 const advertised=Array.from(sandbox.window.KCLCompetitions.all).filter(c=>!c.paused);
 for(const c of advertised)if(['KBC','KTCC','KCAC'].includes(c.code))assert.match(c.label,/^코리아 .+ 챔피언십$/);
 assert.equal(await guide.locator('a,button,[onclick],[role=button],[tabindex]').count(),0,'the guide is not a public competition selection menu');
 const listings=await guide.getByRole('listitem').evaluateAll(rows=>rows.map(row=>({
  name:row.querySelector('h3').textContent,
  logo:row.querySelector('img').getAttribute('src'),
  english:row.querySelector('p').textContent,
  lang:row.querySelector('p').lang
 })));
 assert.deepEqual(listings,advertised.map(c=>({name:c.label,logo:'/assets/logos/'+c.logo,english:c.name,lang:'en'})),'the public guide shows each visible competition’s full Korean and English name with its existing mark');
 await home.waitForFunction(()=>[...document.querySelectorAll('.home-guide-item img')].every(img=>img.complete&&img.naturalWidth>0));
 const paletteDiff=await home.evaluate(()=>{
  const sample=document.createElement('span');
  sample.hidden=true;document.body.append(sample);
  const colors=[
   ['.kcl-home','backgroundColor','bg'],
   ['.home-welcome','backgroundColor','action'],
   ['.home-welcome','borderTopColor','line'],
   ['#home-title','color','paper'],
   ['.home-welcome-brand','color','paper'],
   ['.home-role-card:first-child','backgroundColor','action'],
   ['.home-role-card:first-child','color','paper'],
   ['.home-role-card:nth-child(2)','backgroundColor','paper'],
   ['.home-role-arrow','backgroundColor','tint'],
   ['.home-guide-item img','backgroundColor','action'],
   ['.home-guide-item p','color','muted'],
   ['.home-admin-link','borderTopColor','line']
  ];
  try {
   return colors.filter(([selector,property,token])=>{
    sample.style.color='var(--kcl-shell-'+token+')';
    return getComputedStyle(document.querySelector(selector))[property]!==getComputedStyle(sample).color;
   });
  } finally {sample.remove();}
 });
 assert.deepEqual(paletteDiff,[],'the homepage uses existing KCL shell colors, not a separate palette');
 const entrances=['/assessment/?workspace=judge','/debriefing/','/account/?view=signup','/admin/'];
 assert.deepEqual(await home.locator('.home-role-nav a').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),entrances);
 assert.equal(await home.locator('.home-competitions, [data-kcl-code], a[href^="/competition/"]').count(),0);
 assert.equal(await home.getByRole('link',{name:'KCR 이론시험 응시',exact:true}).count(),0);
 await check(home,'home');
 // Chromium can resolve setViewportSize before the new vw-based grid
 // track is painted. Sample all aligned edges in a single layout pass.
 async function measureHome(page,width,height){
  await page.setViewportSize({width,height});
  await page.waitForFunction(w=>innerWidth===w,width);
  return page.evaluate(async()=>{
   await document.fonts.ready;
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
   const box=sel=>document.querySelector(sel).getBoundingClientRect().toJSON();
   const size=sel=>parseFloat(getComputedStyle(document.querySelector(sel)).fontSize);
   return {hero:box('.home-welcome'),heading:box('#home-title'),logo:box('.home-welcome-brand'),nav:box('.home-role-nav'),
    brandLarger:size('.home-welcome-brand')>size('#home-title')};
  });
 }
 for(const width of [768,1440]){
  const {hero,heading,logo,nav,brandLarger}=await measureHome(home,width,900);
  assert.ok(brandLarger);
  assert.ok(logo.y+logo.height<=heading.y&&heading.y+heading.height<nav.y&&nav.y<hero.y+hero.height,'menu overlaps the dark base without covering the title');
  assert.ok(Math.abs(logo.x-heading.x)<1&&Math.abs(logo.width-heading.width)<1,'the logo and headline share the same horizontal bounds');
  const tops=await home.locator('.home-role-nav a:visible').evaluateAll(cards=>cards.map(card=>card.getBoundingClientRect().top));
  assert.equal(tops[0],tops[1],'judge and player entrances sit together on desktop');
  assert.ok(tops[2]>tops[0]&&tops[2]===tops[3],'signup and admin share the secondary row');
  const guideBox=await guide.boundingBox();
  assert.ok(nav.y+nav.height<guideBox.y&&guideBox.y+guideBox.height<=900,'the six guide items fit below the public menu');
 }
 const phone=await qa.page(320,568,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
 await phone.goto(qa.origin+'/');
 for(const [width,height] of [[320,568],[360,720],[390,844],[620,740]]){
  const {logo,heading,brandLarger}=await measureHome(phone,width,height);
  assert.ok(brandLarger);
  const list=await phone.locator('.home-role-nav').evaluate(el=>{
   const {left,width,bottom}=el.getBoundingClientRect();
   const rows=Array.from(el.querySelectorAll('a')).filter(a=>a.getClientRects().length).map(a=>{
    const r=a.getBoundingClientRect(),name=a.querySelector('strong');
    return {label:name.textContent,left:r.left,width:r.width,top:r.top,bottom:r.bottom,height:r.height,
     nameFits:name.scrollWidth<=name.clientWidth+1,nameSize:parseFloat(getComputedStyle(name).fontSize),
     hasArrow:a.querySelector('[aria-hidden=true]').getClientRects().length>0};
   });
   return {left,width,bottom,rows};
  });
  assert.deepEqual(list.rows.map(row=>row.label),labels);
  list.rows.forEach((row,i)=>{
   if(i<2){
    assert.equal(row.left,list.left);
    assert.equal(row.width,list.width,'each primary mobile menu fills its row');
   }
   if(i===3)assert.ok(row.top===list.rows[2].top&&row.left>=list.rows[2].left+list.rows[2].width,'secondary links do not overlap');
   else assert.ok(i===0||row.top>=list.rows[i-1].bottom,'each primary menu has its own row');
   assert.ok(row.height>=(i<2?68:44)&&row.nameSize>=(i<2?16:14)&&row.nameFits&&row.hasArrow,'readable role links at '+width);
  });
  assert.ok(list.bottom<=height,'all four entrances are visible at '+width+'×'+height);
  assert.ok(await phone.locator('.home-welcome-brand').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.clientHeight<parseFloat(getComputedStyle(el).lineHeight)*1.5),'one-line KCL wordmark at '+width);
  assert.ok(logo.y+logo.height<=heading.y&&heading.y+heading.height<=list.rows[0].top,'mobile branding sits above the menu');
  assert.ok(Math.abs(logo.x-heading.x)<1&&Math.abs(logo.width-heading.width)<1,'logo and title align on a '+width+'px phone');
  const compactGuide=await phone.locator('.home-guide-item').evaluateAll(rows=>rows.map(row=>{
   const r=row.getBoundingClientRect();
   return {top:r.top,bottom:r.bottom,namesFit:[...row.querySelectorAll('h3,p')].every(name=>name.scrollWidth<=name.clientWidth+1)};
  }));
  assert.equal(compactGuide.length,6);
  assert.ok(compactGuide.every(row=>row.namesFit)&&compactGuide[0].top===compactGuide[1].top&&compactGuide[2].top>compactGuide[0].top,'two readable bilingual guide columns even on narrow screens');
  if(width===390)assert.ok(compactGuide.at(-1).bottom<=height,'all six logos and names are visible on a 390px phone');
  assert.equal(await phone.locator('#home-title').evaluate(h=>h.scrollWidth<=h.clientWidth+1),true,'title does not clip at '+width);
  assert.equal((await inspectPage(phone)).pageOverflow,false);
  if(width===320||width===390)await phone.screenshot({path:out+'/home-touch-'+width+'.png'});
 }
 await phone.setViewportSize({width:320,height:568});
 const signupLink=phone.getByRole('link',{name:'회원가입',exact:true});
 await signupLink.tap();
 await phone.getByRole('button',{name:'가입 신청',exact:true}).waitFor();
 assert.deepEqual(await auditTextContrast(phone,'#account-request'),[],'signup labels and placeholders are readable');
 assert.ok(await phone.locator('#account-name').evaluate(el=>{
  const hint=getComputedStyle(el,'::placeholder');
  return hint.opacity==='1'&&hint.color===getComputedStyle(document.querySelector('#account-intro')).color;
 }),'the name hint uses the account text palette instead of the browser default');
 assert.equal(await phone.locator('#account-back').getAttribute('href'),'/');
 const email='coffeemagazine@coffeero.com';
 for(const hash of ['privacy','usage']){
  const link=phone.locator('#account-signup-guide a[href="/guide/#'+hash+'"]');
  assert.equal(await link.getAttribute('target'),'_blank','do not replace a half-completed form');
 }
 await phone.locator('#account-back').tap();
 await phone.locator('.home-legal').waitFor();
 for(const hash of ['privacy','usage']){
  await phone.locator('.home-legal a[href="/guide/#'+hash+'"]').tap();
  await phone.locator('#'+hash+':target').waitFor();
  assert.ok(await phone.locator('#'+hash+' h2').evaluate(el=>el.getBoundingClientRect().top<innerHeight));
  assert.equal((await inspectPage(phone)).pageOverflow,false);
  assert.equal(await phone.locator('a[href="mailto:'+email+'"]').textContent(),email);
  await phone.goto(qa.origin+'/');
 }
 const playerRow=phone.locator('.home-role-nav a[href="/debriefing/"]');
 const playerBox=await playerRow.boundingBox();
 await playerRow.tap({position:{x:playerBox.width-12,y:playerBox.height/2}});
 await phone.locator('#pStep1.active').waitFor();
 assert.equal(new URL(phone.url()).pathname,'/debriefing/');
 assert.deepEqual(phone.qaErrors,[]);assert.deepEqual(phone.qaMissing,[]);
 await phone.close();
 await home.setViewportSize({width:360,height:800});
 assert.ok(await home.locator('.home-role-nav').evaluate(el=>el.getBoundingClientRect().bottom<800),'all four links are visible without scrolling');
 await home.keyboard.press('Tab');assert.equal(await home.locator('.kcl-skip-link').evaluate(el=>el===document.activeElement),true);
 await home.keyboard.press('Enter');await home.keyboard.press('Tab');assert.equal(await home.locator('.home-role-nav a').first().evaluate(el=>el===document.activeElement),true);
 for(const {code} of api.cases){
  const legacy=qa.origin+'/competition/?comp='+code;
  const html=await (await home.request.get(legacy)).text();
  assert.doesNotMatch(html,/portal-(heading|logo)|\/assets\/logos\//);
  await home.goto(legacy);
  await home.waitForURL(qa.origin+'/');
  assert.equal(await home.locator('.home-role-nav a:visible').count(),4);
 }
 for(const href of entrances){
  await home.goto(qa.origin+'/');await home.locator('.home-role-nav a[href="'+href+'"]').click();assert.equal(home.url(),qa.origin+href);
 }
 for(const route of ['/assessment/','/debriefing/','/admin/','/registry/','/camera/']){
  const page=await qa.page();await page.goto(qa.origin+route);await check(page,'entry-'+route.split('/')[1]);
  if(route==='/assessment/'||route==='/debriefing/'){
   const login=page.locator('.kcl-entry-panel.active');
   assert.ok((await login.boundingBox()).height<720,route+' login card must fit its fields instead of filling the viewport');
  }
  await page.close();
 }
 const registry=await qa.page();await registry.goto(qa.origin+'/registry/?comp=MOB');
 await registry.evaluate(a=>{actor=a;document.getElementById('loginCard').classList.add('hidden');document.getElementById('main').classList.remove('hidden');loadRegistry();},api.actor);
 await registry.waitForFunction(()=>participantRows[0]?.competitionCode==='MOB');
 assert.equal(await registry.locator('#comp').inputValue(),'MOB');
 await check(registry,'registry');
 await registry.getByRole('button',{name:'선수·팀 추가',exact:true}).click();await check(registry,'registry-dialog','#registry-editor-dialog');
 const ops=await qa.page();await ops.goto(qa.origin+'/assessment/?admin=1&competition=KCAC');await ops.evaluate(a=>{_judge=a;loadAdminPanel();},api.actor);
 await ops.locator('#admin-workspace-competition [data-kcl-code=KCAC][aria-pressed=true]').waitFor();
 assert.doesNotMatch(await ops.locator('.ops-current').innerText(),/규정 개편 중/);
 assert.ok(await ops.locator('#pAdmin .ops-steps:visible').count());
 assert.equal(await ops.locator('#admin-tab-planning').getAttribute('aria-pressed'),'true');
 await ops.locator('#admin-tab-run').click();
 assert.equal(await ops.locator('#admin-kcr-class-link').isVisible(),false);
 await ops.locator('#admin-workspace-competition [data-kcl-code=KCR]').click();
 assert.equal(await ops.locator('#admin-kcr-class-link').isVisible(),true);
 assert.equal(await ops.locator('#admin-workspace-competition [data-kcl-code=IKRC]').count(),0);
 assert.equal(await registry.locator('#comp option[value=IKRC]').count(),0);
 await ops.locator('#admin-workspace-competition [data-kcl-code=MOB]').click();
 assert.equal(await ops.locator('#admin-kcr-class-link').isVisible(),false);
 assert.deepEqual(await ops.locator('#admin-comp-list [data-workspace-competition]:visible').evaluateAll(ns=>ns.map(n=>n.dataset.workspaceCompetition)),['MOB']);
 assert.equal(await ops.getByRole('link',{name:'명단·권한',exact:true}).getAttribute('href'),'/registry/?comp=MOB');
 assert.equal(await ops.getByRole('link',{name:'디브리핑 미리보기',exact:true}).getAttribute('href'),'/debriefing/?from=admin&preview=1&comp=MOB');
 await check(ops,'operations');
 const admin=await qa.page();await admin.goto(qa.origin+'/admin/');await admin.evaluate(a=>showAdmin(a),api.actor);await check(admin,'admin-home');
 const judge=await qa.page();await judge.goto(qa.origin+'/assessment/');await judge.evaluate(a=>{_judge=a;refreshParticipantAssignmentsForActiveComp_=()=>{};},api.actor);
 for(const code of ['KBC','MOB','KCR','IKRC','MOC','KTCC','KCAC']){
  await judge.evaluate(code=>{
   _selComp={code,name:code,currentRound:'예선',isActive:true};
   if(code==='KBC')startKbc();if(code==='MOB')startMob();
   if(code==='KCR')initCuppingEval([1,2,3,4,5,6,7,8,9],'예선평가','Blending',false,false,{id:'layout-station',label:'스테이션 1',start:1,end:9});
   if(code==='IKRC')initIkrcSamples(['A-1','A-2'],{id:'layout-station',label:'스테이션 1',prefix:'A',start:1,end:2});
   if(code==='MOC')initMocTargets([1,2]);if(code==='KTCC')initKtccTargets([{num:177,teamName:'긴 팀 이름 레이아웃 확인팀'},{num:178,teamName:'두 번째 팀'}]);
   if(code==='KCAC'){startKcac();document.getElementById('kcac-num').value='177';onKcacParticipantSelected_();}
   stopRegistryLiveSync_();
  },code);
  await check(judge,'judge-'+code);
  const quick=judge.locator('.eval-wrap.active .evaluation-section-navigation button:visible');
  if(await quick.count()){
   const tab=quick.last();
   // Snapshot in the click's own dispatch, excluding independent timer/draft updates.
   await tab.evaluate(button=>{
    const values=()=>Array.from(document.querySelectorAll('.eval-wrap.active input,.eval-wrap.active textarea')).map(node=>[node.id,node.value,node.checked,node.disabled]);
    document.addEventListener('click',event=>{
     if(!button.contains(event.target))return;
     const before=values();
     button.addEventListener('click',()=>{window.__kclNavValues={before,after:values()};},{once:true});
    },{capture:true,once:true});
   });
   await tab.click();
   assert.equal(await tab.getAttribute('aria-current'),'location');
   const values=await judge.evaluate(()=>window.__kclNavValues);
   assert.deepEqual(values.after,values.before,'jumping between evaluation sections must not edit scores, locks or comments');
  }
 }
 for(const c of api.cases){
  const preview=await api.rpc('getAdminDebriefPreview',c.code,c.units[0],'예선',api.actor),page=await qa.page();await page.goto(qa.origin+'/debriefing/');
  await page.waitForFunction(()=>_configs.length>0);await page.evaluate(res=>{renderResult(res);showPanel('pResult');},preview);await check(page,'result-'+c.code);await page.close();
 }
 // This layer must not change an existing PDF layout, even through variable inheritance.
 await ops.evaluate(()=>goRankingByCode('MOB','MOB','예선'));await ops.waitForFunction(()=>_ranking?.ranking?.length>0);await ops.emulateMedia({media:'print'});
 const metric=()=>ops.locator('.rank-row').first().evaluate(el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return {height:r.height,width:r.width,color:s.color,padding:s.padding,font:s.fontFamily};});
 const withLayer=await metric();await ops.locator('link[href*="kcl-refinement.css"]').evaluate(el=>el.disabled=true);assert.deepEqual(await metric(),withLayer,'screen styling must not alter ranking print');
 assert.equal(JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all()),before,'visual checks cannot rewrite saved scores or comments');
 console.log('Stage280: home links/keyboard, three viewport sizes, all entry points, management/dialogs, seven judging/result screens, contrast, print and saved-data preservation passed.');
}finally{fs.writeFileSync(out+'/report.json',JSON.stringify(report,null,2));await qa.close();api.close();}
