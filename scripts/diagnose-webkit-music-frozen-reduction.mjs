// Static-document delta reduction, diagnostic only. Never satisfies strict paint QA.
// The source document must be reproduced from the exact tested head, not an old artifact.
import { webkit, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const out=path.resolve('qa-artifacts');
const source=path.join(out,'webkit-music-geometry-frozen-document.html');
const phase=process.env.TLP_WEBKIT_GEOMETRY_PHASE||'geometry';
if(!['geometry','reduce','control'].includes(phase))throw Error('Unknown geometry source phase');
const previous=path.join(out,'webkit-music-geometry-'+(phase!=='geometry'?'reduction':'geometry')+'-result.json');
const tileSize=process.env.TLP_WEBKIT_REDUCTION_TILE_SIZE||null;
const interaction=process.env.TLP_WEBKIT_REDUCTION_PHASE==='interaction'&&!tileSize;
const filterElements=process.env.TLP_WEBKIT_REDUCTION_PHASE==='filter-elements'&&!tileSize;
const narrow=(process.env.TLP_WEBKIT_REDUCTION_PHASE==='narrow'||interaction||filterElements)&&!tileSize;
const blocks=['featured','collections','archive','note'];
const families={
  transform:'transform:none!important; translate:none!important; rotate:none!important; scale:none!important; perspective:none!important;',
  filter:'filter:none!important; -webkit-filter:none!important;',
  backdrop:'backdrop-filter:none!important; -webkit-backdrop-filter:none!important;',
  animation:'animation:none!important; transition:none!important;',
  promotion:'will-change:auto!important; mix-blend-mode:normal!important;',
};
const scoped=(keys,family='all')=>({scope:keys,family,id:'scope-'+keys.join('-')+'-'+family});
// Exact source-mapped active filters from W65. Match tokens, not generated CSS names.
const featuredFilters={
  artwork:'img[class~="blur-2xl"][class~="saturate-150"]',
  halo:'div[class~="blur-2xl"][class~="rounded-[2.3rem]"]',
  title:'h2[class*="drop-shadow-"]',
};
const targeted=element=>({...scoped(['archive','featured'],'filter'),id:'archive-filter-featured-'+element,element});
const findClean=(r)=>r?.comparable&&r.disposition==='CLEAN'&&r.overrideEffective===true;
if(tileSize&&!['256x256','320x192'].includes(tileSize))throw Error('Unsupported diagnostic tile size');
const file=name=>path.join(out,'webkit-music-frozen-reduction-'+(tileSize?'tile-'+tileSize+'-':filterElements?'filter-elements-':interaction?'interaction-':narrow?'narrow-':'')+name);
const asData=buffer=>'data:image/png;base64,'+buffer.toString('base64');
const report={diagnosticOnly:true,testedSha:process.env.TESTED_SHA,requestedTileSize:tileSize,phase:filterElements?'filter-elements':interaction?'interaction':narrow?'narrow':'broad',
  inheritedTileSize:process.env.WEBKIT_LAYERS_TILE_SIZE??null,cases:[]};
const save=()=>fs.writeFileSync(file('result.json'),JSON.stringify(report,null,2)+'\n');
const prior=JSON.parse(fs.readFileSync(previous,'utf8'));
if(!report.testedSha||prior.testedSha!==report.testedSha)throw Error('Frozen reference SHA mismatch');
const reference=prior.geometryReports.find(r=>r.id==='frozen-dom-dpr3');
const failing=r=>r?.comparable&&r.paint.nonopaque>0&&r.paint.prefix===0&&r.paint.suffix>0;
if(!failing(reference)){
  report.disposition='SKIP_NO_COMPARABLE_FROZEN_FAILURE';
  save();console.log('WEBKIT_FROZEN_REDUCTION',JSON.stringify(report));process.exit(0);
}
const frozenHTML=fs.readFileSync(source,'utf8');
const profile=devices['iPhone 15 Pro'];
const url=(process.env.QA_BASE_URL||'http://127.0.0.1:4173')+'/music';
const sameRect=(a,b)=>['x','y','w','h'].every(k=>Math.abs(a[k]-b[k])<=1);
const sameBounds=(a,b)=>a&&b&&['left','top','right','bottom'].every(k=>a[k]===b[k]);
const frame=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
// WEBKIT_LAYERS_TILE_SIZE is present in the pinned upstream revision
// d8fa5ad85d476be6d60c96ace769a2c9293bc2a8, CoordinatedBackingStoreProxy.cpp.
// This is an engine diagnostic, never a production environment requirement.
const browser=await webkit.launch({headless:false,...(tileSize?{env:{...process.env,WEBKIT_LAYERS_TILE_SIZE:tileSize}}:{})});
function tileInheritance(){
  // Record only the single diagnostic variable from descendants of this process.
  // Environment inheritance does not prove that the linked engine consumed it.
  if(!tileSize||process.platform!=='linux')return null;
  try {
    const processes=fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x)).flatMap(x=>{
      try{
        const s=fs.readFileSync('/proc/'+x+'/status','utf8');
        return [{pid:Number(x),ppid:Number(s.match(/^PPid:\s+(\d+)/m)?.[1]),name:s.match(/^Name:\s+(.+)$/m)?.[1]||''}];
      }catch{return [];}
    });
    const descendants=new Set([process.pid]);
    let changed=true;
    while(changed){
      changed=false;
      for(const p of processes)if(descendants.has(p.ppid)&&!descendants.has(p.pid)){descendants.add(p.pid);changed=true;}
    }
    const children=processes.filter(p=>p.pid!==process.pid&&descendants.has(p.pid)&&/webkit|wpe|browser|webprocess/i.test(p.name));
    return children.map(p=>{
      let inherited=null;
      try{inherited=fs.readFileSync('/proc/'+p.pid+'/environ').toString('utf8').split('\0').includes('WEBKIT_LAYERS_TILE_SIZE='+tileSize);}
      catch{}
      return {pid:p.pid,name:p.name,requestedValuePresent:inherited};
    });
  }catch{return [];}
}
report.browserVersion=browser.version();
let inventory;
try {
  // W77: archive-only changes the footprint but does not restore all paint.
  // Keep the all-properties archive case as a partial-effect control.
  // Factor its active property families independently; test cross-block
  // interactions rather than assuming an individually clean scope exists.
  // Bound the next causal step to seven fresh contexts. Do not repeat W65's
  // already-negative families or exceed its existing subprocess deadline.
  const cases=tileSize?[{id:'control'}]:filterElements?[
    {id:'control'},scoped(['archive','featured'],'filter'),
    scoped(['archive'],'filter'),scoped(['featured'],'filter'),
    ...Object.keys(featuredFilters).map(targeted),
  ]:interaction?[
    {id:'control'},scoped(['archive']),scoped(['archive'],'filter'),
    scoped(['archive'],'transform'),scoped(['archive'],'animation'),
    scoped(['archive','featured']),
    ...Object.keys(families).map(f=>scoped(['archive','featured'],f)),
    scoped(['archive','collections']),
    scoped(['archive','featured','collections']),
  ]:narrow?[{id:'control'},scoped(blocks)]:[
    {id:'control'},
    {id:'height-control',height:true},
    {id:'no-head-icons',height:true,icons:true},
    {id:'no-shell',height:true,shell:true},
    {id:'no-route-decor',height:true,decor:true},
    {id:'no-shell-route-decor',height:true,shell:true,decor:true},
    {id:'no-below-header',height:true,below:true},
    {id:'label-ancestor-chain',height:true,chain:true},
  ];
  const enqueue = (...specs) => {
    for (const spec of specs) if (!cases.some(existing => existing.id === spec.id)) cases.push(spec);
  };
  // Generate variants in an inert parsed document. Never mutate the page
  // whose initial paint is captured. Every variant is a new cold context.
  const generatorContext=await browser.newContext();
  let generator;
  try {
    generator=await generatorContext.newPage();
    await generator.goto('about:blank');
    for(const spec of cases){
      if(spec.id!=='control'&&!failing(report.cases[0]))break;
      if(spec.height&&spec.id!=='height-control'&&!failing(report.cases[1]))break;
      const variant=spec.id==='control'?{html:frozenHTML,removed:[],height:null}:
        await generator.evaluate(({html,spec,docHeight})=>{
          const doc=new DOMParser().parseFromString(html,'text/html');
          const label=[...doc.querySelectorAll('.section-label')].find(n=>n.textContent.trim()==='Музыкальные публикации');
          const main=doc.querySelector('#main-content');
          const cover=doc.querySelector('.hero-cover');
          const header=label?.closest('header');
          if(!label||!main||!cover||!header||!main.contains(label))throw Error('Unexpected frozen DOM topology');
          const removed=[];
          function drop(node,group){
            if(!node||node.contains(label))throw Error('Reduction attempted to remove label owner');
            removed.push({group,tag:node.tagName,id:node.id||null,className:node.getAttribute('class')||''});
            node.remove();
          }
          if(spec.scope){
            const selectors={featured:'section[aria-labelledby="featured-release-title"]',
              collections:'#poetry-collections',archive:'section[aria-labelledby="release-archive-title"]',
              note:'aside.luxury-card'};
            for(const key of spec.scope){
              const nodes=[...header.parentElement.children].filter(n=>n.matches(selectors[key]));
              if(nodes.length!==1)throw Error('Missing/ambiguous scoped block '+key);
              nodes[0].setAttribute('data-qa-composite-scope',key);
            }
            const style=doc.createElement('style');style.setAttribute('data-qa-narrow','true');
            const scope=spec.scope.map(k=>'html body [data-qa-composite-scope="'+k+'"]');
            const selectorsForScope=spec.element
               ? scope.flatMap((s,i)=>spec.scope[i]==='featured'
                 ? [s+' '+spec.featuredFilters[spec.element]] : [s,s+' *']).join(',')
               : scope.flatMap(s=>[s,s+' *']).join(',');
             if(spec.element){
               const featured=doc.querySelector('[data-qa-composite-scope="featured"]');
               if(featured.querySelectorAll(spec.featuredFilters[spec.element]).length!==1)
                 throw Error('Missing/ambiguous featured filter '+spec.element);
             }
            style.textContent=selectorsForScope+'{'+(spec.family==='all'?Object.values(spec.rules).join(' '):spec.rules[spec.family])+'}';
            doc.head.append(style);
          }
          if(spec.removeKeys){
            const selectors={featured:'section[aria-labelledby="featured-release-title"]',
              collections:'#poetry-collections',archive:'section[aria-labelledby="release-archive-title"]',
              note:'aside.luxury-card'};
            for(const key of spec.removeKeys){
              const nodes=[...header.parentElement.children].filter(n=>n.matches(selectors[key]));
              if(nodes.length!==1)throw Error('Missing/ambiguous removal block '+key);
              drop(nodes[0],'targeted-below-header');
            }
          }
          if(spec.height)doc.body.style.setProperty('min-height',docHeight+'px','important');
          if(spec.icons){
            const links=[...doc.head.querySelectorAll('link[rel~="icon"],link[rel~="apple-touch-icon"],link[rel~="manifest"]')];
            if(!links.length)throw Error('No matching metadata links');
            links.forEach(n=>drop(n,'head-metadata'));
          }
          if(spec.shell){
            const siblings=[...main.parentElement.children].filter(n=>n!==main);
            if(!siblings.length)throw Error('No shell siblings');
            siblings.forEach(n=>drop(n,'shell'));
            const root=doc.querySelector('#root');
            if(root) [...root.children].filter(n=>!n.contains(main)).forEach(n=>drop(n,'root-sibling'));
          }
          if(spec.decor){
            const route=cover.parentElement;
            const outer=[...route.children].filter(n=>!n.contains(label)&&n.classList.contains('absolute'));
            const inner=[...header.children].filter(n=>!n.contains(label)&&n.classList.contains('absolute')&&n.classList.contains('pointer-events-none'));
            if(!outer.length||!inner.length)throw Error('No expected route/header decoration groups');
            outer.forEach(n=>drop(n,'route-decor'));inner.forEach(n=>drop(n,'header-decor'));
          }
          if(spec.below){
            const siblings=[...header.parentElement.children].filter(n=>n!==header);
            if(!siblings.length)throw Error('No below-header siblings');
            siblings.forEach(n=>drop(n,'below-header'));
          }
          if(spec.chain){
            for(let n=label;n!==doc.body;n=n.parentElement){
              if(!n.parentElement)throw Error('Detached label chain');
              [...n.parentElement.children].filter(x=>x!==n).forEach(x=>drop(x,'off-label-chain'));
            }
          }
          if(doc.querySelectorAll('script').length)throw Error('Unexpected script in frozen document');
          return {html:'<!doctype html>\n'+doc.documentElement.outerHTML,removed,height:spec.height?docHeight:null};
        },{html:frozenHTML,spec:{...spec,rules:families,featuredFilters},docHeight:reference.geometry.documentHeight});
      fs.writeFileSync(file(spec.id+'.html'),variant.html);
      let context;
      try{
        context=await browser.newContext({...profile,locale:'ru-RU',timezoneId:'Europe/Paris',colorScheme:'dark'});
        await context.route(url,route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',
          headers:{'content-security-policy':"script-src 'none'"},body:variant.html}));
        const probe=await context.newPage();
        const response=await probe.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
        if(!response?.ok())throw Error('Static candidate unavailable');
        await probe.locator('.section-label').filter({hasText:'Музыкальные публикации'}).waitFor({state:'visible',timeout:15000});
        const retainedCover=probe.locator('.hero-cover');
        if(await retainedCover.count())await retainedCover.evaluate(image=>image.decode());
        await probe.evaluate(()=>document.fonts.ready);
        await probe.bringToFront();await frame(probe);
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
        const png=await probe.screenshot({path:file(spec.id+'.png'),scale:'device',fullPage:false});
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

        const scopes= narrow?await probe.evaluate(()=>{
          const label=[...document.querySelectorAll('.section-label')].find(n=>n.textContent.trim()==='Музыкальные публикации');
          const header=label.closest('header');
          const selectors={featured:'section[aria-labelledby="featured-release-title"]',
            collections:'#poetry-collections',archive:'section[aria-labelledby="release-archive-title"]',note:'aside.luxury-card'};
          const counts={};
          for(const [key,selector] of Object.entries(selectors)){
            const node=[...header.parentElement.children].find(n=>n.matches(selector));
            if(!node){counts[key]=null;continue;}
            const active={transform:0,filter:0,backdrop:0,animation:0,promotion:0},examples=[];
            const non=(v,d='none')=>!!v&&v!==d;
            for(const el of [node,...node.querySelectorAll('*')]){
              const c=getComputedStyle(el);if(c.display==='none')continue;
              const hit=[];
              if(['transform','translate','rotate','scale','perspective'].some(k=>non(c[k])))hit.push('transform');
              if(non(c.filter)||non(c.webkitFilter))hit.push('filter');
              if(non(c.backdropFilter)||non(c.webkitBackdropFilter))hit.push('backdrop');
              if(non(c.animationName)||c.transitionDuration.split(',').some(t=>parseFloat(t)>0))hit.push('animation');
              if(non(c.willChange,'auto')||non(c.mixBlendMode,'normal'))hit.push('promotion');
              for(const k of hit)active[k]++;
              if(hit.length&&examples.length<35){
                const r=el.getBoundingClientRect();examples.push({tag:el.tagName,classes:el.getAttribute('class')||'',families:hit,
                  rect:{x:r.x,y:r.y,w:r.width,h:r.height},transform:c.transform,scale:c.scale,filter:c.filter,
                  backdrop:c.backdropFilter,willChange:c.willChange});
              }
            }
            counts[key]={active,examples};
          }
          return counts;
        }):null;
        const elementFilters=filterElements?await probe.evaluate(selectors=>{
          const block=document.querySelector('section[aria-labelledby="featured-release-title"]');
          return Object.fromEntries(Object.entries(selectors).map(([key,selector])=>{
            const nodes=block?.querySelectorAll(selector);
            const c=nodes?.length===1?getComputedStyle(nodes[0]):null;
            return [key,{count:nodes?.length??0,filter:c?.filter??null,webkitFilter:c?.webkitFilter??null,
              active:!!c&&[c.filter,c.webkitFilter].some(v=>v&&v!=='none')}];
          }));
        },featuredFilters):null;
        const control=report.cases.find(r=>r.id==='control');
        const baseline=control?.scopes;
        const groupFamilies=spec.family==='all'?Object.keys(families):[spec.family];
        const overrideEffective=spec.element?!!baseline&&scopes?.archive?.active.filter===0&&
          baseline.archive.active.filter>0&&baseline.featured.active.filter===Object.keys(featuredFilters).length&&
          scopes?.featured?.active.filter===baseline.featured.active.filter-1&&
          Object.keys(featuredFilters).every(k=>control.elementFilters?.[k]?.count===1&&control.elementFilters[k].active&&
            elementFilters?.[k]?.count===1&&elementFilters[k].active===(k!==spec.element)):
          spec.scope?!!baseline&&spec.scope.every(k=>scopes?.[k]&&baseline[k])&&
          spec.scope.some(k=>groupFamilies.some(f=>baseline[k].active[f]>0))&&
          spec.scope.every(k=>groupFamilies.every(f=>scopes[k].active[f]===0)):null;
        const g=reference.geometry;
        const comparable=geometry.width===g.width&&geometry.height===g.height&&geometry.dpr===g.dpr&&
          geometry.scrollX===0&&geometry.scrollY===0&&geometry.visualViewport?.scale===1&&
          geometry.documentWidth===g.documentWidth&&Math.abs(geometry.documentHeight-g.documentHeight)<=2&&
          sameRect(geometry.prefix,g.prefix)&&sameRect(geometry.suffix,g.suffix)&&
          geometry.ink.every((v,i)=>v===g.ink[i])&&paint.suffix>0&&paint.prefix!==null&&
          Math.abs(paint.sx-g.dpr)<0.02&&Math.abs(paint.sy-g.dpr)<0.02;
        const reproduced=paint.nonopaque>0&&paint.prefix===0&&sameBounds(paint.cssBounds,reference.paint.cssBounds);
        const clean=paint.nonopaque===0&&paint.prefix>0&&paint.suffix>0;
        const disposition=!comparable?'NOT_COMPARABLE':reproduced?'REPRODUCED':clean?'CLEAN':'CHANGED_PAINT';
        report.cases.push({id:spec.id,removed:variant.removed,height:variant.height,geometry,paint,comparable,disposition,scope:spec.scope??null,family:spec.family??null,overrideEffective,scopes,element:spec.element??null,elementFilters});
        save();console.log('WEBKIT_FROZEN_CASE',JSON.stringify(report.cases.at(-1)));
        if(tileSize){
          report.tileEnvironment=tileInheritance();
          save();
          console.log('WEBKIT_TILE_OVERRIDE_ENVIRONMENT',JSON.stringify({requestedTileSize:tileSize,processes:report.tileEnvironment}));
        }
        if(spec.id==='control'&&!tileSize&&!narrow){
          // Inventory after the unmodified screenshot; no page repaint is used
          // as an acceptance witness. Include pseudo-element dimensions.
          inventory=await probe.evaluate(()=>{
            const label=[...document.querySelectorAll('.section-label')].find(n=>n.textContent.trim()==='Музыкальные публикации');
            const attrs=(n,s)=>({tag:n.tagName,id:n.id||null,classes:n.getAttribute('class')||'',
              position:s.position,zIndex:s.zIndex,overflow:s.overflow,contain:s.contain,isolation:s.isolation,
              opacity:s.opacity,transform:s.transform,filter:s.filter,backdropFilter:s.backdropFilter,
              clipPath:s.clipPath,maskImage:s.maskImage,backgroundColor:s.backgroundColor,backgroundImage:s.backgroundImage});
            const ancestors=[];
            for(let n=label;n;n=n.parentElement)ancestors.push(attrs(n,getComputedStyle(n)));
            const matches=[];
            for(const n of document.querySelectorAll('body *')){
              const r=n.getBoundingClientRect();
              if(r.right<=0||r.bottom<=0||r.left>=180||r.top>=180)continue;
              for(const pseudo of [null,'::before','::after']){
                const s=getComputedStyle(n,pseudo);
                if(pseudo&&(s.content==='none'||s.content==='normal'))continue;
                const w=pseudo?parseFloat(s.width):r.width,h=pseudo?parseFloat(s.height):r.height;
                if(Math.abs(w-180)>1&&Math.abs(h-180)>1)continue;
                matches.push({...attrs(n,s),pseudo,width:w,height:h,x:r.x,y:r.y});
              }
            }
            return {ancestors,matchCount:matches.length,matches:matches.slice(0,100)};
          });
          fs.writeFileSync(file('inventory.json'),JSON.stringify(inventory,null,2)+'\n');
          console.log('WEBKIT_FROZEN_INVENTORY',JSON.stringify(inventory));
        }
      }catch(error){
        report.cases.push({id:spec.id,comparable:false,error:String(error)});
        save();console.log('WEBKIT_FROZEN_CASE',JSON.stringify(report.cases.at(-1)));
      }finally{await context?.close();}
      if(interaction){
        const result=report.cases.at(-1);
        // Reproduce the earlier partial-effect control before attributing
        // new property-family results. Exact counts can vary slightly.
        if(spec.id==='scope-archive-all'&&!(result.comparable&&result.overrideEffective===true&&
          result.paint.nonopaque>0&&result.paint.nonopaque<report.cases[0].paint.nonopaque&&
          result.paint.prefix>0&&result.paint.suffix>0)){
          report.interactionControl='INCONCLUSIVE_ARCHIVE_PARTIAL_CONTROL';
          save();break;
        }
        if(spec.id==='scope-archive-all')report.interactionControl='ARCHIVE_PARTIAL_REPRODUCED';
        // W65: the archive+featured all-family case is a proven clean
        // interaction. Test each family on that exact pair independently;
        // if one family alone is clean, split it back into archive-only and
        // featured-only to avoid shipping a broader scope than necessary.
        if(spec.scope?.length===2&&spec.scope[0]==='archive'&&spec.scope[1]==='featured'&&
          spec.family&&spec.family!=='all'&&findClean(result)){
          enqueue(scoped(['archive'],spec.family),scoped(['featured'],spec.family));
        }
        if(spec.id==='scope-archive-featured-collections-all'&&!report.cases.some(findClean)){
          // The two complementary triples complete the leave-one-out set;
          // the earlier all-four clean result is not assumed on this HEAD.
          cases.push(scoped(['archive','featured','note']),
            scoped(['archive','collections','note']),scoped(blocks));
        }
      }
      if(narrow&&!interaction&&!filterElements){
        const result=report.cases.at(-1);
        if(spec.id==='scope-'+blocks.join('-')+'-all'){
          if(findClean(result))cases.push(...blocks.map(k=>scoped([k])));
          else cases.push({id:'height-control',height:true},...blocks.map(k=>({id:'remove-'+k,height:true,removeKeys:[k]})));
        }
        // Once the four individual scopes have executed, narrow the first
        // proven clean scope by property family, or test two disjoint pairs.
        if(spec.id==='scope-note-all'){
          const first=report.cases.find(r=>r.scope?.length===1&&findClean(r));
          if(first){
            const active=report.cases[0].scopes[first.scope[0]].active;
            cases.push(...Object.keys(families).filter(f=>active[f]>0).map(f=>scoped(first.scope,f)));
          }else cases.push(scoped(blocks.slice(0,2)),scoped(blocks.slice(2)));
        }
        if(spec.id==='scope-archive-note-all'){
          const pair=report.cases.find(r=>r.scope?.length===2&&findClean(r));
          if(pair){
            const b=report.cases[0].scopes;
            cases.push(...Object.keys(families).filter(f=>pair.scope.some(k=>b[k].active[f]>0)).map(f=>scoped(pair.scope,f)));
          }
        }
      }
      // The previously clean pair must reproduce on this exact head before
      // any narrower element observation can be interpreted.
      if(filterElements&&spec.id==='scope-archive-featured-filter'&&!findClean(report.cases.at(-1))){
        report.filterElementControl='INCONCLUSIVE_PAIR_CONTROL';save();break;
      }
      if(filterElements&&spec.id==='scope-archive-featured-filter')report.filterElementControl='PAIR_FILTER_CLEAN';
      // If the original or height-normalized positive control does not
      // reproduce the historical footprint, downstream attribution is invalid.
      if((spec.id==='control'||spec.id==='height-control')&&report.cases.at(-1).disposition!=='REPRODUCED')break;
    }
  }finally{await generatorContext.close();}
  report.disposition=tileSize?'TILE_OVERRIDE_OBSERVATION':filterElements?(report.filterElementControl==='PAIR_FILTER_CLEAN'&&report.cases.length===7?'FILTER_ELEMENT_REDUCTION_COMPLETE':'INCONCLUSIVE_FILTER_ELEMENT_CONTROL'):interaction?(report.interactionControl==='ARCHIVE_PARTIAL_REPRODUCED'?'INTERACTION_REDUCTION_COMPLETE':'INCONCLUSIVE_INTERACTION_CONTROL'):narrow?'TARGETED_REDUCTION_COMPLETE':
    report.cases[0]?.disposition!=='REPRODUCED'?'INCONCLUSIVE_CONTROL':
    report.cases[1]?.disposition!=='REPRODUCED'?'INCONCLUSIVE_HEIGHT_CONTROL':'GROUP_REDUCTION_COMPLETE';
  save();console.log('WEBKIT_FROZEN_REDUCTION',JSON.stringify(report));
  if(report.cases.some(r=>r.error))throw Error('Frozen reduction case failed to execute');
}finally{await browser.close();}
