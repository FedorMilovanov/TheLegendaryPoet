// Separate native-window evidence from Playwright's snapshotRect path.
// Run on the existing Linux hosted runner, under a private Xvfb display.
// No product CSS, screenshot masks, or release-gate overrides.
import { webkit, devices } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { analyzeWebkitNativeWindow } from './lib/webkit-native-window-analysis.mjs';

const output = path.resolve('qa-artifacts');
fs.mkdirSync(output, { recursive: true });
const variant = process.env.TLP_WEBKIT_NATIVE_VARIANT || 'default';
const variantSettings = { default: null, texturemapper: '0', skia: '1' };
if (!Object.hasOwn(variantSettings, variant)) throw new Error('Unknown native diagnostic variant');
const compositionSetting = variantSettings[variant];
const file = name => path.join(output, 'webkit-music-window-' + (variant === 'default' ? '' : variant + '-') + name);
const phaseTimingsMs = [];
const timed = async (name, action) => {
  const started = performance.now();
  try {
    return await action();
  } finally {
    const durationMs = Math.round(performance.now() - started);
    phaseTimingsMs.push({ name, durationMs });
    console.log('WEBKIT_NATIVE_WINDOW_PHASE', JSON.stringify({ name, durationMs }));
  }
};
const timedSync = (name, action) => {
  const started = performance.now();
  try {
    return action();
  } finally {
    const durationMs = Math.round(performance.now() - started);
    phaseTimingsMs.push({ name, durationMs });
    console.log('WEBKIT_NATIVE_WINDOW_PHASE', JSON.stringify({ name, durationMs }));
  }
};
const screenWidth = 1600;
const screenHeight = 2200;
if (!process.env.DISPLAY) throw new Error('Independent X11 display required');
const grab = name => timedSync('x11grab:' + name, () => {
  const dest = file(name + '.png');
  execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-y','-f','x11grab',
    '-draw_mouse','0','-video_size',screenWidth+'x'+screenHeight,'-i',process.env.DISPLAY,
    '-frames:v','1','-threads','1',dest], { timeout: 15000 });
  return fs.readFileSync(dest);
});
const frame = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
// Compare the two runtime compositor selections only in isolated diagnostics.
const browserEnv = { ...process.env };
if (compositionSetting !== null) browserEnv.WEBKIT_USE_SKIA_FOR_COMPOSITION = compositionSetting;
const browser = await timed('webkit.launch', () => webkit.launch({ headless: false, env: browserEnv }));
let browserClosed = false;
try {
  const context = await timed('browser.newContext', () => browser.newContext({
    ...devices['iPhone 15 Pro'], locale:'ru-RU', timezoneId:'Europe/Paris', colorScheme:'dark',
  }));
  const page = await timed('context.newPage', () => context.newPage());
  const response = await timed('page.goto', () => page.goto((process.env.QA_BASE_URL || 'http://127.0.0.1:4173') + '/music', {
    waitUntil:'domcontentloaded', timeout:30000,
  }));
  if (!response?.ok()) throw new Error('Music document unavailable');
  await timed('hero-visible', () => page.locator('.hero-cover').waitFor({state:'visible', timeout:20000}));
  await timed('hero-image-decode', () => page.locator('.hero-cover').evaluate(image => image.decode()));
  await timed('page-wipe-hidden', () => page.locator('.page-wipe').waitFor({state:'hidden',timeout:20000}));
  await timed('loading-status-hidden', () => page.getByRole('status',{name:'Загрузка страницы'}).waitFor({state:'hidden',timeout:20000}));
  await timed('document-fonts-ready', () => page.evaluate(() => document.fonts.ready));
  await timed('bring-to-front', () => page.bringToFront());
  await timed('frame:top', () => frame(page));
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
  const witness = await timed('read-witness:top', () => readWitness());
  if (witness.scrollY !== 0 || witness.prefix.x + witness.prefix.w > 180 || witness.suffix.x < 180)
    throw Error('Exact top-viewport witness not comparable');
  // Capture the real displayed frame BEFORE invoking snapshotRect, not a
  // screenshot of a modified or repainted diagnostic page.
  const realBefore = grab('native-before-snapshot');
  const snapshot = await timed('playwright-screenshot:before', () => page.screenshot({path:file('playwright.png'),scale:'css'}));
  const realAfter = grab('native-after-snapshot');
  // A separate uninterrupted native-only sequence. No snapshotRect or DOM
  // calibration mutation between these three actual displayed frames.
  const temporalWitnesses={};
  const temporalImages={};
  for (const [phase,top] of [['realTemporalTop',0],['realTemporalScrolled',180],['realTemporalReturned',0]]) {
    if (phase !== 'realTemporalTop') await timed('scroll:' + phase, () => page.evaluate(top=>window.scrollTo({top,behavior:'instant'}),top));
    await timed('frame:' + phase, () => frame(page));
    temporalWitnesses[phase]=await timed('read-witness:' + phase, () => readWitness());
    temporalImages[phase]=grab(phase);
  }
  // Calibrate window location/scale only AFTER the unmodified evidence.
  const markers = [
    {x:witness.width-34,y:20,size:20,color:[253,17,173]},
    {x:20,y:witness.height-34,size:20,color:[13,251,73]},
    {x:Math.round(witness.width/2)-10,y:Math.round(witness.height/2)-10,size:20,color:[17,97,253]},
  ];
  await timed('calibration-markers-insert', () => page.evaluate(markers => {
    for(const {x,y,size,color} of markers) {
      const node=document.createElement('div');
      node.dataset.qaWindowCalibration='true';
      node.style.cssText='all:initial!important;position:fixed!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;left:'+x+'px!important;top:'+y+'px!important;width:'+size+'px!important;height:'+size+'px!important;background:rgb('+color.join(',')+')!important';
      document.documentElement.append(node);
    }
  },markers));
  await timed('frame:calibration', () => frame(page));
  const calibration=grab('native-calibration');
  await timed('calibration-markers-remove', () => page.evaluate(()=>document.querySelectorAll('[data-qa-window-calibration]').forEach(node=>node.remove())));
  await timed('frame:restored', () => frame(page));
  const snapshotRestored = await timed('playwright-screenshot:restored', () => page.screenshot({path:file('playwright-restored.png'),scale:'css'}));
  const realRestored=grab('native-restored');
  const images = {
    ...temporalImages,
    realBefore,
    snapshot,
    realAfter,
    calibration,
    snapshotRestored,
    realRestored,
  };
  const browserVersion = browser.version();
  fs.writeFileSync(file('capture-manifest.json'), JSON.stringify({
    diagnosticOnly: true,
    testedSha: process.env.TESTED_SHA,
    browserVersion,
    variant,
    requestedCompositionSetting: compositionSetting,
    inheritedCompositionSetting: process.env.WEBKIT_USE_SKIA_FOR_COMPOSITION ?? null,
    witness,
    markers,
    temporalWitnesses,
    imageNames: Object.keys(images),
    phaseTimingsMs: [...phaseTimingsMs],
  }, null, 2) + '\n');

  // Close WebKit before CPU-only image analysis. This leaves the native-window
  // process budget for teardown rather than holding a browser through pixel scans.
  await timed('browser.close', () => browser.close());
  browserClosed = true;

  const result = await timed('pixel-analysis', () =>
    analyzeWebkitNativeWindow({ images, markers, witness, temporalWitnesses }));
  fs.writeFileSync(file('result.json'), JSON.stringify({
    diagnosticOnly: true,
    testedSha: process.env.TESTED_SHA,
    browserVersion,
    variant,
    requestedCompositionSetting: compositionSetting,
    inheritedCompositionSetting: process.env.WEBKIT_USE_SKIA_FOR_COMPOSITION ?? null,
    witness,
    markers,
    temporalWitnesses,
    phaseTimingsMs: [...phaseTimingsMs],
    ...result,
  }, null, 2) + '\n');
  console.log('WEBKIT_NATIVE_WINDOW_DIAGNOSIS', JSON.stringify({
    variant,
    requestedCompositionSetting: compositionSetting,
    ...result,
    phaseTimingsMs,
  }));

  // A diagnostic classification never satisfies the independent cold paint gate.
} finally {
  if (!browserClosed) await timed('browser.close:finally', () => browser.close());
}
