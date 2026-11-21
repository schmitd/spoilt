import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchImageDataUrl } from "./memory-service";

vi.mock("wxt/browser", () => ({ browser: {} }));
vi.mock("../platform/storage", () => ({ loadSettings: vi.fn(), updateStatus: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe("image transport", () => {
  it.each(["http://images.example.test/a.png", "http://127.0.0.1/a.png",
    "https://name:pass@images.example.test/a.png", "file:///image.png"])("does not fetch %s", async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(fetchImageDataUrl(url)).rejects.toThrow(/require HTTPS/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves local data input without a network request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const dataUrl = "data:image/png;base64,AA==";
    await expect(fetchImageDataUrl(dataUrl)).resolves.toMatchObject({ dataUrl, contentType: "image/png" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("makes direct HTTPS requests without credentials or referrers, and refuses redirection", async () => {
    const url = "https://images.example.test/a.png";
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("fetch rejected a redirect"))
      .mockResolvedValueOnce(new Response(new Uint8Array([0]), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchImageDataUrl(url)).rejects.toThrow(/redirect/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    }));
    await expect(fetchImageDataUrl(url)).resolves.toMatchObject({ dataUrl: "data:image/png;base64,AA==" });
  });
});
