// Who the learner is at work — drives the daily news (not the topics they study).

export interface Profession { slug: string; name: string; field: string }
export interface Industry { slug: string; name: string }

export const PROFESSIONS: Profession[] = [
  { slug: "qa-engineer", name: "QA / Test Engineer", field: "qa" },
  { slug: "sdet", name: "SDET / Automation Engineer", field: "automation" },
  { slug: "backend", name: "Backend Developer", field: "backend" },
  { slug: "frontend", name: "Frontend Developer", field: "frontend" },
  { slug: "fullstack", name: "Full-stack Developer", field: "javascript" },
  { slug: "mobile", name: "Mobile Developer", field: "mobile" },
  { slug: "java-dev", name: "Java Developer", field: "java" },
  { slug: "python-dev", name: "Python Developer", field: "python" },
  { slug: "devops", name: "DevOps / SRE", field: "devops" },
  { slug: "cloud", name: "Cloud Engineer", field: "cloud" },
  { slug: "data", name: "Data Engineer / Analyst", field: "data" },
  { slug: "ml-ai", name: "ML / AI Engineer", field: "ai" },
  { slug: "security", name: "Security Engineer", field: "security" },
  { slug: "architect", name: "Tech Lead / Architect", field: "system-design" },
  { slug: "product", name: "Product Manager / Scrum Master", field: "product" },
  { slug: "designer", name: "UI/UX Designer", field: "design" },
  { slug: "student", name: "Student / Career switcher", field: "career" },
];

export const INDUSTRIES: Industry[] = [
  { slug: "fintech", name: "Fintech & Banking" },
  { slug: "ecommerce", name: "E-commerce & Retail" },
  { slug: "healthcare", name: "Healthcare" },
  { slug: "telecom", name: "Telecom" },
  { slug: "saas", name: "SaaS / B2B Software" },
  { slug: "gaming", name: "Gaming" },
  { slug: "logistics", name: "Logistics & Travel" },
  { slug: "edtech", name: "Education" },
  { slug: "media", name: "Media & Entertainment" },
  { slug: "government", name: "Government & Public sector" },
  { slug: "automotive", name: "Automotive & IoT" },
  { slug: "outsourcing", name: "IT Services & Outsourcing" },
];

/** News for an industry is stored under this pseudo-field. */
export const industryField = (slug: string) => `ind-${slug}`;
export const professionField = (slug: string | null | undefined) => PROFESSIONS.find((p) => p.slug === slug)?.field ?? null;
export function newsLabel(field: string): string {
  if (field.startsWith("ind-")) {
    const i = INDUSTRIES.find((x) => industryField(x.slug) === field);
    return i ? `tech professionals working in the ${i.name} industry` : field;
  }
  return field;
}
