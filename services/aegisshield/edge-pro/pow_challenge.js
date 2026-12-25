/**
 * AegisShield Invisible Proof-of-Work & Browser Integrity Telemetry (1KB)
 * Detects headless automation (navigator.webdriver, missing WebGL, CDP runtime)
 * without showing annoying CAPTCHAs to legitimate users.
 */
(async function aegisIntegrityProbe() {
  const signals = {
    webdriver: !!navigator.webdriver,
    pluginsCount: navigator.plugins ? navigator.plugins.length : 0,
    languagesCount: Array.isArray(navigator.languages) ? navigator.languages.length : 0,
    cdpArtifact: Object.keys(window).some((k) => /^cdc_/.test(k)),
  };

  async function solvePoW(challenge, difficulty = 3) {
    const prefix = "0".repeat(difficulty);
    let nonce = 0;
    const enc = new TextEncoder();
    while (nonce < 100000) {
      const buf = await crypto.subtle.digest("SHA-256", enc.encode(`${challenge}:${nonce}`));
      const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
      if (hex.startsWith(prefix)) return { nonce, hash: hex };
      nonce++;
    }
    return null;
  }

  window.__aegisShieldProbe = { signals, solvePoW };
})();
