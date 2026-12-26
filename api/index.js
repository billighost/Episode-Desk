// This Vercel deployment hosts the Episode Desk interface only. The download
// engine, Brave automation, ffmpeg and local library run on the user's PC via
// `npm start` (http://127.0.0.1:4317). Answer /api/* with a clear JSON error
// so the UI shows a helpful notice instead of a raw platform 404.
export default function handler(_req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({
    error:
      "Episode Desk's local server is not available on this static deployment. " +
      "Run `npm start` on your PC and open http://127.0.0.1:4317 for downloads, " +
      "catalogue browsing and Wi-Fi Theater.",
    code: "LOCAL_SERVER_REQUIRED",
  });
}
