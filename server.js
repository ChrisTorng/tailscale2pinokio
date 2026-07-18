"use strict";

const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

function loadEnvFile(filename) {
  let contents;
  try {
    contents = fs.readFileSync(filename, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith("#")) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

loadEnvFile(process.env.ENV_FILE || path.join(__dirname, ".env"));

const listenHost = process.env.GATEWAY_HOST || "127.0.0.1";
const listenPort = Number(process.env.GATEWAY_PORT || 53000);
const publicPort = Number(process.env.GATEWAY_PUBLIC_PORT || 52000);
const pinokioHost = process.env.PINOKIO_HOST || "127.0.0.1";
const pinokioPort = Number(process.env.PINOKIO_PORT || 42000);
const tailscaleBin = process.env.TAILSCALE_BIN || "tailscale";
const tailscaleHostname = String(process.env.TAILSCALE_HOSTNAME || "").replace(/\.$/, "");
const portOffset = Number(process.env.APP_HTTPS_PORT_OFFSET || 10000);
const stateHome = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
const stateFile = process.env.STATE_FILE || path.join(stateHome, "tailscale2pinokio", "state.json");
const pollMs = Number(process.env.POLL_MS || 5000);
const offlineThreshold = Number(process.env.OFFLINE_THRESHOLD || 6);

function validateConfiguration() {
  const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  if (!tailscaleHostname) {
    throw new Error("TAILSCALE_HOSTNAME is required; copy .env.sample to .env");
  }
  if (!hostnamePattern.test(tailscaleHostname)) {
    throw new Error("TAILSCALE_HOSTNAME must be a DNS hostname without a scheme, port, or path");
  }
  const ports = { GATEWAY_PORT: listenPort, GATEWAY_PUBLIC_PORT: publicPort, PINOKIO_PORT: pinokioPort };
  for (const [name, value] of Object.entries(ports)) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`${name} must be an integer from 1 to 65535`);
    }
  }
  if (!Number.isInteger(portOffset) || portOffset < 1) {
    throw new Error("APP_HTTPS_PORT_OFFSET must be a positive integer");
  }
  if (!Number.isInteger(pollMs) || pollMs < 1000) {
    throw new Error("POLL_MS must be an integer of at least 1000");
  }
  if (!Number.isInteger(offlineThreshold) || offlineThreshold < 1) {
    throw new Error("OFFLINE_THRESHOLD must be a positive integer");
  }
}

const runtime = {
  hostname: "",
  apps: new Map(),
  verifiedPorts: new Set(),
  lastSync: null,
  lastError: null,
  syncing: false,
};

function runTailscale(args) {
  return execFileAsync(tailscaleBin, args, { timeout: 15000, maxBuffer: 1024 * 1024 });
}

function extractApp(app, hostname) {
  if (!app || !app.ready || app.state !== "online") return null;
  const entry = (app.external_ready_urls || []).find((item) => item.interface === "tailscale0")
    || (app.external_ready_urls || [])[0];
  if (!entry || !entry.url) return null;

  let targetPort;
  try {
    targetPort = Number(new URL(entry.url).port);
  } catch (_) {
    return null;
  }
  let localPort;
  try {
    localPort = Number(new URL(app.ready_url).port);
  } catch (_) {
    localPort = null;
  }
  const httpsPort = targetPort + portOffset;
  if (!Number.isInteger(targetPort) || targetPort < 1 || httpsPort > 65535 || httpsPort === publicPort) {
    return null;
  }
  return {
    appId: app.app_id,
    title: app.title || app.app_id,
    targetPort,
    sourcePorts: [...new Set([localPort, targetPort].filter(Number.isInteger))],
    httpsPort,
    url: `https://${hostname}:${httpsPort}/`,
    misses: 0,
  };
}

function publicState() {
  return {
    hostname: runtime.hostname,
    lastSync: runtime.lastSync,
    error: runtime.lastError,
    apps: [...runtime.apps.values()]
      .filter((app) => app.misses === 0)
      .sort((a, b) => a.title.localeCompare(b.title))
      .map(({ appId, title, sourcePorts, targetPort, httpsPort, url }) => ({
        appId,
        title,
        sourcePorts: sourcePorts || [targetPort],
        httpsPort,
        url,
      })),
  };
}

function saveState() {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const owned = [...runtime.apps.values()].map(({ appId, title, targetPort, sourcePorts, httpsPort, url, misses }) => ({
    appId, title, targetPort, sourcePorts, httpsPort, url, misses,
  }));
  fs.writeFileSync(stateFile, `${JSON.stringify({ owned }, null, 2)}\n`);
}

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    for (const app of saved.owned || []) {
      if (Number.isInteger(app.httpsPort) && app.httpsPort !== publicPort) {
        runtime.apps.set(app.httpsPort, { ...app, misses: 0 });
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Unable to read state:", error.message);
  }
}

async function ensureServe(httpsPort, targetPort) {
  await runTailscale([
    "serve", "--bg", "--https", String(httpsPort),
    `http://127.0.0.1:${targetPort}`,
  ]);
}

async function disableServe(httpsPort) {
  await runTailscale(["serve", `--https=${httpsPort}`, "off"]);
}

async function fetchApps() {
  const response = await fetch(`http://${pinokioHost}:${pinokioPort}/apps/search?q=&mode=broad&limit=1000`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Pinokio returned HTTP ${response.status}`);
  const payload = await response.json();
  return Array.isArray(payload.apps) ? payload.apps : [];
}

async function sync() {
  if (runtime.syncing) return;
  runtime.syncing = true;
  try {
    if (!runtime.hostname) runtime.hostname = tailscaleHostname;
    if (!runtime.hostname) throw new Error("TAILSCALE_HOSTNAME is required; copy .env.sample to .env");

    const discovered = new Map();
    for (const app of await fetchApps()) {
      const item = extractApp(app, runtime.hostname);
      if (item) discovered.set(item.httpsPort, item);
    }

    for (const [httpsPort, item] of discovered) {
      const existing = runtime.apps.get(httpsPort);
      if (!existing || existing.targetPort !== item.targetPort || !runtime.verifiedPorts.has(httpsPort)) {
        await ensureServe(httpsPort, item.targetPort);
        runtime.verifiedPorts.add(httpsPort);
      }
      runtime.apps.set(httpsPort, item);
    }

    for (const [httpsPort, existing] of [...runtime.apps]) {
      if (discovered.has(httpsPort)) continue;
      existing.misses = (existing.misses || 0) + 1;
      if (existing.misses >= offlineThreshold) {
        await disableServe(httpsPort);
        runtime.verifiedPorts.delete(httpsPort);
        runtime.apps.delete(httpsPort);
      }
    }

    runtime.lastSync = new Date().toISOString();
    runtime.lastError = null;
    saveState();
  } catch (error) {
    runtime.lastError = error.message;
    console.error("Sync failed:", error.message);
  } finally {
    runtime.syncing = false;
  }
}

function mapLocalhostUrl(rawUrl, apps) {
  const targetPrefix = typeof rawUrl === "string" && rawUrl.startsWith("@") ? "@" : "";
  let source;
  try {
    source = new URL(targetPrefix ? rawUrl.slice(1) : rawUrl, "https://gateway.invalid");
  } catch (_) {
    return null;
  }
  const hostname = source.hostname.toLowerCase();
  let match;
  if (hostname.endsWith(".localhost")) {
    match = [...apps]
      .sort((a, b) => b.appId.length - a.appId.length)
      .find((app) => {
        const appId = String(app.appId || "").toLowerCase();
        return appId && (hostname === appId || hostname.startsWith(`${appId}.`));
      });
  } else if (["127.0.0.1", "localhost", "::1"].includes(hostname)) {
    const sourcePort = Number(source.port);
    match = apps.find((app) => (app.sourcePorts || []).includes(sourcePort));
  }
  if (!match) return null;

  const target = new URL(match.url);
  target.pathname = source.pathname;
  target.search = source.search;
  target.hash = source.hash;
  return `${targetPrefix}${target.toString()}`;
}

function createRedirectorBody(initialApps) {
  const serializedApps = JSON.stringify(initialApps).replace(/</g, "\\u003c");
  return `
<script id="tailpin-script">
(() => {
  if (window.__tailpinRedirectorInstalled) return;
  window.__tailpinRedirectorInstalled = true;
  const watchedDocuments = new WeakSet();
  const watchedDocumentList = new Set();
  let apps = ${serializedApps};

  ${mapLocalhostUrl.toString()}

  function mapValue(value) {
    if (typeof value !== 'string') return value;
    return mapLocalhostUrl(value, apps) || value;
  }

  const nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    const attribute = String(name).toLowerCase();
    if (['src', 'href', 'target', 'data-src', 'data-url', 'data-target-full'].includes(attribute)) {
      value = mapValue(value);
    }
    return nativeSetAttribute.call(this, name, value);
  };

  function patchUrlProperty(prototype, property) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    if (!descriptor || !descriptor.get || !descriptor.set) return;
    Object.defineProperty(prototype, property, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get: descriptor.get,
      set(value) { descriptor.set.call(this, mapValue(value)); },
    });
  }

  patchUrlProperty(HTMLIFrameElement.prototype, 'src');
  patchUrlProperty(HTMLAnchorElement.prototype, 'href');
  patchUrlProperty(HTMLAnchorElement.prototype, 'target');

  const nativeOpen = window.open;
  window.open = function(url, ...args) {
    return nativeOpen.call(this, mapValue(url), ...args);
  };

  function rewriteAttribute(element, name) {
    const raw = element.getAttribute(name);
    if (!raw) return false;
    const mapped = mapLocalhostUrl(raw, apps);
    if (!mapped || raw === mapped) return false;
    element.setAttribute(name, mapped);
    return true;
  }

  function rewriteFrame(frame) {
    rewriteAttribute(frame, 'src');
    if (!frame.__tailpinLoadWatch) {
      frame.__tailpinLoadWatch = true;
      frame.addEventListener('load', () => {
        try { watchDocument(frame.contentDocument); } catch (_) {}
      });
    }
    try { watchDocument(frame.contentDocument); } catch (_) {}
  }

  function rewriteElement(element) {
    if (!element || element.nodeType !== 1) return;
    if (element.tagName === 'IFRAME') rewriteFrame(element);
    if (element.tagName === 'A') {
      rewriteAttribute(element, 'href');
      rewriteAttribute(element, 'target');
    }
    rewriteAttribute(element, 'data-src');
    rewriteAttribute(element, 'data-url');
    rewriteAttribute(element, 'data-target-full');
  }

  function scanDocument(doc) {
    if (!doc) return;
    doc.querySelectorAll('iframe,a[href],[data-src],[data-url],[data-target-full]').forEach(rewriteElement);
  }

  function watchDocument(doc) {
    if (!doc || watchedDocuments.has(doc)) return;
    watchedDocuments.add(doc);
    watchedDocumentList.add(doc);
    scanDocument(doc);
    const rewriteClickedTarget = (event) => {
      const target = event.target && event.target.closest
        ? event.target.closest('a[href],[data-src],[data-url],[data-target-full]')
        : null;
      rewriteElement(target);
    };
    doc.addEventListener('pointerdown', rewriteClickedTarget, true);
    doc.addEventListener('click', rewriteClickedTarget, true);
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === 'attributes') rewriteElement(change.target);
        for (const node of change.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          rewriteElement(node);
          node.querySelectorAll?.('iframe,a[href],[data-src],[data-url],[data-target-full]').forEach(rewriteElement);
        }
      }
    });
    observer.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'href', 'target', 'data-src', 'data-url', 'data-target-full'],
    });
  }

  function scanAllDocuments() {
    for (const doc of [...watchedDocumentList]) {
      try {
        if (!doc.documentElement) watchedDocumentList.delete(doc);
        else scanDocument(doc);
      } catch (_) {
        watchedDocumentList.delete(doc);
      }
    }
  }

  async function refreshTailpin() {
    try {
      const response = await fetch('/__tailpin/status', { cache: 'no-store' });
      const data = await response.json();
      apps = Array.isArray(data.apps) ? data.apps : [];
      scanAllDocuments();
    } catch (error) {
      console.debug('[Tailpin] HTTPS mapping unavailable:', error.message);
    }
  }

  watchDocument(document);
  scanAllDocuments();
  refreshTailpin();
  setInterval(refreshTailpin, 3000);
  setInterval(scanAllDocuments, 2000);
})();
</script>`;
}

function injectRedirector(html, apps = []) {
  if (html.includes('id="tailpin-script"')) return html;
  const redirectorBody = createRedirectorBody(apps);
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/(<head[^>]*>)/i, `$1${redirectorBody}`);
  }
  return `${redirectorBody}${html}`;
}

function shouldInjectRedirector(method, requestUrl, contentType) {
  try {
    new URL(requestUrl, "http://gateway.invalid");
  } catch (_) {
    return false;
  }
  return method === "GET" && contentType.toLowerCase().includes("text/html");
}

function proxyRequest(request, response) {
  const headers = { ...request.headers, "accept-encoding": "identity", "x-forwarded-proto": "https" };
  const upstream = http.request({
    host: pinokioHost,
    port: pinokioPort,
    method: request.method,
    path: request.url,
    headers,
  }, (upstreamResponse) => {
    const contentType = String(upstreamResponse.headers["content-type"] || "");
    const inject = shouldInjectRedirector(request.method, request.url, contentType);
    if (!inject) {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
      return;
    }
    const chunks = [];
    upstreamResponse.on("data", (chunk) => chunks.push(chunk));
    upstreamResponse.on("end", () => {
      const body = Buffer.from(injectRedirector(
        Buffer.concat(chunks).toString("utf8"),
        publicState().apps,
      ));
      const outputHeaders = { ...upstreamResponse.headers, "content-length": body.length };
      delete outputHeaders.etag;
      delete outputHeaders["content-encoding"];
      response.writeHead(upstreamResponse.statusCode || 200, outputHeaders);
      response.end(body);
    });
  });
  upstream.on("error", (error) => {
    if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    response.end(`Pinokio unavailable: ${error.message}`);
  });
  request.pipe(upstream);
}

function createServer() {
  const server = http.createServer((request, response) => {
    if (request.url === "/__tailpin/status") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(publicState()));
      return;
    }
    if (request.url === "/__tailpin/health") {
      response.writeHead(runtime.lastError ? 503 : 200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: !runtime.lastError }));
      return;
    }
    proxyRequest(request, response);
  });

  server.on("upgrade", (request, socket, head) => {
    const upstream = net.connect(pinokioPort, pinokioHost, () => {
      const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  return server;
}

async function main() {
  validateConfiguration();
  loadState();
  const server = createServer();
  server.listen(listenPort, listenHost, async () => {
    console.log(`Gateway listening on http://${listenHost}:${listenPort}`);
    try {
      await ensureServe(publicPort, listenPort);
      console.log(`Tailscale HTTPS configured on port ${publicPort}`);
    } catch (error) {
      runtime.lastError = error.message;
      console.error("Unable to configure gateway HTTPS:", error.message);
    }
    await sync();
    setInterval(sync, pollMs).unref();
  });
}

async function cleanup() {
  loadState();
  for (const httpsPort of runtime.apps.keys()) {
    await disableServe(httpsPort);
    console.log(`Disabled Tailscale HTTPS port ${httpsPort}`);
  }
  await disableServe(publicPort);
  console.log(`Disabled gateway HTTPS port ${publicPort}`);
}

if (require.main === module) {
  const action = process.argv[2] === "cleanup" ? cleanup : main;
  action().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { extractApp, injectRedirector, mapLocalhostUrl, shouldInjectRedirector };
