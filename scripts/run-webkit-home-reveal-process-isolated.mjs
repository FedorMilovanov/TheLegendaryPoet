import { spawnSync } from 'node:child_process';
import { runProcessGroup } from './lib/process-group-runner.mjs';
import fs from 'node:fs';
import path from 'node:path';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const common = [
  '--config=playwright.config.mjs',
  '--workers=1',
  '--reporter=line',
];
const artifactDir = path.resolve('qa-artifacts');
const processLogPath = path.join(artifactDir, 'webkit-home-processes.log');
fs.mkdirSync(artifactDir, { recursive: true });
fs.writeFileSync(
  processLogPath,
  `tested_sha=${process.env.TESTED_SHA || process.env.GITHUB_SHA || 'unknown'}\nstarted_at=${new Date().toISOString()}\n`,
);

const suites = [
  {
    id: 'home-dock-search',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit home dock, search sheet and tap targets remain usable in a fresh context',
  },
  {
    id: 'home-poet-count',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit home principal section poet-count reveals in a fresh context',
  },
  {
    id: 'home-poem-of-day',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit home principal section poem-of-day reveals in a fresh context',
  },
  {
    id: 'home-featured-poets',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit home principal section featured-poets reveals in a fresh context',
  },
  {
    id: 'home-faith-culture',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit home principal section faith-culture reveals in a fresh context',
  },
  {
    id: 'music-origin-diagnostic',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit music transparent quadrant: hit stack and screenshot clip origin',
  },
  ...['poets', 'ratings', 'articles', 'music', 'archive', 'about', 'hall', 'not-found'].map((route) => ({
    id: `route-${route}`,
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: `WebKit ${route} route keeps one representative lazy landmark and runtime stable`,
  })),
  {
    id: 'music-cold-paint-gate',
    file: 'qa/mobile-home-webkit.spec.mjs',
    grep: 'WebKit music cold and reloaded document has complete painted label and opaque viewport',
  },
  {
    id: 'desktop-reader-certification',
    file: 'qa/premium-reader-certification.spec.mjs',
    project: 'webkit-reader-desktop',
  },
];

const record = (line) => {
  const stamped = `${new Date().toISOString()} ${line}`;
  fs.appendFileSync(processLogPath, `${stamped}\n`);
  console.log(stamped);
};

const failedContours = [];
for (const [index, suite] of suites.entries()) {
  const args = [
    'playwright',
    'test',
    suite.file,
    ...common,
    `--project=${suite.project ?? 'iphone-safari'}`,
  ];
  if (suite.grep) args.push('--grep', suite.grep);
  const label = `${index + 1}/${suites.length} ${suite.id}`;

  record(`[webkit-home-process START] ${label}`);
  const startedAt = Date.now();
  const result = spawnSync(npx, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      TLP_WEBKIT_PROCESS_ID: suite.id,
    },
  });
  const elapsedMs = Date.now() - startedAt;

  if (result.error) {
    record(`[webkit-home-process ERROR] ${label} elapsed_ms=${elapsedMs} message=${JSON.stringify(result.error.message)}`);
    throw result.error;
  }
  if (result.signal) {
    record(`[webkit-home-process SIGNAL] ${label} elapsed_ms=${elapsedMs} signal=${result.signal}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    record(`[webkit-home-process FAIL] ${label} elapsed_ms=${elapsedMs} status=${result.status ?? 'null'}`);
    failedContours.push(suite.id);
    continue;
  }

  record(`[webkit-home-process PASS] ${label} elapsed_ms=${elapsedMs}`);
}

// Only launch these bounded fresh-process diagnostics when the existing
// mandatory gate has actually failed at the bottom edge (not old origin).
// The strict failure remains in failedContours regardless of this outcome.
if(failedContours.includes('music-cold-paint-gate')){
  // A clean retry must not overwrite the causal witness of a failed attempt.
  const witnessFiles=fs.readdirSync(artifactDir).filter(name=>
    /^iphone-safari-music-paint-gate(?:-attempt-\d+)?\.json$/.test(name));
  const witnesses=witnessFiles.flatMap(name=>{
    try{return [JSON.parse(fs.readFileSync(path.join(artifactDir,name),'utf8'))];}catch{return [];}
  });
  const bottomOnly=r=>r?.pixels?.alphaPlane?.nonopaque>0&&
    r.pixels.alphaPlane.bounds?.top>=r.pixels.screenshot.height-48&&
    r.pixels.labelPaint.prefix.matching>0&&r.pixels.labelPaint.suffix.matching>0;
  if(process.env.TESTED_SHA&&witnesses.some(witness=>witness?.testedSha===process.env.TESTED_SHA&&
    (bottomOnly(witness.first)||bottomOnly(witness.second)))){
    for(const variant of ['control','stationary','no-backdrop']){
      // Use the canonical Playwright retry/fail-on-flaky contract for every case.
      record('[webkit-residual-dock START] '+variant);
      const result=spawnSync(npx,['playwright','test','qa/mobile-home-webkit.spec.mjs',...common,
        '--project=iphone-safari','--grep','WebKit music residual dock cold intervention '+variant],{
        stdio:'inherit',env:{...process.env,TLP_WEBKIT_PROCESS_ID:'music-residual-'+variant},timeout:90_000,
      });
      if(result.error||result.status!==0){
        record('[webkit-residual-dock FAIL] '+variant+' '+(result.error?.message||result.status));
        failedContours.push('music-residual-diagnostic-'+variant);
      }else record('[webkit-residual-dock COMPLETE] '+variant+' diagnostic only; strict gate unchanged');
    }
  }else record('[webkit-residual-dock SKIP] no matching bottom-edge strict witness');
}

// Three separate native-window probes, even if the strict default paint
// gate failed. The compositor switch is a diagnostic request, not a waiver
// or a claim that the installed WebKit necessarily honors the setting.
if (process.platform === 'linux' && process.env.CI) {
  for (const variant of ['default','texturemapper','skia']) {
    record('[webkit-native-window START] ' + variant);
    const native = await runProcessGroup('xvfb-run', ['-a', '-s', '-screen 0 1600x2200x24',
      process.execPath, 'scripts/diagnose-webkit-music-window-paint.mjs'], {
      env: { ...process.env, TLP_WEBKIT_NATIVE_VARIANT: variant },
      timeoutMs: 120_000,
      killGraceMs: 5_000,
      forwardOutput: true,
      captureOutput: false,
    });
    record('[webkit-native-window PROCESS] ' + variant + ' ' + JSON.stringify({
      durationMs: native.durationMs,
      timedOut: native.timedOut,
      processGroupCleaned: native.processGroupCleaned,
      cleanupAttempted: native.cleanupAttempted,
      cleanupSignal: native.cleanupSignal,
      cleanupEscalated: native.cleanupEscalated,
      pid: native.pid,
    }));
    if (native.error || native.status !== 0 || !native.processGroupCleaned) {
      record('[webkit-native-window FAIL] ' + variant + ' ' + (native.error?.message || native.status));
      failedContours.push('music-native-window-evidence-' + variant);
    } else {
      record('[webkit-native-window COMPLETE] ' + variant + ' diagnostic only; strict gate unchanged');
    }
  }
  // Geometry/DOM isolation has its own bounded subprocess budget. Never
  // consume the native-window probe's existing 120s deadline.
  record('[webkit-geometry START]');
  const geometry=spawnSync('xvfb-run',['-a','-s','-screen 0 1600x2200x24',
    process.execPath,'scripts/diagnose-webkit-music-geometry.mjs'],{
    stdio:'inherit',env:{...process.env,TLP_WEBKIT_GEOMETRY_PHASE:'control'},timeout:240_000,
  });
  if(geometry.error||geometry.status!==0) {
    record('[webkit-geometry FAIL] '+(geometry.error?.message||geometry.status));
    failedContours.push('music-geometry-diagnostic');
  } else record('[webkit-geometry COMPLETE] diagnostic only; strict gate unchanged');
  // Both independent donors consume the same freshly captured frozen control.
  // A later CSS probe error must not discard a valid earlier frozen reference.
  const readDiagnostic=(name)=>{
    try{
      const data=JSON.parse(fs.readFileSync(path.join(artifactDir,name),'utf8'));
      return data.testedSha===process.env.TESTED_SHA&&data.testedSha?data:null;
    }catch{return null;}
  };
  const geometryReport=readDiagnostic('webkit-music-geometry-reduction-result.json');
  const frozen=geometryReport?.geometryReports?.find(r=>r.id==='frozen-dom-dpr3');
  const frozenFailure=frozen?.comparable&&frozen.paint?.nonopaque>0&&frozen.paint.prefix===0&&frozen.paint.suffix>0;
  if(frozenFailure){
    record('[webkit-frozen-reduction START]');
    const reduction=spawnSync('xvfb-run',['-a','-s','-screen 0 1600x2200x24',
      process.execPath,'scripts/diagnose-webkit-music-frozen-reduction.mjs'],{
      stdio:'inherit',env:{...process.env,TLP_WEBKIT_GEOMETRY_PHASE:'control',TLP_WEBKIT_REDUCTION_PHASE:'filter-elements'},timeout:420_000,
    });
    if(reduction.error||reduction.status!==0) {
      record('[webkit-frozen-reduction FAIL] '+(reduction.error?.message||reduction.status));
      failedContours.push('music-frozen-reduction-diagnostic');
    } else record('[webkit-frozen-reduction COMPLETE] diagnostic only; strict gate unchanged');
    const structuralReport=readDiagnostic('webkit-music-frozen-reduction-filter-elements-result.json');
    if(structuralReport)record('[webkit-targeted-summary] '+JSON.stringify(structuralReport.cases.map(r=>({
      id:r.id,disposition:r.disposition,comparable:r.comparable,overrideEffective:r.overrideEffective,nonopaque:r.paint?.nonopaque,prefix:r.paint?.prefix,suffix:r.paint?.suffix
    }))));
    // W74 already established a comparable clean broad CSS + DOM reduction.
    // Tile override remains available in the diagnostic script, but is not
    // repeated while the causal group is being narrowed.
  } else record('[webkit-frozen-reduction SKIP] no comparable frozen failure on exact head');
}

if (failedContours.length) {
  record(`[webkit-home-process FAIL] failed contours: ${failedContours.join(', ')}`);
  process.exit(1);
}
record(`[webkit-home-process COMPLETE] ${suites.length}/${suites.length} all contours passed`);
