// Locate a Chromium-based browser for the browser tests and benchmarks.
// Set the CHROME environment variable to use a specific executable. With
// BROWSER=firefox the browser tests run in Firefox (FIREFOX is its executable).
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const candidates = {
  win32: [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
};

const firefoxes = {
  win32: ["C:/Program Files/Mozilla Firefox/firefox.exe"],
  darwin: ["/Applications/Firefox.app/Contents/MacOS/firefox"],
  linux: ["/usr/bin/firefox"],
};

export const inFirefox = process.env.BROWSER === "firefox";

/** The browser of the tests, with or without WebGPU, on a screen scaled by `scale` if given. */
export function launchBrowser({ webgpu, scale }) {
  const scaled = scale === undefined ? {} : { defaultViewport: null };
  if (!inFirefox) {
    const args = webgpu ? ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"] : ["--disable-gpu"];
    if (scale !== undefined) args.push(`--force-device-scale-factor=${scale}`);
    return puppeteer.launch({ executablePath: chromePath(), headless: true, args, ...scaled });
  }
  const executablePath = process.env.FIREFOX ?? (firefoxes[process.platform] ?? []).find((p) => existsSync(p));
  if (!executablePath) throw new Error("No Firefox found. Install it, or set the FIREFOX environment variable to its executable.");
  // Firefox has WebGPU only with a window, and draws less in one that is covered.
  const extraPrefsFirefox = { "dom.webgpu.enabled": webgpu, "widget.windows.window_occlusion_tracking.enabled": false };
  if (scale !== undefined) extraPrefsFirefox["layout.css.devPixelsPerPx"] = String(scale);
  return puppeteer.launch({ browser: "firefox", executablePath, headless: !webgpu, extraPrefsFirefox, ...scaled });
}

export function chromePath() {
  const fromEnv = process.env.CHROME;
  if (fromEnv) return fromEnv;
  const found = (candidates[process.platform] ?? []).find((p) => existsSync(p));
  if (found) return found;
  console.error("No Chrome or Edge found. Install one, or set the CHROME environment variable to its executable.");
  process.exit(1);
}
