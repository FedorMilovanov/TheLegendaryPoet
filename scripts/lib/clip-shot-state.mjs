// Local production ledger, not an interceptor of closed image-generation tools.
const text = v => typeof v === 'string' && v.trim().length > 0;
const id = v => text(v) && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(v);
const positive = v => Number.isSafeInteger(v) && v > 0;
const need = (condition, message) => { if (!condition) throw new Error(message); };
const get = (list, key, label) => { const item = list.find(x => x.id === key); need(item, 'unknown ' + label + ': ' + key); return item; };
const unique = (list, key) => !list.some(x => x.id === key);
const systems = ['collage', 'wrong-scene', 'identity-drift', 'duplicate-composition', 'base-loss', 'gaze-drift'];
const defects = [...systems, 'format', 'historical', 'realism', 'animation-source', 'other', 'unknown'];
const changes = ['reference', 'composition', 'task-mode', 'session', 'environment'];
const mediums = ['chatgpt', 'arena', 'image-api', 'other'];
const capabilities = ['contextual', 'explicit-input', 'unknown'];
const qaFields = ['scene', 'standalone', 'distinct', 'realism', 'history', 'identity'];
const animationFields = ['gaze', 'mouth', 'faceGeometry', 'faceScale'];
const writeModes = ['generate', 'edit'];
const taskModes = [...writeModes, 'audit', 'research', 'prompts-only', 'animation', 'montage', 'delivery'];
const taskAllows = (task, route, shot, outputs = 1) => task && writeModes.includes(task.mode) &&
  task.route === route && task.shots.includes(shot) && task.remaining >= outputs;
const evidenceFile = f => f && text(f.path) && /^[a-f0-9]{64}$/.test(f.sha256) &&
  positive(f.width) && positive(f.height) && f.decoded === true;
const visualPass = (c,s) => c.qa && qaFields.every(k => c.qa[k] === true ||
  (k === 'history' && !s.historyRequired && c.qa[k] === 'na') ||
  (k === 'identity' && !s.identityRequired && c.qa[k] === 'na')) &&
  (!s.animationReadyRequired || animationFields.every(k => c.qa[k] === true));
const exactRatio = (f,s) => BigInt(f.width) * BigInt(s.ratio[1]) === BigInt(f.height) * BigInt(s.ratio[0]);
const replacesRoute = (state,r,oldId) => {
  for (let cursor = r; cursor.pilotFor;) {
    if (cursor.pilotFor === oldId) return true;
    cursor = get(state.routes, cursor.pilotFor, 'prior route');
  }
  return false;
};
const failedScope = r => [...new Set([...r.failureShots, ...r.pilotPending])];
const syncFailures = r => {
  r.failures = r.unresolvedFailures.length;
  r.failureShots = [...new Set(r.unresolvedFailures)];
};
const routeNeedsPilot = (state,r,shot) => state.routes.some(old =>
  old.id !== r.id && old.medium === r.medium && old.blocked && !replacesRoute(state,r,old.id) &&
  ((!r.pilotFor && !r.pilotPassed) || (state.task && shot && failedScope(old).includes(shot.id))));
const scopedPilot = (state,r) => state.task && r.pilotFor &&
  (r.pilotPending.length > 0 || !r.pilotPassed);
const exhausted = (state,s,r) => state.attempts.filter(a =>
  a.shot === s.id && a.route === r.id && a.status === 'finished').length >= 2;
const ready = (s) => ['pending','needs-redo'].includes(s.status);
export function replay(events) {
  need(Array.isArray(events), 'events must be an array');
  const state = { shots: [], routes: [], attempts: [], active: null, stopped: false, task: null, taskTurns: [] };
  for (const e of events) {
    need(e && typeof e === 'object' && !Array.isArray(e), 'invalid event');
    switch (e.type) {
      case 'task-mode': {
        need(id(e.turn) && !state.taskTurns.includes(e.turn) && taskModes.includes(e.mode) && text(e.ownerEvidence),
          'new task turn, recognized mode and owner evidence required');
        if (writeModes.includes(e.mode)) {
          need(!state.stopped && !state.active, 'resume and reconcile before granting generation');
          get(state.routes, e.route, 'route');
          need(Array.isArray(e.shots) && e.shots.length > 0 && new Set(e.shots).size === e.shots.length &&
            e.shots.every(x => id(x) && state.shots.some(s => s.id === x)), 'explicit shot scope required');
          need(positive(e.maxOutputs), 'positive authorized output budget required');
          state.task = { turn:e.turn, mode:e.mode, ownerEvidence:e.ownerEvidence, route:e.route, shots:[...e.shots], remaining:e.maxOutputs };
        } else {
          need(e.maxOutputs === undefined && e.route === undefined && e.shots === undefined, 'non-image mode cannot grant output scope');
          state.task = { turn:e.turn, mode:e.mode, ownerEvidence:e.ownerEvidence, remaining:0 };
        }
        state.taskTurns.push(e.turn); break;
      }
      case 'stop':
        need(text(e.ownerEvidence), 'owner stop evidence required');
        state.stopped = true;
        if (state.task) state.task = { ...state.task, remaining:0 };
        break;
      case 'resume':
        need(state.stopped && !state.active && text(e.ownerEvidence), 'explicit resume and reconciled active attempt required');
        state.stopped = false; break;
      case 'plan': {
        need(id(e.shot) && unique(state.shots, e.shot), 'duplicate/invalid shot');
        need(text(e.brief) && text(e.function) && text(e.composition) && text(e.camera), 'one complete shot contract required');
        need(Array.isArray(e.ratio) && e.ratio.length === 2 && e.ratio.every(positive), 'invalid aspect ratio');
        need(Array.isArray(e.refs) && e.refs.every(r => r && id(r.id) && text(r.role) && text(r.source)) &&
          new Set(e.refs.map(r => r.id)).size === e.refs.length, 'invalid reference contract');
        need(typeof e.historyRequired === 'boolean' && typeof e.identityRequired === 'boolean', 'declare history/identity applicability');
        need(e.animationReadyRequired === undefined || typeof e.animationReadyRequired === 'boolean', 'invalid animation readiness applicability');
        need(!e.identityRequired || e.refs.some(r => r.role === 'identity'), 'identity master required');
        need(!e.historyRequired || text(e.historySource), 'historical source required');
        const near = state.shots.find(s => s.composition === e.composition);
        need(!near || text(e.intentionalRepeat), 'composition key already planned: ' + near?.id);
        state.shots.push({ ...e, id: e.shot, status: 'pending', chosen: null, accepted: null });
        break;
      }
      case 'route': {
        need(id(e.route) && unique(state.routes, e.route), 'duplicate/invalid route');
        need(mediums.includes(e.medium) && capabilities.includes(e.capability) && text(e.session) && text(e.method), 'invalid route capabilities');
        need(!state.routes.some(r => r.medium === e.medium && r.session === e.session && r.method === e.method), 'route already registered; renaming is not a change');
        need(e.pilotFor !== undefined || !state.routes.some(r => r.medium === e.medium && r.blocked),
          'same medium has a blocked route; register a replacement pilot explicitly');
        let pilotPending = [];
        if (e.pilotFor !== undefined) {
          const old = get(state.routes, e.pilotFor, 'prior route');
          need(old.blocked && text(e.changeEvidence), 'blocked predecessor and change evidence required');
          need(e.medium !== old.medium || e.session !== old.session || e.method !== old.method, 'no material route change');
          pilotPending = failedScope(old);
          if (e.pilotShots !== undefined) {
            need(Array.isArray(e.pilotShots) && e.pilotShots.length > 0 &&
              new Set(e.pilotShots).size === e.pilotShots.length &&
              e.pilotShots.every(x => id(x) && state.shots.some(s => s.id === x)) &&
              pilotPending.every(x => e.pilotShots.includes(x)), 'pilot scope must retain failed shots');
            pilotPending = [...e.pilotShots];
          }
        } else need(e.pilotShots === undefined, 'pilot shots require a blocked predecessor');
        state.routes.push({ ...e, id: e.route, failures: 0, failureShots: [], unresolvedFailures: [], blocked: false,
          pilotPassed: false, pilotShot: null, pilotPending });
        break;
      }
      case 'block-route': {
        const r = get(state.routes,e.route,'route');
        need(!state.active && !r.blocked && text(e.evidence), 'non-running route and documented prior failure evidence required');
        if (e.shots !== undefined) {
          need(Array.isArray(e.shots) && e.shots.length > 0 && new Set(e.shots).size === e.shots.length &&
            e.shots.every(x => id(x) && state.shots.some(s => s.id === x)), 'documented failed shot scope required');
          r.failureShots = [...new Set([...r.failureShots,...e.shots])];
        }
        r.blocked = true; r.blockEvidence = e.evidence; break;
      }
      case 'defer': {
        const s = get(state.shots, e.shot, 'shot');
        need(!state.active && ready(s) && text(e.reason), 'eligible non-running shot and hold reason required');
        s.status = 'hold'; s.holdReason = e.reason; break;
      }
      case 'start': {
        need(!state.stopped, 'production stopped by owner');
        need(!state.active, 'unfinished attempt: reconcile it before continuing');
        const s = get(state.shots, e.shot, 'shot'), r = get(state.routes, e.route, 'route');
        need(!r.blocked, 'route blocked: change method, do not reset by continue');
        need(!routeNeedsPilot(state,r,s), 'uncertified pre-existing route for this scope: replacement pilot required');
        need(!exhausted(state,s,r) || text(e.ownerVariation), 'two attempts on this route; explicit further variation required');
        if (scopedPilot(state,r)) {
          need(r.pilotPending.length > 0, 'replacement route needs documented pilot shot scope');
          need(r.pilotPending.includes(s.id), 'replacement pilot must cover a failed shot before scaling');
          need(!r.pilotShot || !r.pilotPending.includes(r.pilotShot) || r.pilotShot === s.id,
            'replacement route needs clean pilot before next shot');
        } else need(!r.pilotFor || r.pilotPassed || !r.pilotShot || r.pilotShot === s.id,
          'replacement route needs clean pilot before next shot');
        need(s.status === 'pending' || s.status === 'needs-redo' ||
          (s.status === 'candidate' && text(e.ownerVariation)), 'shot is not eligible; no automatic remake');
        need(id(e.attempt) && unique(state.attempts, e.attempt), 'duplicate/invalid attempt');
        need(positive(e.outputs) && e.outputs <= (r.medium === 'arena' ? 2 : 1), 'one shot per call; Arena may return two candidates');
        // An independent shot is not a corrective retry of a known failed shot.
        const corrective = state.task ? r.failureShots.includes(s.id) : r.failures > 0;
        need(!corrective || (changes.includes(e.change) && text(e.changeEvidence)), 'corrective retry needs a material change');
        need(Array.isArray(e.confirmedRefs) && e.confirmedRefs.every(x => id(x)) &&
          new Set(e.confirmedRefs).size === e.confirmedRefs.length, 'invalid confirmed reference list');
        need(e.confirmedRefs.length === s.refs.length && s.refs.every(ref => e.confirmedRefs.includes(ref.id)), 'required input not confirmed');
        need(!s.refs.length || text(e.inputEvidence), 'reference delivery evidence required');
        need(text(e.briefEvidence), 'current shot brief evidence required');
        // Pre-task-mode historical events remain replayable. New CLI starts require a recorded task.
        if (state.task) {
          need(e.turn === state.task.turn && taskAllows(state.task, r.id, s.id, e.outputs), 'current task does not authorize this image start/scope/budget');
          state.task = { ...state.task, remaining:state.task.remaining - e.outputs };
        }
        const a = { ...e, id: e.attempt, previous: s.status, status: 'running', candidates: [] };
        if (scopedPilot(state,r) || (r.pilotFor && !r.pilotPassed)) r.pilotShot = s.id;
        state.attempts.push(a); state.active = a.id; s.status = 'generating';
        break;
      }
      case 'existing': {
        const s = get(state.shots,e.shot,'shot');
        need(!state.active && !s.accepted && s.status !== 'candidate' && text(e.provenance), 'unselected non-running shot and existing-file provenance required');
        need(id(e.record) && unique(state.attempts,e.record), 'duplicate/invalid existing record');
        const c = e.candidate;
        need(c && id(c.id) && !state.attempts.some(a => a.candidates.some(x => x.id === c.id)), 'duplicate/invalid candidate ID');
        // Existing files enter review as HOLD, not fabricated generation attempts or route proof.
        need(c.verdict === 'hold' && text(c.review) && Array.isArray(c.defects) && c.defects.length > 0 &&
          c.defects.every(d => defects.includes(d)), 'existing file requires honest HOLD and reason');
        need(!c.file || evidenceFile(c.file), 'invalid existing file proof');
        state.attempts.push({ id:e.record, shot:s.id, kind:'existing', status:'imported', provenance:e.provenance, candidates:[{...c}] });
        s.status='hold'; break;
      }
      case 'finish': {
        const a = get(state.attempts, e.attempt, 'attempt');
        need(state.active === a.id && a.status === 'running', 'attempt is not active');
        need(Array.isArray(e.candidates) && e.candidates.length > 0 && e.candidates.length <= a.outputs, 'invalid candidate count');
        const s = get(state.shots, a.shot, 'shot'), r = get(state.routes, a.route, 'route');
        const used = new Set(state.attempts.flatMap(x => x.candidates.map(c => c.id)));
        for (const c of e.candidates) {
          need(c && id(c.id) && !used.has(c.id), 'duplicate/invalid candidate ID'); used.add(c.id);
          need(['pass', 'reject', 'hold'].includes(c.verdict) && text(c.review), 'candidate needs observed review');
          need(Array.isArray(c.defects) && c.defects.every(d => defects.includes(d)), 'invalid defect list');
          if (c.verdict === 'pass') {
            need(c.defects.length === 0 && evidenceFile(c.file), 'pass requires decoded file evidence and no defects');
            need(exactRatio(c.file,s), 'aspect ratio mismatch');
            need(visualPass(c,s), 'mandatory visual QA missing');
          } else need(c.defects.length > 0, 'reject/hold requires a reason');
          // A format-only hold is usable evidence, so it must not reuse a candidate's bytes.
          // Preserve replay of pre-task-mode historical events; all new CLI starts have a turn.
          if (c.verdict === 'pass' || (a.turn && c.verdict === 'hold' &&
              c.defects.length === 1 && c.defects[0] === 'format' && evidenceFile(c.file) &&
              !exactRatio(c.file,s) && visualPass(c,s))) {
            const earlier = state.attempts.flatMap(x => x.candidates).find(x => x.file?.sha256 === c.file.sha256);
            need(!earlier, 'exact file duplicate: ' + earlier?.id);
          }
          // Never mutate event payloads when rechecking an existing candidate.
          a.candidates.push({ ...c });
        }
        const passed = a.candidates.some(c => c.verdict === 'pass');
        // A usable Arena candidate is a successful battle, even if its sibling is rejected.
        // Format alone is not a failure of scene adherence when real pixels and visual QA pass.
        const usable = passed || a.candidates.some(c => c.verdict === 'hold' &&
          c.defects.length === 1 && c.defects[0] === 'format' && evidenceFile(c.file) &&
          !exactRatio(c.file,s) && visualPass(c,s));
        const systemic = !usable && a.candidates.some(c => c.defects.some(d => systems.includes(d)));
        if (systemic) {
          r.unresolvedFailures.push(s.id);
          syncFailures(r);
          if (r.failures >= 2) r.blocked = true;
        } else if (usable) {
          // A good landscape does not repair a failed portrait. Preserve legacy replay
          // semantics for historical starts that predate the current-task contract.
          r.unresolvedFailures = a.turn ? r.unresolvedFailures.filter(x => x !== s.id) : [];
          syncFailures(r);
          r.pilotPending = r.pilotPending.filter(x => x !== s.id);
          // Old ledgers remain replayable; scoped starts cannot use unrelated historic success.
          r.pilotPassed = !a.turn || r.pilotPending.length === 0;
          if (a.turn && r.pilotPending.length) r.pilotShot = null;
        }
        a.status = 'finished'; state.active = null;
        s.status = passed || a.previous === 'candidate' ? 'candidate' :
          a.candidates.some(c => c.verdict === 'hold') ? 'hold' : 'needs-redo';
        break;
      }
      case 'abort': {
        const a = get(state.attempts, e.attempt, 'attempt');
        need(state.active === a.id && text(e.reason), 'active attempt and reason required');
        const s = get(state.shots, a.shot, 'shot');
        a.status = 'aborted'; a.reason = e.reason; state.active = null; s.status = a.previous;
        break;
      }
      case 'recheck': {
        const s = get(state.shots, e.shot, 'shot');
        need(!state.active && !s.accepted && text(e.evidence), 'non-running unaccepted shot and recheck evidence required');
        const c = state.attempts.filter(a => a.shot === s.id).flatMap(a => a.candidates).find(c => c.id === e.candidate);
        need(c && c.verdict === 'hold', 'only held candidate can be rechecked');
        need(!c.defects.some(d => systems.includes(d)), 'systemic generation failure requires new attempt, not reclassification');
        need(evidenceFile(e.file), 'recheck requires decoded file evidence');
        need(exactRatio(e.file,s), 'aspect ratio mismatch');
        need(visualPass(e,s), 'mandatory visual QA missing');
        need(!state.attempts.flatMap(a => a.candidates).some(x => x.id !== c.id && x.file?.sha256 === e.file.sha256), 'exact file duplicate');
        Object.assign(c, { verdict: 'pass', defects: [], file: e.file, qa: e.qa, review: e.evidence });
        // A recheck is not a new successful generation and cannot certify a route.
        s.status = 'candidate'; break;
      }
      case 'release-hold': {
        const s = get(state.shots, e.shot, 'shot');
        need(s.status === 'hold' && text(e.evidence), 'hold and resolution evidence required');
        s.status = 'needs-redo'; delete s.holdReason; break;
      }
      case 'select': {
        const s = get(state.shots, e.shot, 'shot');
        need(s.status !== 'generating' && !s.accepted && text(e.ownerEvidence), 'owner evidence and non-running unaccepted shot required');
        const c = state.attempts.filter(a => a.shot === s.id).flatMap(a => a.candidates).find(c => c.id === e.candidate);
        need(c && c.verdict !== 'reject', 'candidate unavailable or rejected');
        s.chosen = c.id;
        if (c.verdict === 'pass') { s.accepted = c.id; s.status = 'accepted'; }
        break;
      }
      default: throw new Error('unknown event: ' + e.type);
    }
  }
  return state;
}
export function nextShot(state, routeId) {
  const r = get(state.routes, routeId, 'route');
  if (state.active || state.stopped || r.blocked || routeNeedsPilot(state,r)) return null;
  const eligible = s => ready(s) && !exhausted(state,s,r) && !routeNeedsPilot(state,r,s) &&
    (!state.task || taskAllows(state.task, r.id, s.id));
  if (scopedPilot(state,r)) {
    if (r.pilotShot && r.pilotPending.includes(r.pilotShot)) {
      const s = get(state.shots, r.pilotShot, 'pilot shot');
      return eligible(s) ? s.id : null;
    }
    return r.pilotPending.find(x => eligible(get(state.shots,x,'pilot shot'))) ?? null;
  }
  if (r.pilotFor && !r.pilotPassed && r.pilotShot) {
    const s = get(state.shots, r.pilotShot, 'pilot shot');
    return eligible(s) ? s.id : null;
  }
  return state.shots.find(eligible)?.id ?? null;
}
