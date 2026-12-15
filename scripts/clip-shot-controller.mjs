#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { replay, nextShot } from './lib/clip-shot-state.mjs';
import { selectDecoder, validateImage } from './validate-image-integrity.mjs';

const [command, ledgerArg, route] = process.argv.slice(2);
const read = file => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.events)) throw new Error('unsupported ledger');
  return data;
};
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function inspect(file, directory) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('candidate file path required');
  const absolute = path.resolve(directory, file);
  const sha256 = hash(absolute);
  const { width, height } = validateImage(absolute, selectDecoder());
  if (hash(absolute) !== sha256) throw new Error('image changed during verification');
  return { path: file, sha256, width, height, decoded: true };
}
try {
  if (!ledgerArg || !['append', 'status', 'next'].includes(command)) {
    throw new Error('usage: node scripts/clip-shot-controller.mjs <append|status|next> <ledger.json> [route-id]; append reads one JSON event from stdin');
  }
  const file = path.resolve(ledgerArg), directory = path.dirname(file);
  if (command !== 'append') {
    const state = replay(read(file).events);
    console.log(JSON.stringify(command === 'next' ? { shot: state.task ? nextShot(state, route) : null, active: state.active, task: state.task } : state, null, 2));
  } else {
    // Caller chooses the existing project audit directory; never create a second workspace.
    const event = JSON.parse(fs.readFileSync(0, 'utf8'));
    const lock = file + '.lock';
    const fd = fs.openSync(lock, 'wx');
    let tmp;
    try {
      const ledger = fs.existsSync(file) ? read(file) : { version: 1, events: [] };
      const state = replay(ledger.events);
      if (event.type === 'start' && !state.task) throw new Error('record current task-mode before any new image start');
      if (event.type === 'finish' && Array.isArray(event.candidates)) {
        for (const c of event.candidates) {
          // A supplied file proof is not trusted. Recompute from the actual local bytes.
          const candidatePath = c.file?.path;
          delete c.file;
          if (candidatePath) {
            try { c.file = inspect(candidatePath, directory); }
            catch (error) { if (c.verdict === 'pass') throw error; c.fileError = error.message; }
          }
        }
      }
      if (event.type === 'existing' && event.candidate) {
        const c = event.candidate, candidatePath = c.file?.path;
        delete c.file;
        if (candidatePath) {
          try { c.file = inspect(candidatePath, directory); }
          catch (error) { c.fileError = error.message; }
        }
      }
      if (event.type === 'recheck') {
        event.file = inspect(event.file?.path, directory);
      }
      if (event.type === 'select') {
        const candidate = state.attempts.filter(a => a.shot === event.shot).flatMap(a => a.candidates).find(c => c.id === event.candidate);
        if (candidate?.verdict === 'pass' && hash(path.resolve(directory, candidate.file.path)) !== candidate.file.sha256) {
          throw new Error('candidate bytes changed since QA');
        }
      }
      const updated = { version: 1, events: [...ledger.events, event] };
      const next = replay(updated.events);
      tmp = file + '.' + randomUUID() + '.tmp';
      const out = fs.openSync(tmp, 'wx');
      try { fs.writeFileSync(out, JSON.stringify(updated, null, 2) + '\n'); fs.fsyncSync(out); }
      finally { fs.closeSync(out); }
      fs.renameSync(tmp, file); tmp = undefined;
      console.log(JSON.stringify({ active: next.active, stopped: next.stopped, task: next.task, shots: next.shots.map(s => ({ id: s.id, status: s.status, accepted: s.accepted })), routes: next.routes.map(r => ({ id: r.id, blocked: r.blocked, failures: r.failures, pilotPassed: r.pilotPassed })) }, null, 2));
    } finally {
      if (tmp) fs.rmSync(tmp, { force: true });
      fs.closeSync(fd); fs.unlinkSync(lock);
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
