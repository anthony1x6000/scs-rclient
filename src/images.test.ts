import { describe, expect, it } from "vitest";
import images from "./images.json";
import attribution from "../ATTRIBUTION.md?raw";

const USER_AGENT = "scs-rclient-background-check/1.0";
const MAX_ATTEMPTS = 6;

// Wikimedia rate-limits shared CI runner IPs and sometimes drops sockets. Retry both
// with exponential backoff; the final response is what the assertions see.
async function fetchWithBackoff(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (res.status !== 429 || attempt >= MAX_ATTEMPTS - 1) return res;
      await res.body?.cancel();
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS - 1) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 2000));
  }
}

// BackgroundWrapper loads each image with fetch() and falls back to a raw CSS url
// on failure. Hosts without Access-Control-Allow-Origin fail the fetch path, so every
// background must answer with that header. A 429 still carries it, so a rate-limited
// final response passes on the header alone.
describe("background images", () => {
  it.each(images.map((img) => [img.url]))("%s is a CORS-readable image", async (url) => {
    const res = await fetchWithBackoff(url);
    await res.body?.cancel();
    expect(res.headers.get("access-control-allow-origin")).not.toBeNull();
    if (res.status === 200) {
      expect(res.headers.get("content-type")).toMatch(/^image\//);
    } else {
      expect(res.status).toBe(429);
    }
  }, 180_000);
});

describe("background attribution", () => {
  it.each(images.map((img) => [img.url]))("credits %s in ATTRIBUTION.md", (url) => {
    expect(attribution).toContain(url);
  });
});
