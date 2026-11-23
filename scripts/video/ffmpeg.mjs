/** Playwright starts each recording with a blank frame before the page paints. */
export const LEAD_IN_SECONDS = 0.8;
const FADE_SECONDS = 0.3;

/** ffmpeg arguments that trim the lead-in of each clip, fade between them and join them into one MP4. */
export function concatArgs(clips, output) {
  const filters = clips.map(({ duration }, i) => {
    const length = Math.max(duration - LEAD_IN_SECONDS, FADE_SECONDS * 2);
    const fadeOut = (length - FADE_SECONDS).toFixed(2);
    return (
      `[${i}:v]trim=start=${LEAD_IN_SECONDS},setpts=PTS-STARTPTS,fps=30,` +
      `fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=${FADE_SECONDS}[c${i}]`
    );
  });
  const inputs = clips.map((_, i) => `[c${i}]`).join("");
  return [
    "-loglevel",
    "error",
    "-y",
    ...clips.flatMap(({ path }) => ["-i", path]),
    "-filter_complex",
    `${filters.join(";")};${inputs}concat=n=${clips.length}:v=1:a=0,format=yuv420p[v]`,
    "-map",
    "[v]",
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "26",
    "-movflags",
    "+faststart",
    output,
  ];
}
