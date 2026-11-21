import { RECENT_NEWS_RELEASE_ENABLED } from "../core/release-features";
import { browser } from "wxt/browser";
import {
  buildGoogleNewsRssUrl,
  buildRuleSearchQuery,
  DEFAULT_MEMORY,
  extractRssItems,
  mergeMemory,
  normalizeMemory,
  summarizeMemory,
} from "../core/memory";
import { MEMORY_KEY } from "../core/status";
import { activeCriteriaRules, ruleCriteriaKey } from "../core/rule-criteria";
import type { MemoryRuleRun, MemorySummary, SpoilerMemory } from "../core/types";
import { loadSettings, updateStatus } from "../platform/storage";

const FETCH_TIMEOUT_MS = 12_000;
const MAX_IMAGE_BYTES = 1_500_000;

export async function loadMemory(): Promise<SpoilerMemory> {
  if (!RECENT_NEWS_RELEASE_ENABLED) return { ...DEFAULT_MEMORY, enabled: false };
  const result = await browser.storage.local.get(MEMORY_KEY);
  return normalizeMemory(result[MEMORY_KEY] as Partial<SpoilerMemory> | undefined);
}

export async function refreshSpoilerMemory(reason: "manual" | "alarm"): Promise<MemorySummary> {
  if (!RECENT_NEWS_RELEASE_ENABLED) return summarizeMemory({ ...DEFAULT_MEMORY, enabled: false });
  const settings = await loadSettings();
  if (!settings.memoryEnabled) return summarizeMemory({ ...await loadMemory(), enabled: false });
  const current = await loadMemory();
  const discoveredAt = new Date().toISOString();
  const entries = [];
  const imageExamples = [];
  const ruleRuns: Record<string, MemoryRuleRun> = {};
  const errors: string[] = [];
  const rebuildRules = new Set<string>();

  for (const rule of activeCriteriaRules(settings.rules)) {
    const query = buildRuleSearchQuery(rule);
    if (!query) continue;
    try {
      const response = await fetchWithTimeout(buildGoogleNewsRssUrl(rule), { credentials: "omit", cache: "no-store", redirect: "error" });
      if (!response.ok) throw new Error(`Public search returned ${response.status}.`);
      const extracted = extractRssItems(await response.text(), rule, discoveredAt);
      const criteriaKey = ruleCriteriaKey(rule);
      // A successful criteria-specific search can replace legacy/stale results.
      // Until that succeeds, preserve the stored history without trusting it.
      if (current.ruleRuns[rule.id]?.criteriaKey !== criteriaKey) rebuildRules.add(rule.id);
      entries.push(...extracted.entries);
      imageExamples.push(...extracted.imageExamples);
      ruleRuns[rule.id] = {
        criteriaKey,
        at: discoveredAt,
        reason,
        query,
        resultCount: extracted.entries.length,
        imageExampleCount: extracted.imageExamples.length,
      };
    } catch (error) {
      errors.push(`${rule.name}: ${formatError(error)}`);
    }
  }

  const refreshedCurrent = { ...current,
    entries: current.entries.filter((entry) => !rebuildRules.has(entry.ruleId)),
    imageExamples: current.imageExamples.filter((image) => !rebuildRules.has(image.ruleId)),
  };
  const merged = mergeMemory(refreshedCurrent, {
    enabled: true,
    entries,
    imageExamples,
    ruleRuns,
    lastUpdatedAt: discoveredAt,
    lastError: errors.join("; "),
  }, {
    maxEntriesPerRule: settings.memoryMaxEntriesPerRule,
    maxImageExamplesPerRule: settings.memoryMaxImageExamplesPerRule,
  });
  await browser.storage.local.set({ [MEMORY_KEY]: merged });
  const summary = summarizeMemory(merged);
  await updateStatus({ memory: summary });
  return summary;
}

export async function clearMemory(): Promise<void> {
  await browser.storage.local.set({ [MEMORY_KEY]: DEFAULT_MEMORY });
  await updateStatus({ memory: summarizeMemory(DEFAULT_MEMORY) });
}

export async function fetchImageDataUrl(url: string): Promise<{ dataUrl: string; contentType: string; bytes: number }> {
  if (/^data:/i.test(url)) return { dataUrl: url, contentType: parseDataUrlType(url), bytes: Math.ceil(url.length * .75) };
  const source = new URL(url);
  if (source.protocol !== "https:" || source.username || source.password) throw new Error("Remote images require HTTPS without embedded credentials.");
  const response = await fetchWithTimeout(source.href, { credentials: "omit", cache: "force-cache", redirect: "error", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error(`Image request returned ${response.status}.`);
  const contentType = response.headers.get("content-type") || "image/png";
  if (!contentType.startsWith("image/")) throw new Error("The address did not return an image.");
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_IMAGE_BYTES) throw new Error("The image is too large for on-device analysis.");
  return { dataUrl: `data:${contentType};base64,${arrayBufferToBase64(buffer)}`, contentType, bytes: buffer.byteLength };
}

async function fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function parseDataUrlType(url: string): string {
  return url.match(/^data:([^;,]+)/i)?.[1] ?? "image/png";
}

function formatError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
