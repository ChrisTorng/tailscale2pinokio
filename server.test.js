"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  extractApp,
  injectRedirector,
  mapLocalhostUrl,
  shouldInjectRedirector,
} = require("./server");

test("extractApp maps a Pinokio proxy port to the fixed HTTPS offset", () => {
  const app = extractApp({
    app_id: "demo.git",
    title: "Demo",
    ready: true,
    state: "online",
    ready_url: "http://127.0.0.1:7860",
    external_ready_urls: [{ url: "http://100.64.0.1:42011", interface: "tailscale0" }],
  }, "host.example.ts.net");

  assert.deepEqual(app, {
    appId: "demo.git",
    title: "Demo",
    targetPort: 42011,
    sourcePorts: [7860, 42011],
    httpsPort: 52011,
    url: "https://host.example.ts.net:52011/",
    misses: 0,
  });
});

test("extractApp ignores offline and invalid entries", () => {
  assert.equal(extractApp({ ready: false }, "host.example.ts.net"), null);
  assert.equal(extractApp({ ready: true, state: "online", external_ready_urls: [] }, "host.example.ts.net"), null);
});

test("injectRedirector is invisible and keeps Pinokio content", () => {
  const output = injectRedirector(
    "<html><head><script id=\"pinokio-app\"></script></head><body><div id=\"layout-root\"></div></body></html>",
    [{ appId: "demo.git", sourcePorts: [7860, 42011], url: "https://host.example.ts.net:52011/" }],
  );
  assert.doesNotMatch(output, /tailpin-shell|tailpin-panel|tailpin-style/);
  assert.match(output, /id="tailpin-script"/);
  assert.match(output, /id="layout-root"/);
  assert.ok(output.indexOf('id="tailpin-script"') < output.indexOf('id="pinokio-app"'));
  assert.match(output, /window\.open/);
  assert.match(output, /HTMLIFrameElement/);
  assert.match(output, /sourcePorts/);
  assert.match(output, /__tailpin\/status/);
  assert.match(output, /scanAllDocuments/);
  assert.match(output, /data-src/);
  assert.match(output, /data-target-full/);
});

test("redirector injection accepts Pinokio session URLs", () => {
  assert.equal(shouldInjectRedirector("GET", "/?session=f_example", "text/html; charset=utf-8"), true);
  assert.equal(shouldInjectRedirector("GET", "/home", "text/html; charset=utf-8"), true);
  assert.equal(shouldInjectRedirector("GET", "/v/Demo.git", "text/html; charset=utf-8"), true);
  assert.equal(shouldInjectRedirector("GET", "/assets/app.js", "application/javascript"), false);
  assert.equal(shouldInjectRedirector("HEAD", "/?session=f_example", "text/html; charset=utf-8"), false);
});

test("mapLocalhostUrl redirects an app domain and preserves its request path", () => {
  const mapped = mapLocalhostUrl(
    "https://composer.pinokio.git.device.localhost/editor?take=2#notes",
    [{ appId: "composer.pinokio.git", url: "https://host.example.ts.net:52011/" }],
  );
  assert.equal(mapped, "https://host.example.ts.net:52011/editor?take=2#notes");
});

test("mapLocalhostUrl redirects Pinokio loopback app ports", () => {
  const apps = [{
    appId: "demo.git",
    sourcePorts: [42016, 42017],
    url: "https://host.example.ts.net:52017/",
  }];
  assert.equal(
    mapLocalhostUrl("http://127.0.0.1:42016/classic?mode=full", apps),
    "https://host.example.ts.net:52017/classic?mode=full",
  );
  assert.equal(
    mapLocalhostUrl("@http://127.0.0.1:42016/classic", apps),
    "@https://host.example.ts.net:52017/classic",
  );
});
