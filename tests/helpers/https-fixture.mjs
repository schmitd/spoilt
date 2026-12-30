// This publicly committed key and cert are only for the synthetic local test
// server. Never use them on a real server or add either to a system trust store.
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";

const cert = readFileSync(new URL("../fixtures/localhost-insecure-test-only.cert.pem", import.meta.url));
const key = readFileSync(new URL("../fixtures/localhost-insecure-test-only.key.pem", import.meta.url));
const spki = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
const pin = createHash("sha256").update(spki).digest("base64");

// To be used only by a fresh test profile. The pin allows this specific test
// certificate, not arbitrary TLS errors. The normal Chromium sandbox remains on.
export const fixtureTlsArg = `--ignore-certificate-errors-spki-list=${pin}`;
export const createHttpsFixture = (handler) => createServer({ cert, key }, handler);
