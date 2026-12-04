import type { Poet } from '../../types/poet';
import type { MemoryPlace } from '../memory-places';

export interface PoetStaticSnapshot {
  path: string;
  poetId: string;
  name: string;
  shortBio: string;
  fullBio: string;
  famousWorks: string[];
  poems: Array<{ id: string; title: string }>;
  memoryPlaces: Array<{
    id: string;
    title: string;
    intro: string;
    photos: Array<{
      src: string;
      alt: string;
      caption: string;
      credit: string;
      source: string;
      sourceLabel: string;
      license: string;
      licenseUrl: string;
    }>;
  }>;
}

export interface PreparedPoetRoute {
  poet: Poet;
  memoryPlaces: readonly MemoryPlace[];
  revision: string;
}

const prepared = new Map<string, PreparedPoetRoute>();

export function setPreparedPoetRoute(poetId: string, value: PreparedPoetRoute) {
  prepared.set(poetId, value);
}

export function getPreparedPoetRoute(poetId: string): PreparedPoetRoute | null {
  return prepared.get(poetId) ?? null;
}

export function clearPreparedPoetRoute(poetId: string) {
  prepared.delete(poetId);
}
