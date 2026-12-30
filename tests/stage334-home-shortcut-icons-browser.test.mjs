import assert from 'node:assert/strict';
import test from 'node:test';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

test('home-screen shortcuts have real PNG icons without replacing the admin-managed tab icon',async()=>{
  const qa=await createBrowserFixture({pagesHeaders:true});
  const routes=['/','/competition/?comp=KCR','/assessment/','/debriefing/','/admin/','/account/','/registry/','/kcr-class/','/security/','/camera/'];
  try{
    for(const route of routes){
      const response=await fetch(qa.origin+route);
      assert.equal(response.status,200,route);
      const head=(await response.text()).split('</head>')[0];
      assert.match(head,/<link rel="icon" href="\/api\/site-icon"/,route);
      assert.match(head,/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png" sizes="180x180">/,route);
      assert.match(head,/<link rel="manifest" href="\/kcl\.webmanifest">/,route);
    }
    const phone=await qa.page(390,844,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    await phone.goto(qa.origin+'/');
    const manifestUrl=await phone.locator('head link[rel=manifest]').getAttribute('href');
    const manifest=await phone.request.get(qa.origin+manifestUrl);
    assert.match(manifest.headers()['content-type'],/^application\/manifest\+json/);
    const config=await manifest.json();
    assert.equal(config.short_name,'KCL 심사');
    assert.equal(config.id,'/');
    assert.equal(config.scope,'/');
    assert.equal(config.start_url,'/');
    assert.equal(config.display,'standalone');
    assert.deepEqual(config.icons.map(entry=>entry.sizes),['192x192','512x512']);
    assert.ok(config.icons.some(entry=>entry.purpose.split(' ').includes('maskable')));
    const touch=await phone.locator('head link[rel=apple-touch-icon]').getAttribute('href');
    const images=[{src:touch,sizes:'180x180',type:'image/png'},...config.icons];
    const rendered=await phone.evaluate(async icons=>Promise.all(icons.map(async icon=>{
      const response=await fetch(icon.src);
      const bitmap=await createImageBitmap(await response.blob());
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      const context=canvas.getContext('2d');context.drawImage(bitmap,0,0);
      const pixels=context.getImageData(0,0,bitmap.width,bitmap.height).data;
      let opaque=true,hasLogo=false,maskedSafe=true;
      for(let i=0;i<pixels.length;i+=4){
        if(pixels[i+3]!==255)opaque=false;
        if(pixels[i]>230&&pixels[i+1]>230&&pixels[i+2]>230){
          hasLogo=true;
          const x=(i/4)%bitmap.width,y=Math.floor(i/4/bitmap.width);
          if(Math.hypot(x-bitmap.width/2,y-bitmap.height/2)>.4*bitmap.width)maskedSafe=false;
        }
      }
      return {type:response.headers.get('content-type'),sizes:bitmap.width+'x'+bitmap.height,opaque,hasLogo,maskedSafe};
    })),images);
    assert.deepEqual(rendered,images.map(icon=>({type:icon.type,sizes:icon.sizes,opaque:true,hasLogo:true,maskedSafe:true})));
    assert.equal(await phone.locator('.home-role-nav a:visible').count(),4);
    assert.equal(await phone.locator('.home-competitions').count(),0);
    assert.deepEqual(phone.qaErrors,[]);assert.deepEqual(phone.qaMissing,[]);
  }finally{await qa.close();}
});

test('mobile installation opens a native prompt when available, otherwise shows device instructions',async()=>{
  const qa=await createBrowserFixture({pagesHeaders:true});
  try{
    const ios=await qa.page(320,720,{isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1'});
    await ios.goto(qa.origin+'/');
    const open=ios.getByRole('button',{name:'홈 화면에 추가'});
    await open.click();
    const dialog=ios.getByRole('dialog',{name:'홈 화면에 추가'});
    assert.match(await dialog.innerText(),/Safari의 공유 버튼[\s\S]*웹 앱으로 열기/);
    assert.equal((await inspectPage(ios)).pageOverflow,false);
    await dialog.getByRole('button',{name:'확인'}).click();
    assert.equal(await dialog.isVisible(),false);
    assert.equal(await open.evaluate(el=>document.activeElement===el),true);
    const android=await qa.page(390,800,{isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 15; SM-S931N) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36'});
    await android.goto(qa.origin+'/');
    await android.getByRole('button',{name:'홈 화면에 추가'}).click();
    await android.getByText(/Chrome 또는 삼성 인터넷/).waitFor();
    await android.keyboard.press('Escape');
    const sendPrompt=outcome=>android.evaluate(outcome=>{
      const event=new Event('beforeinstallprompt',{cancelable:true});
      event.prompt=async()=>{window.qaPrompts=(window.qaPrompts||0)+1;return {outcome};};
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },outcome);
    assert.equal(await sendPrompt('dismissed'),true);
    await android.getByRole('button',{name:'홈 화면에 추가'}).click();
    assert.equal(await android.evaluate(()=>window.qaPrompts),1);
    assert.equal(await android.getByRole('dialog').isVisible(),false);
    assert.equal(await sendPrompt('accepted'),true);
    await android.getByRole('button',{name:'홈 화면에 추가'}).click();
    await android.getByRole('status').getByText('홈 화면에서 KCL 심사를 열 수 있습니다.').waitFor();
    assert.equal(await android.getByRole('button',{name:'홈 화면에 추가'}).count(),0);
    await ios.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
    await ios.reload();
    assert.equal(await ios.getByRole('button',{name:'홈 화면에 추가'}).count(),0);
    const desktop=await qa.page(1440,900);
    await desktop.goto(qa.origin+'/');
    const install=desktop.getByRole('button',{name:'KCL 앱 설치'});
    await install.click();
    await desktop.getByRole('dialog',{name:'KCL 앱 설치'}).waitFor();
    await desktop.keyboard.press('Escape');
    await desktop.evaluate(()=>{
      const event=new Event('beforeinstallprompt',{cancelable:true});
      event.prompt=async()=>({outcome:'accepted'});
      window.dispatchEvent(event);
    });
    await install.click();
    await desktop.getByRole('status').getByText('설치한 KCL 앱을 열 수 있습니다.').waitFor();
    assert.equal(await install.count(),0);
    assert.deepEqual(ios.qaErrors,[]);assert.deepEqual(android.qaErrors,[]);
  }finally{await qa.close();}
});
