#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHttpsFixture, fixtureTlsArg } from "./helpers/https-fixture.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import net from "node:net";
import sharp from "sharp";
import { chromium } from "@playwright/test";
import { openMockNativeEngine } from "./helpers/mock-native-engine.mjs";

const root = resolve(import.meta.dirname, "..");
const extensionPath = process.env.SPOILT_EXTENSION_PATH ? resolve(process.env.SPOILT_EXTENSION_PATH) : resolve(root, ".output/chrome-mv3");
const artifactDir = resolve(root, ".artifacts/release");
const fixturePort = await freePort();
const prefetchRequests = new Map();
const fixtureServer = createFixtureServer(root);
await new Promise((resolveReady) => fixtureServer.listen(fixturePort, "127.0.0.1", resolveReady));
await mkdir(artifactDir, { recursive: true });

const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  headless: true,
  chromiumSandbox: true,
  args: [
    fixtureTlsArg,
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
  ],
});

try {
  let [worker] = context.serviceWorkers();
  if (!worker) {
    // Chromium may delay loading unpacked extensions until a tab is opened.
    const startup = await context.newPage();
    await startup.goto("chrome://extensions");
    await waitFor(() => context.serviceWorkers().length > 0, 30000, "Extension service worker did not start");
    [worker] = context.serviceWorkers();
    await startup.close();
  }
  const extensionId = new URL(worker.url()).host;

  console.log("verify native analysis onboarding and internal boundary");
  await verifyNativeOnboarding(context, extensionId, worker);
  console.log("verify compact setup migration, minimize and reopen");
  await verifyCompactSetup(context, extensionId, worker);
  console.log("verify global AI lease");
  await verifyAiLease(context, extensionId, worker);
  console.log("verify recoverable model creation failure");
  await verifyRecoverableModelFailure(await context.newPage(), fixturePort, worker, extensionId);
  console.log("verify options");
  await verifyOptions(await context.newPage(), extensionId);
  console.log("verify popup");
  await verifyPopup(await context.newPage(), extensionId);
  console.log("verify content script");
  await verifyContentScript(await context.newPage(), fixturePort, worker);

  console.log("verify link prefetch and navigation cache reuse");
  await verifyLinkPrefetch(await context.newPage(), fixturePort, worker);

  console.log("verify direct keyword preparation and dynamic updates");
  await verifyPreparedKeywords(await context.newPage(), fixturePort, worker);
  console.log("verify prepared results in a new tab with CDN images");
  await verifyPreparedKeywords(await context.newPage(), fixturePort, worker, true);
  console.log("verify prepared AI results before first visible frame");
  await verifyPreparedAnalysis(await context.newPage(), fixturePort, worker, extensionId);
  console.log("verify canvas vision pixels through the native bridge");
  await verifyCanvasVision(await context.newPage(), fixturePort, worker, extensionId);

  console.log("verify popup scan, pause, resume, unsupported tab and legacy news setting");
  await verifyPopupScan(context, extensionId, worker);

  console.log("verify plot keyword precision in a changing feed");
  await verifyPlotKeywords(context, worker);

  console.log("verify rendered text masks with inherited fill, stroke and forced colors");
  await verifyTextPaint(context, worker);

  console.log(`extension-smoke.mjs passed (${extensionId})`);
  console.log(`screenshots: ${artifactDir}`);
} finally {
  await context.close();
  fixtureServer.close();
}

async function verifyNativeOnboarding(context, extensionId, worker) {
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": { enabled: true, useLocalAI: true,
      useVision: false, memoryEnabled: false, prefetchLinks: false } });
  });
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.getByText("Protection details", { exact: true }).click();
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Prepare on-device analysis", exact: true }).click();
  const engine = await opened;
  await engine.waitForURL(`chrome-extension://${extensionId}/analysis.html`);
  await engine.locator('[data-native-host="connected"]').waitFor();
  assert(await engine.getByText(/several gigabytes/).isVisible(), "Download disclosure is missing");
  assert(await engine.getByText(/Keep this Spoilt window open/).first().isVisible(), "Analysis-window lifecycle is missing");
  const ownWindow = await engine.evaluate(() => chrome.windows.getCurrent());
  assert.equal(ownWindow.type, "popup", "Prepare did not create a dedicated compact browser window");
  assert.equal(await engine.locator("#minimize-after-setup").isChecked(), false, "Minimize must be an explicit choice");
  // Opening the page only checks capabilities; this test never consents to a download.
  const count = context.pages().length;
  await popup.getByRole("button", { name: "Prepare on-device analysis", exact: true }).click();
  await popup.waitForTimeout(200);
  assert.equal(context.pages().length, count, "Repeated Prepare created a duplicate inference tab");
  const denied = await popup.evaluate(() => chrome.runtime.sendMessage({ scope: "spoilt-native",
    type: "classify", requestId: crypto.randomUUID(), input: { kind: "text", texts: ["Untrusted UI requester"] } }));
  assert.deepEqual(denied, { ok: false, reason: "invalid" }, "Extension UI was granted a page classification endpoint");
  const forgedHostRejected = await popup.evaluate(() => new Promise(resolve => {
    const port = chrome.runtime.connect({ name: "spoilt-native-host" });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; resolve(true); });
    setTimeout(() => resolve(false), 1000);
  }));
  assert.equal(forgedHostRejected, true, "A popup impersonated the inference document");
  await engine.close();
  await popup.close();
}

async function verifyCompactSetup(context, extensionId, worker) {
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": { enabled: true, useLocalAI: false,
      useVision: false, memoryEnabled: false, prefetchLinks: false } });
  });
  // Upgrade from an ordinary legacy analysis tab while retaining its live host.
  const engine = await openMockNativeEngine(context, extensionId);
  await engine.waitForFunction(() => document.querySelector("#prepare-text").disabled);
  const legacyWindow = await engine.evaluate(() => chrome.windows.getCurrent());
  assert.equal(legacyWindow.type, "normal");
  assert.equal(await engine.locator("#minimize-after-setup").isDisabled(), true);
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": { enabled: true, useLocalAI: true,
      useVision: true, memoryEnabled: false, prefetchLinks: false } });
  });
  await engine.waitForFunction(() => !document.querySelector("#prepare-text").disabled
    && !document.querySelector("#prepare-image").disabled);
  assert.equal(await engine.evaluate(() => globalThis.__modelCreates), 0, "Eligibility refresh created a model");
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.getByText("Protection details", { exact: true }).click();
  await popup.getByRole("button", { name: "Prepare on-device analysis", exact: true }).click();
  await waitFor(async () => (await engine.evaluate(() => chrome.windows.getCurrent())).type === "popup", 5000, "Legacy analysis tab was not moved into its own window");
  await engine.waitForFunction(() => !document.querySelector("#minimize-after-setup").disabled);
  const owned = await engine.evaluate(() => chrome.windows.getCurrent());
  assert.notEqual(owned.id, legacyWindow.id);
  await engine.locator("#minimize-after-setup").check();
  await engine.locator("#prepare-text").click();
  await engine.getByText(/Ready: a local readiness prompt succeeded/).waitFor();
  await waitFor(async () => (await worker.evaluate(id => chrome.windows.get(id), owned.id)).state === "minimized", 5000, "Successful opted-in setup did not minimize its own window");
  assert.notEqual((await worker.evaluate(id => chrome.windows.get(id), legacyWindow.id)).state, "minimized", "Setup minimized the user's normal browsing window");
  const pageCount = context.pages().length;
  await popup.getByRole("button", { name: "Prepare on-device analysis", exact: true }).click();
  await waitFor(async () => (await worker.evaluate(id => chrome.windows.get(id), owned.id)).state === "normal", 5000, "Explicit Prepare did not restore its own window");
  assert.equal(context.pages().length, pageCount, "Reopen duplicated the inference host");
  await engine.evaluate(() => { LanguageModel.create = async () => { throw new DOMException("Model is temporarily unavailable", "InvalidStateError"); }; });
  await engine.locator("#prepare-text").click();
  await engine.getByText(/Preparation could not be verified/).waitFor();
  assert.equal((await worker.evaluate(id => chrome.windows.get(id), owned.id)).state, "normal", "Failed setup minimized its window");
  await engine.close();
  await popup.close();
}

async function verifyCanvasVision(page, port, worker, extensionId) {
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": { enabled: true, memoryEnabled: false,
      prefetchLinks: false, useLocalAI: true, useVision: true, scanText: false, scanImages: true,
      rules: [{ id: "canvas", name: "Canvas boundary", description: "Synthetic canvas image", keywords: ["nonmatchingplaceholder"], enabled: true }] } });
  });
  const engine = await openMockNativeEngine(page.context(), extensionId);
  await page.bringToFront();
  await page.goto(`https://127.0.0.1:${port}/canvas/source`);
  await page.waitForSelector(".spoilt-image-shell #vision-canvas", { state: "attached" });
  const inputs = await engine.evaluate(() => globalThis.__modelImageInputs);
  assert.equal(inputs.length, 1, "Canvas did not reach the native extension document exactly once");
  assert.equal(inputs[0].type, "image/jpeg");
  assert(inputs[0].bytes > 0 && inputs[0].bytes <= 1_500_000, "Canvas exceeded the image-byte bound");
  assert.equal(inputs[0].width, 1024); assert.equal(inputs[0].height, 64);
  assert(inputs[0].pixel[0] > 240 && inputs[0].pixel[1] < 20 && inputs[0].pixel[2] < 20,
    "Bridge serialization changed the synthetic red canvas pixels");
  await engine.close();
  await page.close();
}

async function verifyPreparedKeywords(page, port, worker, newTab = false) {
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": {
      enabled: true, prefetchLinks: true, useLocalAI: false, useVision: false,
      scanText: true, scanImages: true, memoryEnabled: false,
      rules: [{ id: "restricted", name: "Restricted topic", description: "", keywords: ["exampleterm"], enabled: true }],
    } });
  });
  await page.context().addInitScript(() => {
    if (location.pathname !== "/keyword/target") return;
    window.__keywordFrames = [];
    const check = () => {
      const h = document.querySelector("article h1");
      if (h) {
        const image = document.querySelector("picture img");
        window.__keywordFrames.push({ visible: getComputedStyle(document.documentElement).opacity !== "0", masked: !!h.querySelector(".spoilt-redacted-text"), imageSafe: !!image?.closest(".spoilt-image-shell") && getComputedStyle(image).visibility === "hidden" });
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  await page.goto(`https://127.0.0.1:${port}/keyword/source`);
  await page.waitForTimeout(500);
  const link = page.locator(newTab ? "#target-new" : "#target");
  await link.hover();
  await waitFor(async () => worker.evaluate(async () => {
    const entries = await chrome.storage.session.get(null);
    return Object.entries(entries).some(([key, value]) => key.startsWith("spoilt.prefetch.") && value?.matches?.some((item) => item.text === "exampleterm article headline" && item.ai === false));
  }), 10000, "Keyword decision was not prepared");
  const opened = newTab ? page.context().waitForEvent("page") : null;
  await link.click();
  const destination = opened ? await opened : page;
  await destination.waitForURL(`https://127.0.0.1:${port}/keyword/target`);
  await destination.waitForSelector("article h1 .spoilt-redacted-text");
  await destination.waitForSelector("picture img", { state: "attached" });
  await destination.waitForTimeout(200);
  const frames = await destination.evaluate(() => window.__keywordFrames);
  assert(frames.some((frame) => frame.visible));
  assert(frames.every((frame) => !frame.visible || (frame.masked && frame.imageSafe)), `Keyword appeared in visible frame: ${JSON.stringify(frames)}`);
  // Repeated unrelated DOM activity must not indefinitely postpone redaction.
  await destination.evaluate(() => {
    window.__noise = setInterval(() => document.querySelector("#noise").append(document.createElement("i")), 25);
    const p = document.createElement("p"); p.id = "dynamic-match"; p.textContent = "exampleterm dynamically added";
    document.querySelector("article").append(p);
  });
  await destination.waitForSelector("#dynamic-match .spoilt-redacted-text", { timeout: 1500 });
  await destination.evaluate(() => clearInterval(window.__noise));
  await destination.evaluate(() => {
    const image = document.createElement("img"); image.id = "late-image";
    image.alt = "exampleterm late image"; image.src = "/keyword/late-image.svg";
    document.querySelector("article").append(image);
  });
  await destination.waitForSelector(".spoilt-image-shell #late-image", { state: "attached", timeout: 2000 });
  if (destination !== page) await destination.close();
  await page.close();
}

async function verifyPreparedAnalysis(page, port, worker, extensionId) {
  const spoiler = "The captain quietly survives the battle";
  await worker.evaluate(async () => {
    await chrome.storage.sync.set({ "spoilt.settings": {
      enabled: true, prefetchLinks: false, useLocalAI: false, useVision: true,
      scanText: true, scanImages: true, memoryEnabled: false,
      rules: [{ id: "story", name: "Story events", description: "Story outcomes", keywords: ["unmatchedkeyword"], enabled: true }],
    } });
  });
  await page.addInitScript(() => {
    if (!location.pathname.startsWith("/prepared/target")) return;
    window.__spoiltFrames = [];
    const check = () => {
      const headline = document.querySelector("h1");
      if (headline) {
        const rootOpacity = getComputedStyle(document.documentElement).opacity;
        const span = headline.querySelector(".spoilt-redacted-text");
        const image = document.querySelector("img");
        window.__spoiltFrames.push({ visible: rootOpacity !== "0", redacted: !!span && getComputedStyle(span).color === "rgba(0, 0, 0, 0)",
          imageSafe: !image || (!!image.closest(".spoilt-image-shell") && getComputedStyle(image).visibility === "hidden") });
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  const engine = await openMockNativeEngine(page.context(), extensionId, { rule: "Story events" });
  await page.bringToFront();
  await page.goto(`https://127.0.0.1:${port}/prepared/source`);
  await worker.evaluate(async () => {
    const data = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({ "spoilt.settings": { ...data["spoilt.settings"], prefetchLinks: true, useLocalAI: true } });
  });
  await page.waitForTimeout(500);
  await page.locator("#target").hover();
  try { await waitFor(async () => worker.evaluate(async (text) => {
    const entries = await chrome.storage.session.get(null);
    return Object.entries(entries).some(([key, value]) => key.startsWith("spoilt.prefetch.") && value?.matches?.some((item) => item.text === text) && value?.images?.length === 1);
  }, spoiler), 15000, "AI decision for the prefetched page was not saved"); } catch (error) {
    console.log("prefetch diagnostics", await worker.evaluate(async () => ({ session: await chrome.storage.session.get(null), local: await chrome.storage.local.get("spoilt.status") })));
    throw error;
  }
  await worker.evaluate(async () => {
    const entries = await chrome.storage.session.get(null);
    for (const [key, value] of Object.entries(entries)) if (key.startsWith("spoilt.prefetch.") && value?.url?.endsWith("/prepared/target")) {
      await chrome.storage.session.set({ [key.replace("spoilt.prefetch.", "spoilt.page.")]: {
        ...value, kind: "live", signature: "outdated rule context", createdAt: Date.now(),
      } });
    }
  });
  assert((await engine.evaluate(() => globalThis.__modelCalls)) > 0, "The extension document did not run pre-analysis");
  // Remove the inference host before navigation: the destination must use cache.
  await engine.close();
  await page.locator("#target").click();
  await page.waitForURL(`https://127.0.0.1:${port}/prepared/target`);
  await page.waitForSelector("h1 .spoilt-redacted-text");
  await page.waitForSelector(".spoilt-image-shell img", { state: "attached" });
  await page.waitForTimeout(200);
  const frames = await page.evaluate(() => window.__spoiltFrames);
  assert(frames.some((frame) => frame.visible), "The destination eventually becomes visible");
  assert(frames.every((frame) => !frame.visible || (frame.redacted && frame.imageSafe)), `Spoiler appeared in a visible frame: ${JSON.stringify(frames)}`);
  assert.equal(await page.locator("h1 .spoilt-redacted-text").textContent(), spoiler);
  // No content world has a model mock and the inference document is closed.
  // The destination's observed masking must come from prepared decisions.
  await page.close();
}

async function verifyLinkPrefetch(page, port, worker) {
  const setPrefetch = (enabled, protection = true) => worker.evaluate(async ({ enabled, protection }) => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({ "spoilt.settings": {
      ...result["spoilt.settings"], enabled: protection, prefetchLinks: enabled,
      useLocalAI: false, memoryEnabled: false,
    } });
  }, { enabled, protection });
  await setPrefetch(false);
  await page.goto(`https://127.0.0.1:${port}/prefetch/source`);
  await page.waitForTimeout(300);
  await page.locator("#article").hover();
  await page.waitForTimeout(250);
  assert.equal(prefetchRequests.get("/prefetch/article") || 0, 0, "Opt-out must not fetch");
  await setPrefetch(true);
  await page.waitForTimeout(300);
  await page.mouse.move(600, 400);
  await page.locator("#article").hover();
  await page.mouse.move(600, 400);
  await page.waitForTimeout(200);
  assert.equal(prefetchRequests.get("/prefetch/article") || 0, 0, "Brief hover must not fetch");
  const fetched = page.waitForResponse((response) => response.url().endsWith("/prefetch/article"));
  await page.locator("#article").hover();
  await (await fetched).finished();
  assert.equal(prefetchRequests.get("/prefetch/article"), 1);
  await page.mouse.move(600, 400);
  await page.locator("#article").hover();
  await page.waitForTimeout(250);
  assert.equal(prefetchRequests.get("/prefetch/article"), 1, "Repeated hover is deduplicated");
  await page.locator("#unsafe").hover();
  await page.waitForTimeout(250);
  assert.equal(prefetchRequests.get("/prefetch/logout") || 0, 0);
  // Focus on a dynamically inserted link is also an intent signal.
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.id = "dynamic"; a.href = "/prefetch/keyboard"; a.textContent = "Keyboard article";
    document.body.append(a);
  });
  const keyboardFetch = page.waitForResponse((response) => response.url().endsWith("/prefetch/keyboard"));
  await page.locator("#dynamic").focus();
  await (await keyboardFetch).finished();
  await setPrefetch(true, false);
  await page.waitForTimeout(300);
  await page.locator("#disabled").hover();
  await page.waitForTimeout(250);
  assert.equal(prefetchRequests.get("/prefetch/disabled") || 0, 0, "Disabling protection stops prefetch");
  await page.locator("#article").click();
  await page.waitForURL(`https://127.0.0.1:${port}/prefetch/article`);
  assert.equal(await page.locator("h1").textContent(), "Prefetched article");
  assert.equal(prefetchRequests.get("/prefetch/article"), 1, "Navigation must reuse cached HTML without a second server request");
  await setPrefetch(true);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    for (let i = 0; i < 10; i++) {
      const a = document.createElement("a");
      a.id = `budget-${i}`; a.href = `/prefetch/budget-${i}`; a.textContent = `Page ${i}`;
      document.body.append(a);
    }
  });
  for (let i = 0; i < 10; i++) {
    await page.locator(`#budget-${i}`).focus();
    await page.waitForTimeout(200);
  }
  const budgetRequests = [...prefetchRequests].filter(([url]) => url.startsWith("/prefetch/budget-"));
  assert.equal(budgetRequests.length, 8, "Speculation is limited to eight requests per document");
  await page.close();
}

async function verifyRecoverableModelFailure(page, fixturePort, worker, extensionId) {
  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": {
        ...result["spoilt.settings"],
        enabled: false,
        useLocalAI: true,
        useVision: false,
      },
    });
  });

  let engine = await openMockNativeEngine(page.context(), extensionId, { failCreate: true });
  await page.bringToFront();
  await page.goto(`https://127.0.0.1:${fixturePort}/tests/test-page.html`);

  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": { ...result["spoilt.settings"], enabled: true },
    });
  });
  await waitFor(async () => worker.evaluate(async () => {
    const status = (await chrome.storage.local.get("spoilt.status"))["spoilt.status"];
    return status?.aiText === "fallback" && status?.lastError === "";
  }), 5000, "The model creation failure did not fall back cleanly.");
  assert((await engine.evaluate(() => globalThis.__modelCreates)) >= 2, "Expected a bounded native creation retry in extension context");
  await engine.close();
  engine = await openMockNativeEngine(page.context(), extensionId);
  await page.bringToFront();
  await waitFor(async () => (await engine.evaluate(() => globalThis.__modelCalls)) > 0
    && await worker.evaluate(async () => (await chrome.storage.local.get("spoilt.status"))["spoilt.status"]?.aiText === "available"),
  5000, "On-device analysis did not retry the static page after model setup, without a reload.");

  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": { ...result["spoilt.settings"], useVision: true },
    });
  });
  await engine.close();
  await page.close();
}

async function verifyAiLease(context, extensionId, worker) {
  const firstPage = await context.newPage();
  const secondPage = await context.newPage();
  await Promise.all([
    firstPage.goto(`chrome-extension://${extensionId}/popup.html`),
    secondPage.goto(`chrome-extension://${extensionId}/popup.html`),
  ]);

  const first = await firstPage.evaluate(() => chrome.runtime.sendMessage({
    scope: "spoilt",
    type: "acquireAiLease",
    requestId: "browser-lease-1",
    kind: "text",
  }));
  assert.equal(first.ok, true);
  assert(first.leaseId);

  const secondPromise = secondPage.evaluate(() => chrome.runtime.sendMessage({
    scope: "spoilt",
    type: "acquireAiLease",
    requestId: "browser-lease-2",
    kind: "image",
  }));
  const grantedEarly = await Promise.race([
    secondPromise.then(() => true),
    new Promise((resolveWait) => setTimeout(() => resolveWait(false), 250)),
  ]);
  assert.equal(grantedEarly, false, "The background granted two model leases concurrently.");

  await firstPage.evaluate((leaseId) => chrome.runtime.sendMessage({
    scope: "spoilt",
    type: "releaseAiLease",
    leaseId,
  }), first.leaseId);
  const second = await secondPromise;
  assert.equal(second.ok, true);
  assert(second.leaseId);
  await secondPage.evaluate((leaseId) => chrome.runtime.sendMessage({
    scope: "spoilt",
    type: "releaseAiLease",
    leaseId,
  }), second.leaseId);

  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      "spoilt.status": {
        lastError: "InvalidStateError: The device is unable to create a session to run the model.",
      },
    });
  });
  await firstPage.reload();
  await firstPage.locator(".popup:not(.popup--loading)").waitFor();
  assert.equal(await firstPage.getByText(/unable to create a session/i).count(), 0);
  const storedError = await worker.evaluate(async () => (
    (await chrome.storage.local.get("spoilt.status"))["spoilt.status"]?.lastError
  ));
  assert.equal(storedError, "", "Transient model creation errors remained in extension storage.");

  await firstPage.close();
  await secondPage.close();
}

async function verifyOptions(page, extensionId) {
  const errors = collectErrors(page);
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByRole("heading", { name: "Choose what reaches you" }).waitFor();
  assert.equal(await page.locator(".settings-section").count(), 5);
  await page.getByRole("button", { name: "Save boundaries" }).waitFor();
  await page.getByRole("radio", { name: "Marker" }).waitFor();
  await page.getByRole("radio", { name: "Whiteout tape" }).waitFor();
  assert.equal(await hasHorizontalOverflow(page), false);
  await capture(page, resolve(artifactDir, "options.png"));

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await hasHorizontalOverflow(page), false);
  await capture(page, resolve(artifactDir, "options-mobile.png"));
  const keywordInput = page.getByRole("textbox", { name: "Immediate keywords" });
  await keywordInput.fill("smoke-keyword");
  await keywordInput.press(",");
  await page.getByText("smoke-keyword", { exact: true }).waitFor();
  await capture(page, resolve(artifactDir, "keywords-mobile.png"));
  assert.deepEqual(errors, []);
  await page.close();
}

async function verifyPopup(page, extensionId) {
  const errors = collectErrors(page);
  await page.setViewportSize({ width: 380, height: 720 });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.locator(".popup:not(.popup--loading)").waitFor();
  await page.getByText(/Your boundaries are/).waitFor();
  assert.equal(await page.getByText("Reveal this page").count(), 0);
  assert.equal(await page.locator("details").evaluate((element) => element.open), false);
  assert.equal(await hasHorizontalOverflow(page), false);
  await capture(page, resolve(artifactDir, "popup.png"));
  assert.deepEqual(errors, []);
  await page.close();
}

// Keep the fixture active while exercising the packaged popup document. This
// uses real tabs.query/sendMessage without simulating a toolbar permission grant.
async function verifyPopupScan(context, extensionId, worker) {
  await worker.evaluate(async () => {
    await chrome.alarms.create("spoilt.memory.refresh", { delayInMinutes: 60 });
    await chrome.storage.sync.set({ "spoilt.settings": {
      enabled: true, useLocalAI: false, scanImages: false, memoryEnabled: true,
      rules: [{ id: "manual", name: "Article", keywords: ["Open article"], description: "", enabled: true }],
    } });
    await chrome.storage.local.remove("spoilt.status");
  });
  await waitFor(() => worker.evaluate(async () => !await chrome.alarms.get("spoilt.memory.refresh")),
    5000, "Legacy news refresh alarm is still scheduled");

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.getByRole("heading", { name: "Protection is active" }).waitFor();
  assert.equal(await popup.getByText("Update recent knowledge").count(), 0);
  const fixture = await context.newPage();
  await fixture.goto(`https://127.0.0.1:${fixturePort}/keyword/source`);
  await fixture.bringToFront();
  const mask = fixture.locator("#target-new .spoilt-redacted-text");
  await mask.waitFor();
  assert.equal(await fixture.locator("#target .spoilt-redacted-text").count(), 0, "Label alone concealed safe text");

  // A Playwright pointer click would activate the popup's own tab.
  const scan = popup.getByRole("button", { name: "Check this page" });
  const toggle = popup.getByRole("checkbox");
  const click = async control => {
    await waitFor(() => control.isEnabled(), 5000, "Popup stayed busy");
    await control.evaluate(element => element.click());
  };
  await click(scan);
  await popup.getByRole("heading", { name: "1 item concealed on this page" }).waitFor({ timeout: 5000 });
  assert.equal(await popup.getByRole("alert").count(), 0);
  await click(toggle);
  await mask.waitFor({ state: "detached", timeout: 5000 });
  await click(toggle);
  await mask.waitFor({ timeout: 5000 });
  await waitFor(() => scan.isEnabled(), 5000, "Resume scan did not finish");
  assert.equal(await popup.getByRole("alert").count(), 0);

  // Independent links can share a feed wrapper after client-side navigation.
  await fixture.evaluate(() => {
    history.pushState({}, "", "/keyword/feed");
    document.body.innerHTML = '<div><a id="story" href="/one">Open <em>article</em> now</a><a id="safe" href="/two">Garden supplies</a></div>';
  });
  const story = fixture.locator("#story .spoilt-redacted-text");
  const safe = fixture.locator("#safe .spoilt-redacted-text");
  await waitFor(async () => await story.count() === 3, 5000, "Split headline was not fully concealed");
  assert.equal(await safe.count(), 0, "An unrelated link inherited a sibling's mask");
  await click(toggle);
  await waitFor(async () => await story.count() === 0, 5000, "Pausing left headline fragments hidden");
  await click(toggle);
  await waitFor(async () => await story.count() === 3, 5000, "Resuming lost the split headline");
  assert.equal(await safe.count(), 0, "Resuming masked an unrelated link");

  await fixture.goto("about:blank");
  await click(scan);
  await popup.getByRole("alert").waitFor({ timeout: 5000 });
  assert(await scan.isEnabled(), "Missing content script left the popup disabled");
  await fixture.close();
  await popup.close();
}

async function verifyPlotKeywords(context, worker) {
  await worker.evaluate(() => chrome.storage.sync.set({
    "spoilt.settings": { enabled: true, useLocalAI: false, scanImages: false },
  }));
  const page = await context.newPage();
  await page.goto(`https://127.0.0.1:${fixturePort}/keyword/source`);
  await page.evaluate(() => {
    history.pushState({}, "", "/keyword/film");
    document.body.innerHTML = `<div>
      <a href="/course">Film studies</a><a href="/list">Trending comedies</a>
      <a href="/crew">Skilled editors</a><a href="/season">A bleak winter</a>
      <a href="/plot">Who <em>dies</em> in the final act?</a></div>`;
  });
  const masks = page.locator("a .spoilt-redacted-text");
  await waitFor(async () => await page.locator('a[href="/plot"] .spoilt-redacted-text').count() === 3,
    5000, "The split plot headline was not fully concealed");
  assert.equal(await masks.count(), 3, "An ordinary headline inherited a plot mask");
  await page.locator('a[href="/list"]').evaluate(a => { a.textContent = "Trending: alternate endings"; });
  await page.locator('a[href="/list"] .spoilt-redacted-text').waitFor({ timeout: 5000 });
  assert.equal(await masks.count(), 4, "The updated feed lost a match or concealed unrelated text");
  await page.close();
}

// A transparent computed color alone does not prove that the browser hid the
// glyphs. Compare the interior contrast with a readable control on this page.
async function interiorContrast(locator) {
  const image = sharp(await locator.screenshot());
  const { width, height } = await image.metadata();
  const pixels = await image.extract({ left: 5, top: 5, width: width - 10, height: height - 10 })
    .removeAlpha().greyscale().raw().toBuffer();
  return Math.max(...pixels) - Math.min(...pixels);
}

async function verifyTextPaint(context, worker) {
  const page = await context.newPage();
  await page.goto(`https://127.0.0.1:${fixturePort}/keyword/source`);
  await page.evaluate(() => {
    document.body.innerHTML = `<main style="font:24px monospace">
      <p><span id="safe">Film studies</span></p>
      <p id="plot">Alternate endings</p>
    </main>`;
  });
  for (const style of ["whiteout", "marker"]) {
    await worker.evaluate(redactionStyle => chrome.storage.sync.set({
      "spoilt.settings": { enabled: true, useLocalAI: false, scanImages: false, redactionStyle },
    }), style);
    const mask = page.locator(`#plot .spoilt-redacted-text[data-spoilt-style="${style}"]`);
    await mask.waitFor({ timeout: 5000 });
    await page.locator("#plot").evaluate((p, ink) => {
      p.style.webkitTextFillColor = ink;
      p.style.webkitTextStroke = `1px ${ink}`;
    }, style === "whiteout" ? "black" : "white");
    for (const forcedColors of ["none", "active"]) {
      await page.emulateMedia({ forcedColors });
      assert(await interiorContrast(page.locator("#safe")) > 100, "Safe text lost contrast");
      assert(await interiorContrast(mask) < 50, `${style} exposed letters with forced colors ${forcedColors}`);
    }
  }
  await page.close();
}

async function verifyContentScript(page, fixturePort, worker) {
  const errors = collectErrors(page);
  await page.goto(`https://127.0.0.1:${fixturePort}/tests/test-page.html`);
  try {
    await waitForPage(page, () => document.querySelectorAll(".spoilt-redacted-text").length >= 2, 10_000);
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      body: document.body.innerText,
      masks: document.querySelectorAll(".spoilt-redacted-text").length,
      hasRuntime: typeof chrome?.runtime?.id === "string",
    }));
    throw new Error(`Content script did not conceal the fixture.\nErrors: ${errors.join(" | ")}\nDOM: ${JSON.stringify(diagnostic)}\n${error.message}`);
  }
  const result = await page.evaluate(() => ({
    textMasks: document.querySelectorAll(".spoilt-redacted-text").length,
    imageMasks: document.querySelectorAll(".spoilt-image-shell").length,
    styles: [...document.querySelectorAll(".spoilt-redacted-text")].map((element) => element.dataset.spoiltStyle),
    textColors: [...document.querySelectorAll(".spoilt-redacted-text")].map((element) => getComputedStyle(element).color),
  }));
  assert(result.textMasks >= 2, `Expected at least 2 text masks, got ${result.textMasks}`);
  assert(result.imageMasks >= 1, `Expected at least 1 image mask, got ${result.imageMasks}`);
  assert(result.styles.every((style) => style === "whiteout"), `Expected whiteout defaults, got ${result.styles.join(", ")}`);
  assert(result.textColors.every((color) => color === "rgba(0, 0, 0, 0)"), `Concealed text became visible: ${result.textColors.join(", ")}`);

  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": { ...result["spoilt.settings"], redactionStyle: "marker" },
    });
  });
  await waitForPage(page, () => (
    [...document.querySelectorAll(".spoilt-redacted-text")].length >= 2
    && [...document.querySelectorAll(".spoilt-redacted-text")].every((element) => element.dataset.spoiltStyle === "marker")
  ), 5000);

  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": { ...result["spoilt.settings"], enabled: false },
    });
  });
  await waitForPage(page, () => (
    document.querySelectorAll(".spoilt-redacted-text, .spoilt-image-shell").length === 0
  ), 5000);

  await worker.evaluate(async () => {
    const result = await chrome.storage.sync.get("spoilt.settings");
    await chrome.storage.sync.set({
      "spoilt.settings": { ...result["spoilt.settings"], enabled: true, redactionStyle: "whiteout" },
    });
  });
  await waitForPage(page, () => (
    [...document.querySelectorAll(".spoilt-redacted-text")].length >= 2
    && [...document.querySelectorAll(".spoilt-redacted-text")].every((element) => element.dataset.spoiltStyle === "whiteout")
  ), 5000);
  await capture(page, resolve(artifactDir, "redaction-fixture.png"));
  assert.deepEqual(errors, []);
  await page.close();
}

function collectErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function hasHorizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

async function capture(page, path) {
  const session = await page.context().newCDPSession(page);
  try {
    const result = await withTimeout(
      session.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }),
      1000,
      "Screenshot capture timed out",
    );
    await writeFile(path, Buffer.from(result.data, "base64"));
  } catch (error) {
    console.warn(`${error.message}; continuing without ${path}`);
  } finally {
    await session.detach();
  }
}

function withTimeout(promise, timeout, message) {
  let timeoutId;
  const timer = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeout);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(timeoutId));
}

function createFixtureServer(basePath) {
  return createHttpsFixture(async (request, response) => {
    try {
      const pathname = new URL(request.url || "/", "http://localhost").pathname;
      if (pathname === "/canvas/source") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end('<!doctype html><canvas id="vision-canvas" width="2048" height="128" style="width:256px;height:64px" aria-label="Synthetic picture"></canvas><script>const draw=document.querySelector("canvas").getContext("2d");draw.fillStyle="red";draw.fillRect(0,0,2048,128);</script>');
        return;
      }
      if (pathname === "/keyword/late-image.svg") {
        response.setHeader("Content-Type", "image/svg+xml");
        setTimeout(() => response.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="red"/></svg>'), 300);
        return;
      }
      if (pathname === "/keyword/topic-image.png") {
        response.setHeader("Content-Type", "image/png");
        response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC", "base64"));
        return;
      }
      if (pathname.startsWith("/keyword/")) {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Cache-Control", "private, max-age=600");
        response.end(pathname === "/keyword/source"
          ? '<!doctype html><a id="target" href="/keyword/target">Article</a><a id="target-new" href="/keyword/target" target="_blank" rel="noopener noreferrer">Open article in a new tab</a>'
          : `<!doctype html><nav>${Array.from({length: 100}, (_, i) => `<a>Menu entry ${i}</a>`).join("")}</nav><article><h1>exampleterm article headline</h1><picture><source srcset="https://localhost:${fixturePort}/keyword/topic-image.png?width=800 800w"><img src="https://localhost:${fixturePort}/keyword/topic-image.png?width=640" alt="exampleterm photo" width="64" height="64"></picture></article><div id="noise"></div>`);
        return;
      }
      if (pathname === "/prepared/image.png") {
        response.setHeader("Content-Type", "image/png");
        response.setHeader("Cache-Control", "private, max-age=600");
        response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC", "base64"));
        return;
      }
      if (pathname.startsWith("/prepared/")) {
        if (pathname === "/prepared/target") response.setHeader("Content-Security-Policy", "style-src 'none'");
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Cache-Control", "private, max-age=600");
        response.end(pathname === "/prepared/source"
          ? '<!doctype html><a id="target" href="/prepared/target">Read the story</a>'
          : '<!doctype html><h1>The captain quietly survives the battle</h1><img src="/prepared/image.png" alt="A scene" width="64" height="64">');
        return;
      }
      if (pathname.startsWith("/prefetch/")) {
        prefetchRequests.set(pathname, (prefetchRequests.get(pathname) || 0) + 1);
        response.setHeader("Content-Type", "text/html");
        response.setHeader("Cache-Control", "private, max-age=600");
        response.end(pathname === "/prefetch/source"
          ? '<!doctype html><a id="article" href="/prefetch/article">Article</a><br><a id="unsafe" href="/prefetch/logout">Logout</a><br><a id="disabled" href="/prefetch/disabled">Disabled article</a>'
          : '<!doctype html><h1>Prefetched article</h1>');
        return;
      }
      if (pathname === "/favicon.ico") {
        response.statusCode = 204;
        response.end();
        return;
      }
      const filePath = resolve(basePath, `.${pathname}`);
      if (!filePath.startsWith(basePath)) throw new Error("Invalid path");
      response.setHeader("Content-Type", contentType(filePath));
      response.end(await readFile(filePath));
    } catch {
      response.statusCode = 404;
      response.end("Not found");
    }
  });
}

async function waitForPage(page, predicate, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error("Timed out waiting for page condition.");
}

async function waitFor(predicate, timeout, message) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(message);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  server.close();
  return port;
}

function contentType(filePath) {
  switch (extname(filePath)) {
    case ".html": return "text/html; charset=utf-8";
    case ".js": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".png": return "image/png";
    default: return "application/octet-stream";
  }
}
