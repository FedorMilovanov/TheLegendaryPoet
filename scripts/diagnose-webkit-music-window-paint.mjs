// Separate native-window evidence from Playwright's snapshotRect path.
// Run on the existing Linux hosted runner, under a private Xvfb display.
// No product CSS, screenshot masks, or release-gate overrides.
import { webkit, devices } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const output = path.resolve('qa-artifacts');
fs.mkdirSync(output, { recursive: true });
const variant = process.env.TLP_WEBKIT_NATIVE_VARIANT || 'default';
const variantSettings = { default: null, texturemapper: '0', skia: '1' };
if (!Object.hasOwn(variantSettings, variant)) throw new Error('Unknown native diagnostic variant');
const compositionSetting = variantSettings[variant];
const file = name => path.join(output, 'webkit-music-window-' + (variant === 'default' ? '' : variant + '-') + name);
const screenWidth = 1600;
const screenHeight = 2200;
if (!process.env.DISPLAY) throw new Error('Independent X11 display required');
const grab = name => {
  const dest = file(name + '.png');
  execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-y','-f','x11grab',
    '-draw_mouse','0','-video_size',screenWidth+'x'+screenHeight,'-i',process.env.DISPLAY,
    '-frames:v','1','-threads','1',dest], { timeout: 15000 });
  return fs.readFileSync(dest);
};
const asData = buffer => 'data:image/png;base64,' + buffer.toString('base64');
const frame = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
// Compare the two runtime compositor selections only in isolated diagnostics.
const browserEnv = { ...process.env };
if (compositionSetting !== null) browserEnv.WEBKIT_USE_SKIA_FOR_COMPOSITION = compositionSetting;
const browser = await webkit.launch({ headless: false, env: browserEnv });
try {
  const context = await browser.newContext({
    ...devices['iPhone 15 Pro'], locale:'ru-RU', timezoneId:'Europe/Paris', colorScheme:'dark',
  });
  const page = await context.newPage();
  const response = await page.goto((process.env.QA_BASE_URL || 'http://127.0.0.1:4173') + '/music', {
    waitUntil:'domcontentloaded', timeout:30000,
  });
  if (!response?.ok()) throw new Error('Music document unavailable');
  await page.locator('.hero-cover').waitFor({state:'visible', timeout:20000});
  await page.locator('.hero-cover').evaluate(image => image.decode());
  await page.locator('.page-wipe').waitFor({state:'hidden',timeout:20000});
  await page.getByRole('status',{name:'Загрузка страницы'}).waitFor({state:'hidden',timeout:20000});
  await page.evaluate(() => document.fonts.ready);
  await page.bringToFront();
  await frame(page);
  const readWitness = () => page.evaluate(() => {
    const label = [...document.querySelectorAll('.section-label')]
      .find(node => node.textContent.trim() === 'Музыкальные публикации');
    if (!label || label.firstChild?.nodeType !== Node.TEXT_NODE) throw Error('Missing music label');
    const rect = (start,end) => {
      const range = document.createRange();
      range.setStart(label.firstChild,start); range.setEnd(label.firstChild,end);
      const r=range.getBoundingClientRect();
      return {x:r.x,y:r.y,w:r.width,h:r.height};
    };
    const c=document.createElement('canvas');c.width=c.height=1;
    const g=c.getContext('2d');g.fillStyle=getComputedStyle(label).color;g.fillRect(0,0,1,1);
    const vv=window.visualViewport;
    return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollY,scrollX,
      visualViewport:vv?{width:vv.width,height:vv.height,offsetLeft:vv.offsetLeft,offsetTop:vv.offsetTop,scale:vv.scale,pageTop:vv.pageTop,pageLeft:vv.pageLeft}:null,
      prefix:rect(0,3),suffix:rect(label.firstChild.length-3,label.firstChild.length),
      ink:[...g.getImageData(0,0,1,1).data].slice(0,3)};
  });
  const witness = await readWitness();
  if (witness.scrollY !== 0 || witness.prefix.x + witness.prefix.w > 180 || witness.suffix.x < 180)
    throw Error('Exact top-viewport witness not comparable');
  // Capture the real displayed frame BEFORE invoking snapshotRect, not a
  // screenshot of a modified or repainted diagnostic page.
  const realBefore = grab('native-before-snapshot');
  const snapshot = await page.screenshot({path:file('playwright.png'),scale:'css'});
  const realAfter = grab('native-after-snapshot');
  // A separate uninterrupted native-only sequence. No snapshotRect or DOM
  // calibration mutation between these three actual displayed frames.
  const temporalWitnesses={};
  const temporalImages={};
  for (const [phase,top] of [['realTemporalTop',0],['realTemporalScrolled',180],['realTemporalReturned',0]]) {
    if (phase !== 'realTemporalTop') await page.evaluate(top=>window.scrollTo({top,behavior:'instant'}),top);
    await frame(page);
    temporalWitnesses[phase]=await readWitness();
    temporalImages[phase]=asData(grab(phase));
  }
  // Calibrate window location/scale only AFTER the unmodified evidence.
  const markers = [
    {x:witness.width-34,y:20,size:20,color:[253,17,173]},
    {x:20,y:witness.height-34,size:20,color:[13,251,73]},
    {x:Math.round(witness.width/2)-10,y:Math.round(witness.height/2)-10,size:20,color:[17,97,253]},
  ];
  await page.evaluate(markers => {
    for(const {x,y,size,color} of markers) {
      const node=document.createElement('div');
      node.dataset.qaWindowCalibration='true';
      node.style.cssText='all:initial!important;position:fixed!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;left:'+x+'px!important;top:'+y+'px!important;width:'+size+'px!important;height:'+size+'px!important;background:rgb('+color.join(',')+')!important';
      document.documentElement.append(node);
    }
  },markers);
  await frame(page);
  const calibration=grab('native-calibration');
  await page.evaluate(()=>document.querySelectorAll('[data-qa-window-calibration]').forEach(node=>node.remove()));
  await frame(page);
  const snapshotRestored = await page.screenshot({path:file('playwright-restored.png'),scale:'css'});
  const realRestored=grab('native-restored');
  const result = await page.evaluate(async ({images,markers,witness,temporalWitnesses})=>{
    async function pixels(src) {
      const image=new Image();image.src=src;await image.decode();
      const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;
      const g=c.getContext('2d');g.drawImage(image,0,0);
      return {width:c.width,height:c.height,rgba:g.getImageData(0,0,c.width,c.height).data};
    }
    const calibrated=await pixels(images.calibration);
    function locate(color) {
      let x0=calibrated.width,y0=calibrated.height,x1=-1,y1=-1,count=0;
      for(let y=0;y<calibrated.height;y++)for(let x=0;x<calibrated.width;x++){
        const i=(y*calibrated.width+x)*4;
        if(color.some((c,j)=>Math.abs(calibrated.rgba[i+j]-c)>1))continue;
        x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);count++;
      }
      const w=x1-x0+1,h=y1-y0+1;
      if(w<8||h<8||count<.85*w*h)throw Error('Native screen calibration is not a solid marker');
      return {x:x0,y:y0,w,h,count};
    }
    function calibrateMarkerGeometry(markers, boxes, witness, screen) {
      // A solid-color detector finds the marker's painted core, not necessarily
      // its entire CSS box. Use its center (pixel-center coordinates), and
      // independently verify shape and a third marker, rather than its left edge.
      const center = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
      const a = center(boxes[0]), b = center(boxes[1]);
      const sx = (a.x - b.x) / (markers[0].x - markers[1].x);
      const sy = (a.y - b.y) / (markers[0].y - markers[1].y);
      const ox = a.x - (markers[0].x + markers[0].size / 2) * sx;
      const oy = a.y - (markers[0].y + markers[0].size / 2) * sy;
      if (![sx,sy,ox,oy].every(Number.isFinite) || sx < .8 || sy < .8 || sx > 4 || sy > 4 ||
          Math.abs(sx-sy) > .05 || ox < -1.5 || oy < -1.5 ||
          ox + witness.width*sx > screen.width+1.5 || oy + witness.height*sy > screen.height+1.5)
        throw Error('Native screen mapping invalid: '+JSON.stringify({boxes,sx,sy,ox,oy}));
      for (let i=0;i<markers.length;i++) {
        const marker=markers[i], box=boxes[i], c=center(box);
        const expectedW=marker.size*sx, expectedH=marker.size*sy;
        if (box.w < .70*expectedW || box.h < .70*expectedH ||
            box.w > expectedW+2 || box.h > expectedH+2 ||
            box.count < .85*box.w*box.h ||
            Math.abs(c.x-(ox+(marker.x+marker.size/2)*sx)) > 2 ||
            Math.abs(c.y-(oy+(marker.y+marker.size/2)*sy)) > 2)
          throw Error('Native screen marker geometry invalid: '+JSON.stringify({index:i,box,sx,sy,ox,oy}));
      }
      return {sx,sy,ox,oy,boxes};
    }
    
    const boxes=markers.map(marker=>locate(marker.color));
    const {sx,sy,ox,oy}=calibrateMarkerGeometry(markers,boxes,witness,calibrated);
    function inkCount(img,r,transform,ink=witness.ink) {
      const {sx,sy,ox,oy}=transform;
      const left=Math.max(0,Math.floor(ox+r.x*sx)),top=Math.max(0,Math.floor(oy+r.y*sy));
      const right=Math.min(img.width,Math.ceil(ox+(r.x+r.w)*sx)),bottom=Math.min(img.height,Math.ceil(oy+(r.y+r.h)*sy));
      let matching=0;
      for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
        const i=(y*img.width+x)*4;
        if(img.rgba[i+3]===255&&ink.every((c,j)=>Math.abs(img.rgba[i+j]-c)<=24))matching++;
      }
      return matching;
    }
    // Native X11 alpha is normally opaque even when the browser tile is blank.
    // Quantify the same viewport rectangle in RGB; do not equate native alpha
    // with screenshot alpha. Label counts are null if the glyph is offscreen.
    function tileStats(img,r,transform) {
      const {sx,sy,ox,oy}=transform;
      const left=Math.max(0,Math.floor(ox+r.x*sx)),top=Math.max(0,Math.floor(oy+r.y*sy));
      const right=Math.min(img.width,Math.ceil(ox+(r.x+r.w)*sx)),bottom=Math.min(img.height,Math.ceil(oy+(r.y+r.h)*sy));
      let n=0,sum=0,squares=0,nonopaque=0;
      for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
        const i=(y*img.width+x)*4;
        const gray=(img.rgba[i]+img.rgba[i+1]+img.rgba[i+2])/3;
        n++;sum+=gray;squares+=gray*gray;if(img.rgba[i+3]!==255)nonopaque++;
      }
      return n?{n,mean:sum/n,grayStd:Math.sqrt(Math.max(0,squares/n-(sum/n)**2)),nonopaque}:null;
    }
    function visibleInk(img,r,transform,w) {
      if(r.x<0||r.y<0||r.x+r.w>w.width||r.y+r.h>w.height||r.w<=0||r.h<=0)return null;
      return inkCount(img,r,transform,w.ink);
    }
    const reports={};
    const temporalReports={};
    for(const [name,src] of Object.entries(images)){
      if(name==='calibration')continue;
      const img=await pixels(src),native=name.startsWith('real');
      const transform=native?{sx,sy,ox,oy}:{sx:img.width/witness.width,sy:img.height/witness.height,ox:0,oy:0};
      if(Object.hasOwn(temporalWitnesses,name)){
        const w=temporalWitnesses[name];
        const comparableViewport=w.width===witness.width&&w.height===witness.height&&w.dpr===witness.dpr;
        temporalReports[name]={...w,comparableViewport,prefixRect:w.prefix,suffixRect:w.suffix,
          prefix:comparableViewport?visibleInk(img,w.prefix,transform,w):null,
          suffix:comparableViewport?visibleInk(img,w.suffix,transform,w):null,
          tile:comparableViewport?tileStats(img,{x:0,y:81,w:180,h:99},transform):null};
        continue;
      }
      let nonopaque=0;for(let i=3;i<img.rgba.length;i+=4)if(img.rgba[i]!==255)nonopaque++;
      reports[name]={width:img.width,height:img.height,nonopaque,
        prefix:inkCount(img,witness.prefix,transform),suffix:inkCount(img,witness.suffix,transform)};
    }
    const p=reports.snapshot,r=reports.snapshotRestored;
    const native=[reports.realBefore,reports.realAfter,reports.realRestored];
    const controls=native.every(v=>v.suffix>0)&&p.suffix>0&&r.suffix>0;
    const snapshotMissing=p.nonopaque>0&&p.prefix===0&&r.nonopaque>0&&r.prefix===0;
    const disposition=!controls?'INCONCLUSIVE_CONTROL':
      !snapshotMissing?'INCONCLUSIVE_HEADED_SNAPSHOT_DID_NOT_REPRODUCE':
      native.every(v=>v.prefix>0)?'SNAPSHOT_PATH_ONLY_ON_HEADED_LINUX':
      native.every(v=>v.prefix===0)?'NATIVE_WINDOW_ALSO_MISSING_PREFIX':'INCONCLUSIVE_NATIVE_INSTABILITY';
    const temporalScrollValid=Object.entries({realTemporalTop:0,realTemporalScrolled:180,realTemporalReturned:0})
      .every(([name,top])=>temporalReports[name]?.comparableViewport&&Math.abs(temporalReports[name].scrollY-top)<1&&temporalReports[name].scrollX===0);
    return {calibration:{sx,sy,ox,oy,boxes},reports,disposition,temporalScrollValid,temporalReports};
  }, {witness,markers,temporalWitnesses,images:{...temporalImages,realBefore:asData(realBefore),snapshot:asData(snapshot),realAfter:asData(realAfter),
    calibration:asData(calibration),snapshotRestored:asData(snapshotRestored),realRestored:asData(realRestored)}});
  fs.writeFileSync(file('result.json'),JSON.stringify({diagnosticOnly:true,testedSha:process.env.TESTED_SHA,
    browserVersion:browser.version(), variant, requestedCompositionSetting:compositionSetting,
    inheritedCompositionSetting:process.env.WEBKIT_USE_SKIA_FOR_COMPOSITION ?? null, witness,...result},null,2)+'\n');
  console.log('WEBKIT_NATIVE_WINDOW_DIAGNOSIS',JSON.stringify({variant,requestedCompositionSetting:compositionSetting,...result}));

  // Orthogonal geometry experiment: CSS-scale screenshot is NOT a different
  // device DPR. Compare real context DPR and viewport width, independently,
  // with an unchanged default context as a positive reproduction control.
  // Never run these extra cases for the two requested compositor variants.
  // The primary native evidence above is complete before this experiment.
  if (variant === 'default') {
    await context.close();
    const profile = devices['iPhone 15 Pro'];
    const cases = [
      {id:'control-dpr3', dpr:profile.deviceScaleFactor, widthDelta:0},
      {id:'same-viewport-dpr1', dpr:1, widthDelta:0},
      {id:'wider-viewport-dpr3', dpr:profile.deviceScaleFactor, widthDelta:32},
    ];
    const geometryReports = [];
    for (const spec of cases) {
      let probeContext;
      try {
        const requestedViewport = {...profile.viewport, width:profile.viewport.width+spec.widthDelta};
        const requestedScreen = {...profile.screen, width:(profile.screen?.width??profile.viewport.width)+spec.widthDelta,
          height:profile.screen?.height??profile.viewport.height};
        probeContext = await browser.newContext({...profile, viewport:requestedViewport,
          screen:requestedScreen, deviceScaleFactor:spec.dpr, locale:'ru-RU',
          timezoneId:'Europe/Paris', colorScheme:'dark'});
        const probe = await probeContext.newPage();
        const response = await probe.goto((process.env.QA_BASE_URL || 'http://127.0.0.1:4173') + '/music',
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
        geometryReports.push({id:spec.id,requestedViewport,requestedDpr:spec.dpr,geometry,paint,comparable});
      } catch(error) {
        geometryReports.push({id:spec.id,comparable:false,error:String(error)});
      } finally {
        await probeContext?.close();
      }
    }
    const report={diagnosticOnly:true,testedSha:process.env.TESTED_SHA,browserVersion:browser.version(),
      isolation:'fresh contexts, same headed browser; not independent native-window variants',
      geometryReports};
    fs.writeFileSync(file('geometry-result.json'),JSON.stringify(report,null,2)+'\n');
    console.log('WEBKIT_GEOMETRY_DIAGNOSIS',JSON.stringify(report));
    if(geometryReports.some(r=>r.error))throw Error('One or more geometry probes could not execute; inspect geometry-result.json');
  }

  // A diagnostic classification never satisfies the independent cold paint gate.
} finally {
  await browser.close();
}
