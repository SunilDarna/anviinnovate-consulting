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
    label: "AI Attack Monitor",
    cols: [
      { h: "Early access", items: [
        { href: "/ai-attack-monitor", t: "AI Attack Monitor", d: "Watches your chatbots, RAG and agents for attacks and data leaks" },
        { href: "/ai-attack-monitor#how", t: "How it plugs in", d: "Log reader or SDK — runs in your own cloud" },
        { href: "/ai-attack-monitor#evidence", t: "Audit evidence", d: "Logs and reports mapped to CERT-In and DPDP" },
        { href: "/ai-attack-monitor#early-access", t: "Early access programme" },
      ]},
      { h: "Start here", items: [
        { href: "/ai-assurance#security", t: "CERT-In AI audit readiness scan", d: "Find the holes first — available now" },
        { href: "/contact?topic=demo#form", t: "Book a demo", d: "20 minutes on your AI architecture" },
      ]},
    ],
    feature: { href: "/contact?topic=pilot#form", k: "Early access", t: "Request early access", d: "For companies with AI features live in production." },
  },
  {
    label: "AI Assurance",
    cols: [
      { h: "Security & compliance", items: [
        { href: "/ai-assurance#security", t: "CERT-In AI audit readiness scan", d: "Prompt injection, agents, MCP" },
        { href: "/ai-assurance#compliance", t: "AI-BOM & pre-audit evidence", d: "CERT-In, DPDP, ISO 42001" },
        { href: "/ai-assurance#retainer", t: "Managed AI Assurance", d: "Monthly re-tests and monitoring" },
      ]},
      { h: "Quality & value", items: [
        { href: "/ai-assurance#value-audit", t: "AI Value Audit", d: "Which AI projects to scale, fix or stop" },
        { href: "/ai-assurance#readiness", t: "Data & RAG readiness", d: "Sources, permissions, quality" },
        { href: "/ai-assurance#quality", t: "Quality & evaluation", d: "Tests that catch hallucinations before users do" },
        { href: "/ai-assurance#cost", t: "Cost & quality audit", d: "Lower LLM bills, measured" },
      ]},
    ],
    feature: { href: "https://security.anviinnovate.com/guides/cert-in-ai-audit-agentic-controls/", k: "Guide", t: "CERT-In AI audit checklist for agents & MCP", d: "What §9.7 asks for and the evidence auditors expect." },
  },
  {
    label: "Resources",
    cols: [
      { h: "Learn", items: [
        { href: "https://security.anviinnovate.com", t: "Security Hub", d: "Free labs, guides, videos & decks" },
        { href: "https://security.anviinnovate.com/guides/", t: "Guides" },
        { href: "/faq", t: "FAQ" },
      ]},
      { h: "Trust", items: [
        { href: "/trust", t: "Trust Center", d: "How we protect your data" },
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
        { href: "/contact", t: "Contact" },
      ]},
    ],
  },
];
