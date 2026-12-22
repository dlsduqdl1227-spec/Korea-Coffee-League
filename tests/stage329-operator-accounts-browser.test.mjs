import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage,openLegacyLogin} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';

test('mobile and desktop email accounts: one signup form, identity-confirmed approval, team access and SMS recovery',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  const originalFetch=globalThis.fetch,sms=new Map();
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'synthetic-key',SOLAPI_API_SECRET:'synthetic-test-key-only-for-fake-provider',SOLAPI_FROM:'01032900999',KCL_LOGIN_SECURITY_PEPPER:'another-synthetic-test-key-only'});
  globalThis.fetch=async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.solapi.com');
    const msg=JSON.parse(opts.body).messages[0];sms.set(msg.to,/\[(\d{6})\]/.exec(msg.text)[1]);
    return Response.json({groupInfo:{count:{registeredSuccess:1,registeredFailed:0,total:1}}});
  };
  const boundaryPassword=prefix=>prefix+crypto.randomUUID().slice(0,7);
  const password=boundaryPassword('P'),replacement=boundaryPassword('N'),temporary=boundaryPassword('T');
  const longEmail='a-long-personal-account-identifier-for-email-login@example.test',adminEmail='qa-admin@example.test',teamEmail='qa-team@example.test';
  const phones=Array.from({length:27},(_,i)=>'01032900'+(101+i)),teamPhone='01032900218';
  const scoreSnapshot=()=>JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all());
  const before=scoreSnapshot(),out='tmp/stage329-qa';
  fs.mkdirSync(out,{recursive:true});
  async function login(page,email,pw){
    await page.locator('#kcl-login-email').fill(email);
    await page.locator('#kcl-login-password').fill(pw);
    await page.locator('.kcl-credential-entry form').getByRole('button',{name:'로그인',exact:true}).click();
  }
  async function verify(page,phone,pw=password){
    await page.getByRole('button',{name:'인증 문자 받기',exact:true}).click();
    await page.locator('#account-code').waitFor();
    assert.equal(await page.locator('#account-password').getAttribute('minlength'),'8');
    assert.equal(await page.locator('#account-password-repeat').getAttribute('minlength'),'8');
    assert.match(sms.get(phone),/^\d{6}$/);
    await page.locator('#account-code').fill(sms.get(phone));
    await page.locator('#account-password').fill(pw);
    await page.locator('#account-password-repeat').fill(pw);
    await page.locator('#account-confirm-button').click();
  }
  async function signup(page,name,phone,email){
    assert.equal(await page.getByRole('button',{name:'인증 문자 받기',exact:true}).count(),0);
    await page.getByLabel('이름',{exact:true}).fill(name);
    await page.getByLabel('휴대폰 번호',{exact:true}).fill(phone);
    await page.getByLabel('이메일 아이디',{exact:true}).fill(email);
    assert.match(await page.locator('#account-phone').inputValue(),/^010-\d{4}-\d{4}$/);
    await page.locator('#account-signup-password').fill(password);
    await page.locator('#account-signup-repeat').fill(password);
    await page.getByRole('button',{name:'가입 신청',exact:true}).click();
    await page.getByRole('link',{name:'로그인으로',exact:true}).waitFor();
    assert.equal(sms.has(phone),false,'applicants do not need an SMS');
  }
  async function check(page,selector,width,label){
    await page.setViewportSize({width,height:860});
    await page.evaluate(()=>window.scrollTo(0,0));
    const state=await inspectPage(page);
    assert.equal(state.pageOverflow,false,label+' page width at '+width);
    assert.deepEqual(state.overflow,[],label+' controls');
    assert.deepEqual(state.duplicateIds,[],label+' IDs');
    const overlapping=await page.locator(selector).evaluate(el=>{
      const boxes=[...el.querySelectorAll('button,a,input:not([type=checkbox])')].filter(node=>node.getClientRects().length).map(node=>node.getBoundingClientRect());
      return boxes.some((a,i)=>boxes.slice(i+1).some(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>2&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2));
    });
    assert.equal(overlapping,false,label+' visible controls cannot overlap');
    const issues=await auditTextContrast(page,selector);
    assert.deepEqual(issues,[],label+' contrast at '+width);
    if(width!==768)await page.screenshot({path:out+'/'+label+'-'+width+'.png',fullPage:true});
  }
  try{
    for(const [i,phone] of phones.entries())await api.rpc('upsertOperatorAccount',{accountType:'JUDGE',name:'심사 계정 '+(i+1),phone,access:'MOB',role:'센서리 심사위원'},api.actor);
    await api.rpc('updateCompetitionAdminSettings',{code:'MOB',isActive:true,currentRound:'예선'},api.actor);
    await api.rpc('updateCompetitionAdminSettings',{code:'KTCC',isActive:false,debriefing:false},api.actor);
    await api.rpc('setLoginSecurityCode',{code:'8329',confirmCode:'8329'},api.actor);
    for(const [i,phone] of phones.entries())if(i>0){
      await api.rpc('submitOperatorSignup',{name:'심사 계정 '+(i+1),email:'judge-'+i+'@example.test',phone,password});
    }

    const judge=await qa.page(320,860);
    await judge.goto(qa.origin+'/assessment/?competition=MOB&workspace=judge');
    await judge.getByRole('link',{name:'회원가입',exact:true}).waitFor();
    assert.equal(await judge.getByRole('link',{name:'기존 팀장 등록',exact:true}).count(),0);
    for(const width of [320,390,768,1440])await check(judge,'#pLogin',width,'judge-login');
    await judge.getByRole('link',{name:'회원가입',exact:true}).click();
    for(const width of [320,390,768,1440])await check(judge,'#account-verify',width,'signup');
    await signup(judge,'심사 계정 1',phones[0],longEmail);
    await judge.getByRole('link',{name:'로그인으로',exact:true}).click();
    await login(judge,longEmail,password);
    await judge.locator('.kcl-credential-entry [role=status]').getByText('가입 승인 대기 중입니다.',{exact:false}).waitFor();
    const admin=await qa.page(390,860);
    await admin.goto(qa.origin+'/admin/');
    await openLegacyLogin(admin);
    await admin.locator('#loginName').fill(api.actor.phone);
    await admin.locator('#loginPhone').fill(api.env.KCL_ADMIN_PASSWORD);
    await admin.locator('#loginSecret').fill(api.env.KCL_ADMIN_SECRET_CODE);
    await admin.locator('#admin-login-button').click();
    await admin.getByRole('link',{name:'가입 승인·계정 관리',exact:true}).click();
    await admin.locator('#account-list li.needs-approval').first().waitFor();
    for(const width of [320,390,768,1440])await check(admin,'#account-manage',width,'account-approvals');
    await admin.locator('#account-list li').filter({hasText:longEmail}).getByRole('checkbox').check();
    assert.equal(await admin.locator('#account-approve').isDisabled(),true);
    await admin.locator('#account-identity-confirm').check();
    await admin.locator('#account-approve').click();
    await admin.locator('#account-list-status').getByText('1건을 승인했습니다.',{exact:true}).waitFor();
    assert.equal(await admin.locator('#account-next').isEnabled(),true,'more than one page is still pending');
    await admin.route('**/api/rpc',async route=>{
      const body=route.request().postDataJSON();
      if(body?.action==='getOperatorAccountRequests'&&body.args?.[0]?.all)await new Promise(resolve=>setTimeout(resolve,350));
      await route.continue();
    });
    await admin.locator('#account-select-all').check();
    await admin.getByText('승인 가능한 신청 26건 · 아래에서',{exact:false}).waitFor();
    await admin.locator('#account-identity-confirm').check();
    await admin.locator('#account-approve').click();
    await admin.locator('#account-list-status').getByText('26건을 승인했습니다.',{exact:true}).waitFor();
    await login(judge,longEmail,password);
    await judge.locator('#pSelect.active').waitFor();
    assert.equal(await judge.evaluate(()=>_judge.name),'심사 계정 1');
    await judge.goto(qa.origin+'/account/?view=manage');
    await judge.getByText('가입 승인과 계정 관리는 전체 관리자만 사용할 수 있습니다.',{exact:true}).waitFor();
    assert.equal(await judge.locator('#account-manage').isVisible(),false);
    await admin.locator('#account-enroll-link').click();
    await admin.locator('#account-email').fill(adminEmail);
    assert.equal(await admin.locator('#account-phone').isVisible(),false);
    await verify(admin,api.actor.phone);
    await admin.locator('#account-manage:not([hidden])').waitFor();
    assert.equal(await admin.locator('#account-activate-form').count(),0);
    assert.equal((await api.rpc('getOperatorAccountMode')).cutover,true);
    const team=await qa.page(390,860);
    await team.goto(qa.origin+'/account/?view=team&next='+encodeURIComponent('/assessment/?competition=MOB&workspace=team'));
    await team.waitForURL(url=>url.searchParams.get('view')==='signup');
    await signup(team,'기존 팀장',teamPhone,teamEmail);
    await team.getByRole('link',{name:'로그인으로',exact:true}).click();
    await team.locator('#kcl-login-email').waitFor();
    assert.equal(await team.locator('#judge-legacy-login').isVisible(),false);
    assert.equal(await team.locator('.kcl-legacy-login').count(),0);
    await login(team,teamEmail,password);
    await team.getByText('가입 승인 대기 중입니다.',{exact:false}).waitFor();
    await admin.reload();
    const leadRow=admin.locator('#account-list li').filter({hasText:teamEmail});
    await leadRow.getByRole('combobox',{name:'담당 대회',exact:true}).waitFor();
    for(const width of [320,390,768,1440])await check(admin,'#account-manage',width,'direct-team-approval');
    await leadRow.getByRole('checkbox').check();
    assert.equal(await admin.locator('#account-approve').isDisabled(),true);
    await leadRow.getByRole('combobox',{name:'담당 대회',exact:true}).selectOption('MOB');
    assert.equal(await admin.locator('#account-approve').isDisabled(),true);
    await leadRow.getByLabel('역할',{exact:true}).selectOption('team');
    assert.equal(await admin.locator('#account-approve').isDisabled(),true,'identity confirmation is still required');
    await admin.locator('#account-identity-confirm').check();
    await admin.locator('#account-approve').click();
    await admin.getByText('1건을 승인했습니다.',{exact:true}).waitFor();
    await login(team,teamEmail,password);
    await team.locator('#team-workspace-title[data-kcl-code=MOB]').waitFor();
    assert.deepEqual(await team.locator('#team-comp-list [data-team-competition]').evaluateAll(ns=>ns.map(n=>n.dataset.teamCompetition)),['MOB']);
    await admin.locator('[data-account-tab=active]').click();
    const reset=admin.getByRole('button',{name:'심사 계정 1 비밀번호 재설정',exact:true});
    await reset.click();
    assert.equal(await admin.locator('#account-reset-temp').getAttribute('minlength'),'8');
    await admin.locator('#account-reset-current').fill(password);
    await admin.locator('#account-reset-temp').fill(temporary);
    await admin.getByRole('button',{name:'임시 비밀번호 저장',exact:true}).click();
    await admin.locator('#account-list-status').getByText('임시 비밀번호를 설정했습니다.',{exact:false}).waitFor();
    await judge.goto(qa.origin+'/assessment/?competition=MOB&workspace=judge');
    await login(judge,longEmail,temporary);
    await judge.locator('#kcl-login-new-password').waitFor();
    assert.equal(await judge.locator('#kcl-login-new-password').getAttribute('minlength'),'8');
    await judge.locator('#kcl-login-new-password').fill(replacement);
    await judge.getByRole('button',{name:'비밀번호 변경 후 로그인',exact:true}).click();
    await judge.locator('#pSelect.active').waitFor();
    await judge.goto(qa.origin+'/account/?view=reset&next=%2Fassessment%2F');
    await judge.locator('#account-email').fill(longEmail);
    await judge.locator('#account-phone').fill(phones[0]);
    await verify(judge,phones[0],password);
    await judge.getByRole('link',{name:'로그인으로',exact:true}).waitFor();
    assert.equal((await api.rpc('getOperatorAccountMode')).cutover,true);
    const fresh=await qa.page(320,860);await fresh.goto(qa.origin+'/admin/');
    await fresh.locator('#kcl-login-email').waitFor();
    assert.equal(await fresh.locator('#loginSecret').isVisible(),false);
    await login(fresh,adminEmail,password);
    await fresh.locator('#adminMain').waitFor();
    await fresh.goto(qa.origin+'/registry/');await fresh.locator('#main').waitFor();
    const competitionState=()=>api.db.prepare('SELECT * FROM competitions ORDER BY id').all();
    const beforeAssessment=competitionState();
    await fresh.goto(qa.origin+'/');
    await fresh.locator('.home-role-nav a[href="/assessment/?workspace=judge"]').click();
    const chooser=fresh.locator('#pAdmin.active #admin-workspace-competition button');
    await chooser.first().waitFor();
    assert.deepEqual((await chooser.evaluateAll(items=>items.map(item=>item.dataset.kclCode))).sort(),['KBC','KCAC','KCR','KTCC','MOB','MOC']);
    assert.equal(await fresh.locator('#pSelect').isVisible(),false);
    await fresh.goto(qa.origin+'/assessment/?competition=KTCC&workspace=judge');
    await fresh.locator('#pAdmin.active [data-kcl-code=KTCC][aria-pressed=true]').waitFor();
    await fresh.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    await fresh.locator('#admin-tab-run').click();
    const closed=fresh.locator('#admin-comp-list [data-workspace-competition=KTCC]:visible');
    assert.match(await fresh.locator('.ops-current').innerText(),/팀 커핑 챔피언십[\s\S]*대회 닫힘/);
    await closed.getByRole('button',{name:'평가 내역 관리',exact:true}).click();
    await fresh.locator('#pReview.active').waitFor();
    assert.equal(await fresh.evaluate(()=>_reviewState.code),'KTCC');
    // The operations-center administrator may not match the site-owner binding.
    // The two login pages must still authorize the same competition workspace.
    const ownerName=api.env.KCL_ADMIN_NAME;
    api.env.KCL_ADMIN_NAME='별도 시스템 담당자';
    const direct=await qa.page(390,844);
    await direct.goto(qa.origin+'/assessment/?workspace=judge');
    await login(direct,adminEmail,password);
    const choices=direct.locator('#pAdmin.active #admin-workspace-competition button');
    await choices.first().waitFor();
    assert.equal(await choices.count(),6,'direct login shows all listed events without a judge assignment');
    await direct.reload();
    await choices.first().waitFor();
    await direct.goto(qa.origin+'/admin/');
    await direct.locator('#adminMain').waitFor();
    const teamAdmin=await qa.page(390,844);
    await teamAdmin.goto(qa.origin+'/assessment/?competition=KCR&workspace=team');
    await login(teamAdmin,adminEmail,password);
    await teamAdmin.locator('#pTeam.active [data-team-competition=KCR]').first().waitFor({state:'attached'});
    api.env.KCL_ADMIN_NAME=ownerName;
    assert.deepEqual(competitionState(),beforeAssessment,'the admin workspace does not change event publication');
    for(const page of [judge,admin,team,fresh,direct,teamAdmin]){
      assert.deepEqual(page.qaErrors,[]);
      assert.deepEqual(page.qaMissing,[]);
      await page.close();
    }
    assert.equal(scoreSnapshot(),before);
  }finally{globalThis.fetch=originalFetch;await qa.close();api.close();}
});
