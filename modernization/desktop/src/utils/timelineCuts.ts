// Pure timeline helpers for the movie timeline editor.
// Mirrors the render timing in src-tauri/src/movie.rs:
// each video's fade is an incoming crossfade, clamped to half of
// either neighbour, and the timeline total subtracts each overlap.
export interface TimelineClip {
  id: string;
  kind: "video" | "audio";
  start: number;
  end: number;
  offset: number;
  fade: number;
}

export const MIN_SEGMENT = 0.1;

export function effectiveDuration(clip: Pick<TimelineClip, "start" | "end">): number {
  return Math.max(0, clip.end - clip.start);
}

export function effectiveFade(
  videos: ReadonlyArray<Pick<TimelineClip, "fade" | "start" | "end">>,
  index: number,
): number {
  if (index <= 0 || index >= videos.length) return 0;
  return Math.min(
    Math.max(0, videos[index].fade),
    effectiveDuration(videos[index - 1]) / 2,
    effectiveDuration(videos[index]) / 2,
  );
}

/** Timeline start (seconds) of each video in story order. */
export function videoStartTimes(
  videos: ReadonlyArray<Pick<TimelineClip, "fade" | "start" | "end">>,
): number[] {
  const starts: number[] = [];
  let t = 0;
  for (let i = 0; i < videos.length; i += 1) {
    starts.push(t);
    t += effectiveDuration(videos[i]) - effectiveFade(videos, i + 1);
  }
  return starts;
}

export function totalVideoDuration(
  videos: ReadonlyArray<Pick<TimelineClip, "fade" | "start" | "end">>,
): number {
  return videos.reduce(
    (sum, v, i) => sum + effectiveDuration(v) - effectiveFade(videos, i),
    0,
  );
}

export interface SplitVideoResult<T> {
  first: T;
  second: T;
  videos: T[];
}

/**
 * Split the video carrying `targetId` at timeline `playhead`.
 * Returns null when the playhead misses the clip, lands inside a
 * crossfade overlap, or would leave a half shorter than MIN_SEGMENT.
 * The first half keeps the incoming fade; the second half takes a hard
 * cut (fade 0) while the outgoing transition stays attached to it via
 * the unchanged next clip, preserving render alignment.
 */
export function splitVideoAt<T extends TimelineClip>(
  videos: readonly T[],
  targetId: string,
  playhead: number,
  makeId: (base: string) => string,
): SplitVideoResult<T> | null {
  const index = videos.findIndex((v) => v.id === targetId);
  if (index < 0) return null;
  const clip = videos[index];
  const dur = effectiveDuration(clip);
  if (dur < MIN_SEGMENT * 2) return null;
  const starts = videoStartTimes(videos);
  const local = playhead - starts[index];
  if (!(local > 0 && local < dur)) return null;
  if (local < MIN_SEGMENT || dur - local < MIN_SEGMENT) return null;
  // Guard transition overlaps: refuse cuts inside the incoming fade
  // (head of this clip) or the outgoing fade (tail shared with next).
  // The renderer limits a fade to half the shorter neighbour. Refuse
  // cuts that would silently shorten a transition and move later clips.
  if (local < 2 * effectiveFade(videos, index)) return null;
  if (dur - local < 2 * effectiveFade(videos, index + 1)) return null;
  const cut = clip.start + local;
  const first: T = { ...clip, end: cut };
  const second: T = {
    ...clip,
    id: makeId(clip.id),
    start: cut,
    fade: 0,
  };
  const next = [...videos];
  next.splice(index, 1, first, second);
  return { first, second, videos: next };
}

export interface SplitAudioResult<T> {
  first: T;
  second: T;
}

/**
 * Split the audio clip carrying `targetId` at absolute `playhead`.
 * The first half keeps the timeline offset; the second half starts at
 * the playhead. Fade ramps are preserved on both halves and stay valid
 * because the renderer clamps each fade to half its segment.
 */
export function splitAudioAt<T extends TimelineClip>(
  clip: T,
  playhead: number,
  makeId: (base: string) => string,
): SplitAudioResult<T> | null {
  if (clip.kind !== "audio") return null;
  const dur = effectiveDuration(clip);
  if (dur < MIN_SEGMENT * 2) return null;
  const local = playhead - clip.offset;
  if (!(local > 0 && local < dur)) return null;
  if (local < MIN_SEGMENT || dur - local < MIN_SEGMENT) return null;
  const cut = clip.start + local;
  return {
    first: { ...clip, end: cut },
    second: { ...clip, id: makeId(clip.id), start: cut, offset: playhead },
  };
}

/** Insert `insert` entries immediately after the clip with `targetId`. */
export function insertAfter<T extends { id: string }>(
  clips: readonly T[],
  targetId: string,
  insert: T | T[],
): T[] | null {
  const at = clips.findIndex((c) => c.id === targetId);
  if (at < 0) return null;
  const next = [...clips];
  next.splice(at + 1, 0, ...(Array.isArray(insert) ? insert : [insert]));
  return next;
}

/** Replace one clip (by id) with two halves in place. */
export function replaceWithPair<T extends { id: string }>(
  clips: readonly T[],
  targetId: string,
  pair: [T, T],
): T[] | null {
  const at = clips.findIndex((c) => c.id === targetId);
  if (at < 0) return null;
  const next = [...clips];
  next.splice(at, 1, pair[0], pair[1]);
  return next;
}
