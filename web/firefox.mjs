// The browser tests in Firefox. A window opens: without one it has no WebGPU.
process.env.BROWSER = "firefox";
await import("./smoke2.mjs");
