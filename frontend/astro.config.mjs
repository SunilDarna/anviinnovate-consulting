import { defineConfig } from "astro/config";
import react from "@astrojs/react";

// Static output — deployed to S3 + CloudFront.
// (sitemap is a static file in public/sitemap.xml — the integration chokes on redirect routes.)
export default defineConfig({
  output: "static",
  site: "https://anviinnovate.com",
  integrations: [react()],
  // Common URL variants -> canonical routes (generated as redirect pages).
  redirects: {
    "/register": "/contact",
    "/login": "/contact",
    "/app": "/",
    "/app/approve": "/",
    "/confirm": "/contact",
    "/check": "/ai-attack-monitor",
    "/business-shield": "/ai-attack-monitor",
    "/pricing": "/quote",
    "/monitor": "/ai-attack-monitor",
    "/hire": "/ai-assurance",
    "/candidates": "/ai-assurance",
    "/candidates/apply": "/ai-assurance",
    "/training": "/ai-assurance",
    "/clients": "/ai-assurance",
    "/services/hire-train-deploy": "/ai-assurance",
    "/commercials": "/quote",
    "/commitments": "/trust",
    "/partners": "/contact",
    "/vendor": "/contact",
    "/account": "/",
    "/ai-security": "/ai-assurance",
    "/platform": "/ai-assurance",
    "/solutions": "/ai-assurance",
    "/services": "/ai-assurance",
  },
});
