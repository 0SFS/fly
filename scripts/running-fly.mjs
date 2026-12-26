import http from "node:http";
import https from "node:https";

/** Recognize Fly's dev page on loopback. Leave all other port conflicts to Vite. */
export async function runningFlyUrl(port = 7470, secure = process.env.FOSS_EARTH_DEV_HTTPS?.trim() !== "off") {
  const url = `${secure ? "https" : "http"}://localhost:${port}/fly/`;
  try {
    // Only a public page on this machine, with Fly's self-signed dev certificate.
    const response = await new Promise((resolve, reject) => {
      (secure ? https : http).get(url, {
        rejectUnauthorized: false, agent: false, signal: AbortSignal.timeout(1500),
      }, resolve).on("error", reject);
    });
    if (response.statusCode !== 200 || !response.headers["content-type"]?.startsWith("text/html")) {
      response.destroy();
      return null;
    }
    let page = "";
    for await (const chunk of response.setEncoding("utf8")) {
      page += chunk;
      if (page.length > 1024 * 1024) return null;
    }
    const metadata = page.match(/<script [^>]*id="foss-earth-built-from"[^>]*>(.*?)<\/script>/s)?.[1];
    if (!metadata) return null;
    const build = JSON.parse(metadata);
    return build?.dev === true && build?.app?.name === "@0sfs/fly" ? url : null;
  } catch { return null; }
}
