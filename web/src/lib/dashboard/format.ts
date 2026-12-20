/** Small text helpers shared by the dashboard. Pure. */
import type { MapZone } from '@afterplay/shared';

/** Session-clock seconds as m:ss (or h:mm:ss). */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Whole seconds with a unit, e.g. "119 s". */
export function seconds(sec: number): string {
  return `${Math.round(sec)} s`;
}

/** Display name of a zone id: the designer's name from the map, else the id made readable. */
export function zoneName(zoneId: string | null, zones: MapZone[]): string | null {
  if (!zoneId) return null;
  return zones.find((z) => z.zoneId === zoneId)?.name ?? zoneId.replaceAll('_', ' ');
}

/** "Moving-platform bridge" -> "moving-platform bridge", for use mid-sentence. Keeps "UFO bay". */
export function midSentence(name: string): string {
  return /^[A-Z][a-z]/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

export const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
