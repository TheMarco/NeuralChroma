import { describe, expect, it } from "vitest";
import {
  effectiveFade,
  insertAfter,
  replaceWithPair,
  splitAudioAt,
  splitVideoAt,
  totalVideoDuration,
  videoStartTimes,
  type TimelineClip,
} from "../utils/timelineCuts";

const v = (id: string, start: number, end: number, fade = 0): TimelineClip => ({
  id, kind: "video", start, end, offset: 0, fade,
});
const a = (id: string, start: number, end: number, offset: number, fade = 0): TimelineClip => ({
  id, kind: "audio", start, end, offset, fade,
});

describe("timeline timing matches the renderer", () => {
  it("subtracts each incoming crossfade once", () => {
    const videos = [v("a", 0, 1.5), v("b", 0.25, 1.75, 0.5), v("c", 0.25, 0.75)];
    expect(totalVideoDuration(videos)).toBeCloseTo(3.0, 6);
    expect(videoStartTimes(videos)).toEqual([0, 1.5 - 0.5, 1.5 - 0.5 + 1.5]);
  });

  it("clamps fades to half of either neighbour", () => {
    const videos = [v("a", 0, 1), v("b", 0, 0.4, 3)];
    expect(effectiveFade(videos, 1)).toBeCloseTo(0.2, 6);
    expect(totalVideoDuration(videos)).toBeCloseTo(1.2, 6);
    expect(effectiveFade(videos, 0)).toBe(0);
  });
});

describe("splitVideoAt", () => {
  it("splits trims at the playhead and keeps the outgoing transition on the second half", () => {
    const videos = [v("a", 0, 4), v("b", 1, 5, 1)];
    const res = splitVideoAt(videos, "a", 2, (id) => `${id}-x`);
    expect(res).not.toBeNull();
    expect(res!.first).toMatchObject({ id: "a", start: 0, end: 2, fade: 0 });
    expect(res!.second).toMatchObject({ id: "a-x", start: 2, end: 4, fade: 0 });
    // Order preserved: outgoing crossfade of the next clip still overlaps the second half.
    expect(res!.videos.map((c) => c.id)).toEqual(["a", "a-x", "b"]);
    expect(totalVideoDuration(res!.videos)).toBeCloseTo(totalVideoDuration(videos), 6);
  });

  it("refuses cuts at edges, inside crossfades, or leaving short halves", () => {
    const videos = [v("a", 0, 4), v("b", 0, 4, 1)];
    const make = (id: string) => `${id}-x`;
    expect(splitVideoAt(videos, "a", 0.05, make)).toBeNull(); // edge
    expect(splitVideoAt(videos, "a", 3.95, make)).toBeNull(); // edge
    expect(splitVideoAt(videos, "a", 3.5, make)).toBeNull(); // outgoing overlap (tail 0.5 < fade 1)
    expect(splitVideoAt(videos, "b", 0.3, make)).toBeNull(); // incoming overlap (head 0.3 < fade 1)
    expect(splitVideoAt(videos, "a", 2.5, make)).toBeNull(); // would shorten the outgoing fade
    expect(splitVideoAt(videos, "b", 5, make)).not.toBeNull(); // second clip runs from 3 to 7
    expect(splitVideoAt(videos, "b", 8, make)).toBeNull(); // outside clip
    expect(splitVideoAt(videos, "missing", 1, make)).toBeNull();
    expect(splitVideoAt([v("tiny", 0, 0.15)], "tiny", 0.08, make)).toBeNull();
  });
});

describe("splitAudioAt", () => {
  it("maps the absolute playhead to trims and offsets", () => {
    const clip = a("m", 2, 10, 5);
    const res = splitAudioAt(clip, 8, (id) => `${id}-x`);
    expect(res).not.toBeNull();
    expect(res!.first).toMatchObject({ id: "m", start: 2, end: 5, offset: 5 });
    expect(res!.second).toMatchObject({ id: "m-x", start: 5, end: 10, offset: 8 });
  });

  it("refuses cuts outside the clip or too close to its edges", () => {
    const clip = a("m", 0, 4, 5);
    const make = (id: string) => `${id}-x`;
    expect(splitAudioAt(clip, 4, make)).toBeNull(); // before start
    expect(splitAudioAt(clip, 9.05, make)).toBeNull(); // past end
    expect(splitAudioAt(clip, 5.05, make)).toBeNull(); // short head
    expect(splitAudioAt(clip, 8.95, make)).toBeNull(); // short tail
    expect(splitAudioAt(v("x", 0, 4), 2, make)).toBeNull(); // wrong kind
  });
});

describe("clip list edits", () => {
  it("duplicates after the source and splits in place", () => {
    const clips = [v("a", 0, 2), a("m", 0, 2, 0), v("b", 0, 2)];
    const dup = insertAfter(clips, "a", { ...clips[0], id: "a-copy" });
    expect(dup!.map((c) => c.id)).toEqual(["a", "a-copy", "m", "b"]);
    expect(insertAfter(clips, "missing", clips[0])).toBeNull();
    const pair = replaceWithPair(clips, "m", [{ ...clips[1], id: "m1" }, { ...clips[1], id: "m2" }]);
    expect(pair!.map((c) => c.id)).toEqual(["a", "m1", "m2", "b"]);
    expect(replaceWithPair(clips, "missing", [clips[0], clips[0]])).toBeNull();
  });
});
