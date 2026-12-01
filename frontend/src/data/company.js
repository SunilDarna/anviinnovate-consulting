// Company contact details — single source for header, footer, contact hub,
// security.txt-style pages. Leave a value null to hide it everywhere.
export const company = {
  name: "Anvi Innovate",
  email: "hello@anviinnovate.com",
  securityEmail: "hello@anviinnovate.com", // TODO: create security@anviinnovate.com in Zoho and switch
  phone: null,                              // e.g. "+91 90000 00000" — hidden until set
  office: "SSV's Emperia, Miyapur, Hyderabad 500090, Telangana, India",
  registration: "Udyam-registered MSME, India",
  replySla: "1 business day",
  incidentSla: "same business day",
};

// Primary navigation (mega menus). Used by Base.astro for desktop + mobile.
export const menus = [
  {
    label: "Platform",
    cols: [
      { h: "AegisGate", items: [
        { href: "/platform", t: "Platform overview", d: "Runtime trust layer for LLMs, agents and MCP" },
        { href: "/platform#architecture", t: "Architecture", d: "Drop-in proxy or sidecar, inside your VPC" },
        { href: "/platform#pricing", t: "Editions & pricing", d: "Self-hosted from $149" },
        { href: "/#sandbox", t: "Live sandbox", d: "Run an attack payload in your browser" },
      ]},
      { h: "Modules", items: [
        { href: "/platform#kya", t: "KYA agent identity", d: "Signed mandates per agent" },
        { href: "/platform#firewall", t: "Action & taint firewall", d: "Deterministic tool-call policy" },
        { href: "/platform#vault", t: "Sidecar & PII vault", d: "Reversible secret and PII masking" },
        { href: "/platform#recorder", t: "Flight recorder", d: "Hash-chained audit evidence" },
        { href: "/platform#mcp", t: "MCP schema pinning", d: "Stop tool poisoning and drift" },
      ]},
    ],
    feature: { href: "/#sandbox", k: "Try it now", t: "Watch AegisGate block a prompt injection", d: "Five preset attacks, no sign-up." },
  },
  {
    label: "Solutions",
    cols: [
      { h: "By risk", items: [
        { href: "/solutions#prompt-injection", t: "Prompt injection & jailbreaks" },
        { href: "/solutions#data-leakage", t: "Secrets & PII leakage" },
        { href: "/solutions#agent-actions", t: "Unsafe agent actions" },
        { href: "/solutions#mcp", t: "MCP tool poisoning" },
        { href: "/solutions#token-spend", t: "Runaway token spend" },
      ]},
      { h: "By requirement", items: [
        { href: "/solutions#audit", t: "AI audit evidence" },
        { href: "/solutions#compliance", t: "EU AI Act readiness" },
        { href: "/solutions#compliance", t: "ISO/IEC 42001 alignment" },
        { href: "/solutions#compliance", t: "India DPDP Act" },
      ]},
    ],
    feature: { href: "/solutions", k: "Solutions", t: "Map each AI risk to a control", d: "What fails, how AegisGate stops it, what evidence you keep." },
  },
  {
    label: "Services",
    cols: [
      { h: "Engineering", items: [
        { href: "/clients", t: "Forward Deployed AI Engineers", d: "AI-native engineers embedded in your team" },
        { href: "/services#deployment", t: "AegisGate deployment", d: "Hardening, policy design, rollout" },
        { href: "/services/hire-train-deploy", t: "Engagement models", d: "Contract, C2H, hire-train-deploy" },
      ]},
      { h: "Commercial", items: [
        { href: "/services#automation", t: "Automation & tools", d: "Demo engine, n8n packs, custom builds" },
        { href: "/commercials", t: "Commercials", d: "How engagements are priced" },
        { href: "/commitments", t: "Our commitments" },
      ]},
    ],
    feature: { href: "/clients", k: "Hiring?", t: "Request AI engineers", d: "Shortlist in one business day. You interview everyone." },
  },
  {
    label: "Resources",
    cols: [
      { h: "Learn", items: [
        { href: "https://security.anviinnovate.com", t: "Security Hub", d: "Free labs, guides, videos & decks" },
        { href: "https://security.anviinnovate.com/guides/cert-in-ai-audit-agentic-controls/", t: "CERT-In AI audit checklist" },
        { href: "/#sandbox", t: "Live sandbox" },
        { href: "/faq", t: "FAQ" },
        { href: "/platform#compare", t: "AegisGate vs. enterprise suites" },
      ]},
      { h: "Trust", items: [
        { href: "/trust", t: "Trust Center", d: "Data handling, architecture, frameworks" },
        { href: "/security", t: "Security & disclosure", d: "Report a vulnerability" },
        { href: "/privacy", t: "Privacy policy" },
      ]},
    ],
  },
  {
    label: "Company",
    cols: [
      { h: "Anvi Innovate", items: [
        { href: "/about", t: "About us" },
        { href: "/partners", t: "Partners" },
        { href: "/vendor", t: "Vendor onboarding" },
        { href: "/contact", t: "Contact" },
      ]},
    ],
  },
];
