import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

// Fresh browser and local-only transport: QA must never submit real competition data.
export async function createBrowserFixture(options = {}) {
  const modulePath = process.env.KCL_PLAYWRIGHT_MODULE;
  const {chromium} = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
  const root = path.resolve(fileURLToPath(new URL('../../public/', import.meta.url)));
  // Optional production static headers, including Cloudflare's ordered detach
  // semantics. Use this for features involving frames, CSP or cache boundaries.
  const rules=[];
  if(options.pagesHeaders){
    let rule;
    for(const line of fs.readFileSync(path.join(root,'_headers'),'utf8').split(/\r?\n/)){
      if(!line.trim()||line.trimStart().startsWith('#'))continue;
      if(!/^\s/.test(line)){rule={pattern:line.trim(),headers:[]};rules.push(rule);}
      else if(rule)rule.headers.push(line.trim());
    }
  }
  function staticHeaders(pathname){
    const headers={};
    for(const rule of rules){
      const pattern=rule.pattern.split('*').map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*');
      if(!new RegExp('^'+pattern+'$').test(pathname))continue;
      for(const entry of rule.headers){
        if(entry.startsWith('! ')){delete headers[entry.slice(2).toLowerCase()];continue;}
        const colon=entry.indexOf(':'),name=entry.slice(0,colon).toLowerCase(),value=entry.slice(colon+1).trim();
        if(colon>0)headers[name]=headers[name]?headers[name]+', '+value:value;
      }
    }
    return headers;
  }
  const server = http.createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local.test').pathname);
    if(req.method==='GET'&&pathname==='/api/registration'){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({serverNow:Date.now(),nextChange:null,events:options.registrationEvents||[]}));
      return;
    }
    if(req.method==='GET'&&(pathname==='/api/site-copy'||pathname==='/api/site-icon')){
      const defaults=()=>pathname==='/api/site-icon'?new Response(null,{status:302,headers:{Location:'/assets/kcl-tab-icon.svg'}})
        :new Response('{}',{headers:{'Content-Type':'application/json'}});
      const response=options.siteAppearance?await options.siteAppearance(new Request('http://'+req.headers.host+req.url,{headers:req.headers})):defaults();
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (options.apiHandler) {
        try {
          let body=''; for await (const chunk of req) body+=chunk;
          const response=await options.apiHandler(JSON.parse(body || '{}'),{headers:req.headers,url:new URL(req.url,'http://'+req.headers.host).href});
          res.writeHead(response.status,{'Content-Type':'application/json',...(response.headers.get('Set-Cookie')?{'Set-Cookie':response.headers.get('Set-Cookie')}:{})});
          // Only archived 2026 form tests use a pre-2027 config response.
          if(options.archivedKcac){
            const data=await response.json();
            res.end(JSON.stringify(data,(k,v)=>k==='kcacYear'?undefined:v));
          }else res.end(await response.text());
        } catch (err) { res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({success:false,message:String(err)})); }
        return;
      }
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({success:true, competitions:[], configs:[], assignments:[], list:[]}));
      return;
    }
    const file = path.resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const mime = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
    res.writeHead(200, {'content-type':mime[path.extname(file)] || 'application/octet-stream',...staticHeaders(pathname)});
    // Exercise the archived competition's real forms in all-event regression suites.
    // Normal fixtures, including the live menu checks, use the unmodified catalog.
    if(options.includePaused && pathname==='/assets/competition-catalog.js'){
      res.end(fs.readFileSync(file,'utf8').replaceAll('paused:true','paused:false').replaceAll('preparing:true','preparing:false'));return;
    }
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const launchOptions = {headless:true};
  if(process.env.KCL_BROWSER_CHANNEL !== 'bundled')launchOptions.channel=process.env.KCL_BROWSER_CHANNEL || 'chrome';
  const browser = await chromium.launch(launchOptions);
  return {
    origin, browser,
    async page(width = 390, height = 900, contextOptions = {}) {
      const page = await browser.newPage({...contextOptions,viewport:{width,height}});
      page.setDefaultTimeout(15000);
      page.qaErrors = [];
      page.qaMissing = [];
      page.on('pageerror', e => page.qaErrors.push(e.message));
      page.on('response', r => { if(r.status() >= 400 && r.url().startsWith(origin))page.qaMissing.push(r.url().replace(origin,'')); });
      page.on('dialog', d => d.accept().catch(() => {}));
      await page.route('**/*', r => r.request().url().startsWith(origin) || r.request().url().startsWith('data:') ? r.continue() : r.abort());
      return page;
    },
    async close() { await browser.close(); await new Promise(resolve => server.close(resolve)); }
  };
}

// Real transitional logins are collapsed after the email form is available.
export async function openLegacyLogin(page) {
  const disclosure=page.locator('.kcl-legacy-login');
  await disclosure.waitFor();
  if(!await disclosure.evaluate(el=>el.open))await disclosure.locator(':scope > summary').click();
}

// Follow the same competition selector and tabs as the production operations console.
export async function selectOperationsCompetition(page,code,section='run') {
  await page.locator('#admin-workspace-competition button[data-kcl-code="'+code+'"]').click();
  await page.locator('#admin-tab-'+(section==='stations'?'run':section)).click();
  if(section==='stations'){
    await page.locator('#admin-comp-list [data-kcl-code="'+code+'"] [data-act=station-settings]').click();
    const panel=page.locator('#admin-station-editor-'+code);
    await panel.waitFor({state:'visible'});
  }
}

export async function inspectPage(page) {
  return page.evaluate(() => {
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
      (!el.checkVisibility || el.checkVisibility({visibilityProperty:true})) &&
      ![...el.ownerDocument.querySelectorAll('details:not([open])')].some(d=>d.contains(el) && !d.querySelector('summary')?.contains(el));
    const describe = el => el.id || el.tagName + '.' + String(el.className).split(' ')[0];
    const ids = [...document.querySelectorAll('[id]')].map(e => e.id);
    const controls = [...document.querySelectorAll('input:not([type=hidden]),select,textarea,button,a[href],[onclick]')].filter(visible);
    return {
      title:document.title,
      description:document.querySelector('meta[name=description]')?.content || '',
      viewport:document.querySelector('meta[name=viewport]')?.content || '',
      duplicateIds:[...new Set(ids.filter((id,i) => ids.indexOf(id)!==i))],
      brokenImages:[...document.images].filter(e=>visible(e)&&e.getAttribute('src')&&e.complete&&!e.naturalWidth).map(describe),
      unnamed:controls.filter(e => !e.getAttribute('aria-label')&&!e.getAttribute('aria-labelledby')&&!e.labels?.length&&!(e.innerText||'').trim()&&!e.title).map(e=>({id:describe(e),placeholder:e.getAttribute('placeholder')})),
      mouseOnly:controls.filter(e => !['INPUT','SELECT','TEXTAREA','BUTTON','A','SUMMARY'].includes(e.tagName)&&e.tabIndex<0).map(describe),
      overflow:controls.filter(e => {const r=e.getBoundingClientRect();return r.left < -2 || r.right > innerWidth + 2;}).map(describe),
      pageOverflow:document.documentElement.scrollWidth>innerWidth+1
    };
  });
}
// For scenarios that edit multiple sections side by side, use the same
// explicit full-sheet control available to an operator.
export async function openFullSheet(page){
  const active=page.locator('.eval-wrap.active');
  await active.locator('.evaluation-flow-toggle').click();
  await active.getByRole('button',{name:'전체 평가표 보기',exact:true}).click();
  await active.locator('.evaluation-flow-to-steps').waitFor();
}
