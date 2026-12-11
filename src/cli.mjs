import { defaults, runDownload } from "./runner.mjs";
const [
  title = defaults.title,
  episode = defaults.episode,
  quality = defaults.quality,
] = process.argv.slice(2);
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
try {
  const file = await runDownload(
    { title, episode, quality },
    { signal: controller.signal, onStep: (_, text) => console.log(text) },
  );
  console.log("Saved " + file.path);
} catch (err) {
  console.error(controller.signal.aborted ? "Cancelled." : err.message);
  process.exitCode = 1;
}
