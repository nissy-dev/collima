import { describe, expect, it } from "vitest";
import { concatArgs, LEAD_IN_SECONDS } from "../../scripts/video/ffmpeg.mjs";

describe("walkthrough video", () => {
  const clips = [
    { path: "a.webm", duration: 10 },
    { path: "b.webm", duration: 5.8 },
  ];
  const args = concatArgs(clips, "out.mp4");
  const filter = args[args.indexOf("-filter_complex") + 1];

  it("joins every clip, in order, into one MP4 that starts playing before it is fully downloaded", () => {
    expect(args.filter((_, i) => args[i - 1] === "-i")).toEqual(["a.webm", "b.webm"]);
    expect(filter).toContain("[c0][c1]concat=n=2:v=1:a=0");
    expect(args.slice(-3)).toEqual(["-movflags", "+faststart", "out.mp4"]);
  });

  it("drops the blank lead-in of each clip and fades out just before its end", () => {
    expect(filter).toContain(`[0:v]trim=start=${LEAD_IN_SECONDS}`);
    expect(filter).toContain(`fade=t=out:st=${(10 - LEAD_IN_SECONDS - 0.3).toFixed(2)}:d=0.3[c0]`);
    expect(filter).toContain(`fade=t=out:st=${(5.8 - LEAD_IN_SECONDS - 0.3).toFixed(2)}:d=0.3[c1]`);
  });

  it("keeps a clip shorter than its lead-in long enough to fade", () => {
    const short = concatArgs([{ path: "s.webm", duration: 0.5 }], "out.mp4");
    expect(short[short.indexOf("-filter_complex") + 1]).toContain("fade=t=out:st=0.30:d=0.3");
  });
});
