# Release Checklist

## Automated Gate

Run:

```bash
npm ci
npm run test:release
```

The release gate checks TypeScript, unit and component behavior, a production WXT build, the unpacked extension in Chromium, semantic native-fixture preflight without model execution, dependency advisories, and the final Chrome zip.

## Manual Browser Checks

1. Load `.output/chrome-mv3` in the oldest supported Chrome version.
2. Confirm the toolbar icon and popup render at 100% and 200% scaling.
3. Open settings from the popup and confirm it opens in a full tab.
4. Test keyboard-only rule editing, save, undo, reset, and advanced controls.
5. Test whiteout and marker concealment on text, linked images, dynamically inserted content, and a page with restrictive styles.
6. Confirm disabling protection removes existing concealment immediately.
7. Confirm the extension remains useful when the on-device Prompt API is unavailable.
8. From the toolbar, choose **Check this page** on a controlled page. Confirm the count, pause, resume and check the alert on a restricted tab.
9. Confirm news controls are absent and no Google News lookups or refresh alarms occur, including with legacy settings.

## Chrome Web Store

Use the [submission worksheet](STORE.md) for listing copy, permission and data-use
disclosures, reviewer instructions and publication receipts. Complete the separate
[native acceptance](NATIVE-ACCEPTANCE.md); deterministic browser tests do not prove
the installed profile's native model works.

- Verify the exact inner extension ZIP against its CI receipt before upload. Keep automatic publication off for review-only submission.
- Use the 128px icon from `public/icon/`.
- Use only the [verified direct-protection screenshot](store-assets/README.md). The historical settings screenshot shows retired controls.
- Before submission, open the public policy URL without signing in. Verify it matches the exact candidate’s `PRIVACY.md`, including news, prefetch, image retrieval and retention.
- Explain `<all_urls>` as necessary to protect visited pages, retrieve selected HTTPS images for local analysis and support opt-in same-origin HTTPS link prefetching.
- Disclose that Google News lookups are paused for both new and existing profiles. Historical local references are ignored.
- Complete the store data-use disclosure consistently with `PRIVACY.md`.
- Verify the listing does not imply Chrome's on-device Prompt API is available on every device.

## Versioning

Keep the version in `package.json` and `wxt.config.ts` aligned. Re-run the full release gate after any version or manifest change.
