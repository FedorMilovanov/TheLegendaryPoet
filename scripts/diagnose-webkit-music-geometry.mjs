// Bounded standalone experiment; the strict paint gate and original native
// window process retain their original deadlines and semantics.
import { webkit, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const corePackage=require.resolve('playwright-core/package.json');
const coreDir=path.dirname(corePackage);
const registry=JSON.parse(fs.readFileSync(path.join(coreDir,'browsers.json'),'utf8'));
const runtimeIdentity={playwrightCore:JSON.parse(fs.readFileSync(corePackage,'utf8')).version,
  webkitRegistry:registry.browsers.filter(b=>b.name==='webkit'),executable:webkit.executablePath(),
  platform:process.platform,arch:process.arch};
const output=path.resolve('qa-artifacts');
fs.mkdirSync(output,{recursive:true});
const file=name=>path.join(output,'webkit-music-geometry-'+name);
const asData=buffer=>'data:image/png;base64,'+buffer.toString('base64');
const frame=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const browser=await webkit.launch({headless:false});
try {
    const profile = devices['iPhone 15 Pro'];
    const cases = [
      {id:'control-dpr3', dpr:profile.deviceScaleFactor, widthDelta:0},
      {id:'same-viewport-dpr1', dpr:1, widthDelta:0},
      {id:'wider-viewport-dpr3', dpr:profile.deviceScaleFactor, widthDelta:32},
    ];
    cases.push({id:'frozen-dom-dpr3',dpr:profile.deviceScaleFactor,widthDelta:0,frozen:true});
    const geometryReports = [];
    let frozenHTML = null;
    for (const spec of cases) {
      if (spec.frozen && !frozenHTML) {
        geometryReports.push({id:spec.id,comparable:false,reason:'live control did not provide a comparable snapshot'});
        continue;
      }
      let probeContext;
      try {
        const requestedViewport = {...profile.viewport, width:profile.viewport.width+spec.widthDelta};
        const requestedScreen = {...profile.screen, width:(profile.screen?.width??profile.viewport.width)+spec.widthDelta,
          height:profile.screen?.height??profile.viewport.height};
        probeContext = await browser.newContext({...profile, viewport:requestedViewport,
          screen:requestedScreen, deviceScaleFactor:spec.dpr, locale:'ru-RU',
          timezoneId:'Europe/Paris', colorScheme:'dark'});
        const url=(process.env.QA_BASE_URL || 'http://127.0.0.1:4173') + '/music';
        if (spec.frozen) {
          await probeContext.route(url, route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',
            headers:{'content-security-policy':"script-src 'none'"},body:frozenHTML}));
        }
        const probe = await probeContext.newPage();
        const response = await probe.goto(url,
          {waitUntil:'domcontentloaded',timeout:30000});
        if (!response?.ok()) throw Error('Geometry probe route unavailable');
        await probe.locator('.hero-cover').waitFor({state:'visible',timeout:20000});
        await probe.locator('.hero-cover').evaluate(image=>image.decode());
        await probe.locator('.page-wipe').waitFor({state:'hidden',timeout:20000});
        await probe.getByRole('status',{name:'Загрузка страницы'}).waitFor({state:'hidden',timeout:20000});
        await probe.evaluate(()=>document.fonts.ready);
        await probe.bringToFront();
        await frame(probe);
        const geometry = await probe.evaluate(()=>{
          const label=[...document.querySelectorAll('.section-label')]
            .find(node=>node.textContent.trim()==='Музыкальные публикации');
          if (!label || label.firstChild?.nodeType!==Node.TEXT_NODE) throw Error('Missing probe label');
          const rect=(start,end)=>{
            const r=document.createRange(); r.setStart(label.firstChild,start); r.setEnd(label.firstChild,end);
            const b=r.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height};
          };
          const c=document.createElement('canvas');c.width=c.height=1;
          const g=c.getContext('2d');g.fillStyle=getComputedStyle(label).color;g.fillRect(0,0,1,1);
          const vv=visualViewport;
          return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollX,scrollY,
            documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,
            visualViewport:vv?{width:vv.width,height:vv.height,scale:vv.scale,offsetLeft:vv.offsetLeft,offsetTop:vv.offsetTop}:null,
            prefix:rect(0,3),suffix:rect(label.firstChild.length-3,label.firstChild.length),
            ink:[...g.getImageData(0,0,1,1).data].slice(0,3)};
        });
        const png=await probe.screenshot({path:file('geometry-'+spec.id+'.png'),scale:'device',fullPage:false});
        const paint=await probe.evaluate(async ({src,g})=>{
          const im=new Image();im.src=src;await im.decode();
          const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;
          const ctx=c.getContext('2d');ctx.drawImage(im,0,0);
          const {width:w,height:h}=c,data=ctx.getImageData(0,0,w,h).data;
          let nonopaque=0,zero=0,x0=w,y0=h,x1=-1,y1=-1;
          for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            const a=data[(y*w+x)*4+3];
            if(a===255)continue;
            nonopaque++;if(a===0)zero++;
            x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
          }
          const sx=w/g.width,sy=h/g.height;
          const bounds=nonopaque?{left:x0,top:y0,right:x1+1,bottom:y1+1}:null;
          const cssBounds=bounds?{left:x0/sx,top:y0/sy,right:(x1+1)/sx,bottom:(y1+1)/sy}:null;
          const inkCount=r=>{
            if(r.x<0||r.y<0||r.x+r.w>g.width||r.y+r.h>g.height||r.w<=0||r.h<=0)return null;
            let n=0;
            for(let y=Math.max(0,Math.floor(r.y*sy));y<Math.min(h,Math.ceil((r.y+r.h)*sy));y++)
              for(let x=Math.max(0,Math.floor(r.x*sx));x<Math.min(w,Math.ceil((r.x+r.w)*sx));x++){
                const i=(y*w+x)*4;
                if(data[i+3]===255&&g.ink.every((v,j)=>Math.abs(data[i+j]-v)<=24))n++;
              }
            return n;
          };
          return {width:w,height:h,sx,sy,nonopaque,zero,bounds,cssBounds,prefix:inkCount(g.prefix),suffix:inkCount(g.suffix)};
        },{src:asData(png),g:geometry});
        const comparable=geometry.width===requestedViewport.width&&geometry.height===requestedViewport.height&&
          geometry.dpr===spec.dpr&&geometry.scrollX===0&&geometry.scrollY===0&&
          Math.abs(paint.sx-spec.dpr)<0.02&&Math.abs(paint.sy-spec.dpr)<0.02&&
          geometry.visualViewport?.scale===1&&paint.suffix>0&&paint.prefix!==null;
        const control=geometryReports.find(r=>r.id==='control-dpr3');
        const rectDelta=(a,b)=>Math.max(...['x','y','w','h'].map(k=>Math.abs(a[k]-b[k])));
        const frozenComparable=spec.frozen ? !!control?.comparable &&
          rectDelta(control.geometry.prefix,geometry.prefix)<=1 &&
          rectDelta(control.geometry.suffix,geometry.suffix)<=1 &&
          Math.abs(control.geometry.documentHeight-geometry.documentHeight)<=2 &&
          control.geometry.documentWidth===geometry.documentWidth : null;
        geometryReports.push({id:spec.id,requestedViewport,requestedDpr:spec.dpr,geometry,paint,
          comparable:comparable&&(!spec.frozen||frozenComparable),frozenComparable});
        if(spec.id==='control-dpr3'&&comparable&&paint.nonopaque>0&&paint.prefix===0) {
          frozenHTML=await probe.evaluate(()=>{
            const clone=document.documentElement.cloneNode(true);
            clone.querySelectorAll('script').forEach(node=>node.remove());
            return '<!doctype html>\n'+clone.outerHTML;
          });
          fs.writeFileSync(file('frozen-document.html'),frozenHTML);
        }
      } catch(error) {
        geometryReports.push({id:spec.id,comparable:false,error:String(error)});
      } finally {
        await probeContext?.close();
      }
    }
    const report={diagnosticOnly:true,testedSha:process.env.TESTED_SHA,browserVersion:browser.version(),runtimeIdentity,
      isolation:'fresh contexts, same headed browser; not independent native-window variants',
      geometryReports};
    fs.writeFileSync(file('geometry-result.json'),JSON.stringify(report,null,2)+'\n');
    console.log('WEBKIT_GEOMETRY_DIAGNOSIS',JSON.stringify(report));
    if(geometryReports.some(r=>r.error))throw Error('One or more geometry probes could not execute; inspect geometry-result.json');

} finally {
  await browser.close();
}
