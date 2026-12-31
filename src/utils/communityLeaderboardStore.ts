import type { CommunityAggregate } from '../types/community';
import {
  beginCommunityRemoteRead,
  confirmRatingsBeforeRead,
  finishCommunityRemoteRead,
  subscribeCommunityRemoteMutations,
  subscribeFeedback,
} from './communityStore';
import { emptyCommunityAggregate, fetchPoetAggregates, remoteEnabled } from './communityRemote';
import { confirmCommunityMutation, localCommunityAggregate, overlayPendingCommunityAggregate } from './communityTargetStore';

export interface CommunityLeaderboardSnapshot {
  aggregates: readonly CommunityAggregate[];
  phase: 'local' | 'idle' | 'loading' | 'ready' | 'error';
  resolved: boolean;
  error: string | null;
}

type LeaderboardRecord = {
  ids: readonly string[];
  remoteAggregates: readonly CommunityAggregate[];
  snapshot: CommunityLeaderboardSnapshot;
  fingerprint: string;
  listeners: Set<() => void>;
  promise: Promise<void> | null;
  stale: boolean;
  stop: (() => void) | null;
};

const records = new Map<string, LeaderboardRecord>();

function idsKey(ids: readonly string[]) {
  return [...new Set(ids)].filter(Boolean).sort().join('|');
}

function buildAggregates(record: LeaderboardRecord) {
  const source = remoteEnabled
    ? record.remoteAggregates
    : record.ids.map((id) => localCommunityAggregate('poet', id));
  const byId = new Map(source.map((aggregate) => [aggregate.targetId, aggregate]));
  return record.ids.map((id) => overlayPendingCommunityAggregate(
    byId.get(id) ?? (remoteEnabled ? emptyCommunityAggregate('poet', id) : localCommunityAggregate('poet', id)),
  ));
}

function refreshRecord(record: LeaderboardRecord, notify = true) {
  const next = { ...record.snapshot, aggregates: buildAggregates(record) };
  const fingerprint = JSON.stringify(next);
  if (fingerprint === record.fingerprint) return;
  record.snapshot = next;
  record.fingerprint = fingerprint;
  if (notify) for (const listener of record.listeners) listener();
}

function createRecord(ids: readonly string[]): LeaderboardRecord {
  const normalized = [...new Set(ids)].filter(Boolean);
  const snapshot: CommunityLeaderboardSnapshot = {
    aggregates: normalized.map((id) => localCommunityAggregate('poet', id)),
    phase: remoteEnabled ? 'idle' : 'local',
    resolved: !remoteEnabled,
    error: null,
  };
  const record: LeaderboardRecord = {
    ids: normalized,
    remoteAggregates: [],
    snapshot,
    fingerprint: '',
    listeners: new Set(),
    promise: null,
    stale: false,
    stop: null,
  };
  refreshRecord(record, false);
  return record;
}

function ensureRecord(ids: readonly string[]) {
  const key = idsKey(ids);
  const existing = records.get(key);
  if (existing) return existing;
  const record = createRecord(ids);
  records.set(key, record);
  return record;
}

async function load(record: LeaderboardRecord, force = false) {
  if (!remoteEnabled) return;
  if (record.promise) {
    // The answer in flight predates this request, so it needs one more read.
    record.stale ||= force;
    return record.promise;
  }
  if (!force && record.snapshot.phase === 'ready') return;

  record.snapshot = { ...record.snapshot, phase: 'loading', error: null };
  refreshRecord(record);
  beginCommunityRemoteRead('Загружаем сводный рейтинг…');
  record.promise = (async () => {
    await confirmRatingsBeforeRead('poet', record.ids);
    const aggregates = await fetchPoetAggregates(record.ids);
    if (!aggregates) {
      record.snapshot = {
        ...record.snapshot,
        phase: 'error',
        error: record.snapshot.resolved
          ? 'Не удалось обновить сводный рейтинг. Показаны последние успешно загруженные данные.'
          : 'Сводный рейтинг временно недоступен. Данные ещё не загружены.',
      };
      finishCommunityRemoteRead(false);
      return;
    }
    record.remoteAggregates = aggregates;
    record.snapshot = { ...record.snapshot, phase: 'ready', resolved: true, error: null };
    finishCommunityRemoteRead(true);
  })().finally(() => {
    record.promise = null;
    refreshRecord(record);
    if (!record.stale) return;
    record.stale = false;
    return load(record, true);
  });
  return record.promise;
}

function bind(record: LeaderboardRecord) {
  if (record.stop) return;
  const reload = () => { void load(record, true); };
  const stopLocal = subscribeFeedback(() => refreshRecord(record));
  const stopRemote = subscribeCommunityRemoteMutations((mutation) => {
    if (mutation.targetType !== 'poet' || !record.ids.includes(mutation.targetId)) return;
    record.remoteAggregates = record.remoteAggregates.map((aggregate) => (
      aggregate.targetId === mutation.targetId ? confirmCommunityMutation(aggregate, mutation) : aggregate
    ));
    reload();
  });
  window.addEventListener('online', reload);
  record.stop = () => {
    stopLocal();
    stopRemote();
    window.removeEventListener('online', reload);
  };
}

function release(record: LeaderboardRecord) {
  if (record.listeners.size) return;
  record.stop?.();
  record.stop = null;
  records.delete(idsKey(record.ids));
}

export function getCommunityLeaderboardSnapshot(ids: readonly string[]) {
  return ensureRecord(ids).snapshot;
}

export function subscribeCommunityLeaderboard(ids: readonly string[], listener: () => void) {
  const record = ensureRecord(ids);
  record.listeners.add(listener);
  bind(record);
  void load(record);
  return () => {
    record.listeners.delete(listener);
    release(record);
  };
}

export function retryCommunityLeaderboard(ids: readonly string[]) {
  return load(ensureRecord(ids), true);
}
