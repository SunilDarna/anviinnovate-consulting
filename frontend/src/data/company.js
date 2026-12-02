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
    label: "Products",
    cols: [
      { h: "Protect your business", items: [
        { href: "/check", t: "Free Exposure Check", d: "See what attackers see — graded in 15 seconds" },
        { href: "/business-shield#watch", t: "Watch", d: "Daily domain & email-spoofing monitoring" },
        { href: "/business-shield#pay-verify", t: "Pay Verify", d: "Stop boss & bank-change scams before payment" },
        { href: "/business-shield", t: "Business Shield", d: "Watch + Pay Verify in one plan" },
      ]},
      { h: "Buy", items: [
        { href: "/pricing", t: "Plans & pricing", d: "From ₹999/month, 14-day free trial" },
        { href: "/pricing#fixpacks", t: "Fix packs", d: "DMARC, website shield, M365/Google hardening" },
        { href: "/app/", t: "Sign in to the app" },
      ]},
    ],
    feature: { href: "/check", k: "Free", t: "Check your domain now", d: "Email spoofing, lookalike domains, exposed services." },
  },
  {
    label: "AI Assurance",
    cols: [
      { h: "Fixed-price services", items: [
        { href: "/ai-assurance#value-audit", t: "AI Value Audit", d: "Which AI projects to scale, fix or stop" },
        { href: "/ai-assurance#readiness", t: "Data & RAG readiness", d: "Sources, permissions, quality" },
        { href: "/ai-assurance#quality", t: "Quality & evaluation", d: "Tests that catch hallucinations before users do" },
        { href: "/ai-assurance#cost", t: "Cost & quality audit", d: "Lower LLM bills, measured" },
      ]},
      { h: "Security & compliance", items: [
        { href: "/ai-assurance#security", t: "AI security exposure scan", d: "Prompt injection, agents, MCP" },
        { href: "/ai-assurance#compliance", t: "CERT-In / DPDP evidence pack", d: "For your empanelled auditor" },
        { href: "/ai-assurance#retainer", t: "Managed AI Assurance", d: "Monthly retainer" },
      ]},
    ],
    feature: { href: "https://security.anviinnovate.com/guides/cert-in-ai-audit-agentic-controls/", k: "Guide", t: "CERT-In AI audit checklist for agents & MCP", d: "What §9.7 asks for and the evidence auditors expect." },
  },
  {
    label: "Services",
    cols: [
      { h: "Engineering", items: [
        { href: "/clients", t: "Forward Deployed AI Engineers", d: "AI-native engineers embedded in your team" },
        { href: "/services/hire-train-deploy", t: "Engagement models", d: "Contract, C2H, hire-train-deploy" },
        { href: "/commercials", t: "Commercials", d: "How engagements are priced" },
      ]},
      { h: "Partners", items: [
        { href: "/business-shield#partners", t: "CA & IT partner programme", d: "Protect your clients, earn recurring share" },
        { href: "/partners", t: "Engineering partner network" },
        { href: "/commitments", t: "Our commitments" },
      ]},
    ],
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
        { href: "/vendor", t: "Vendor onboarding" },
        { href: "/contact", t: "Contact" },
      ]},
    ],
  },
];
