// Topic catalog — source of truth (synced into `topic` by the catalog-sync job).
// Fields → topics → concepts. Concepts are prompt hints and spaced-repetition tags.

export interface TopicDef {
  slug: string;
  name: string;
  concepts: string[];
  weight?: number;
}
export interface Field {
  slug: string;
  name: string;
  emoji: string;
  topics: TopicDef[];
}

export const CATALOG: Field[] = [
  {
    slug: "qa",
    name: "Testing & QA",
    emoji: "🧪",
    topics: [
      { slug: "test-design", name: "Test Design Techniques", weight: 2, concepts: [
        "boundary value analysis", "equivalence partitioning", "decision tables",
        "state transition testing", "pairwise testing", "error guessing", "exploratory testing charters",
      ] },
      { slug: "bug-reporting", name: "Bug Reporting & Triage", concepts: [
        "severity vs priority", "minimal reproduction steps", "expected vs actual",
        "bug lifecycle", "regression identification", "root cause notes",
      ] },
      { slug: "test-strategy", name: "Test Strategy & Planning", concepts: [
        "test pyramid", "risk-based testing", "entry and exit criteria", "test coverage types",
        "shift-left testing", "test estimation",
      ] },
      { slug: "api-testing", name: "API Testing", weight: 1.5, concepts: [
        "HTTP status codes", "idempotency", "contract testing", "authentication tokens",
        "pagination edge cases", "schema validation", "rate limiting",
      ] },
      { slug: "performance-testing", name: "Performance Testing", concepts: [
        "load vs stress vs soak", "percentile latency", "throughput", "think time",
        "bottleneck analysis", "baseline comparison",
      ] },
    ],
  },
  {
    slug: "automation",
    name: "Test Automation",
    emoji: "🤖",
    topics: [
      { slug: "ui-automation", name: "UI Automation (Playwright/Selenium)", weight: 2, concepts: [
        "stable locators", "auto-waiting", "page object model", "flaky test causes",
        "test isolation", "screenshots and traces", "parallel execution",
      ] },
      { slug: "automation-frameworks", name: "Framework Design", concepts: [
        "fixtures", "test data builders", "configuration per environment", "reporting",
        "retry policies", "dependency injection in tests",
      ] },
      { slug: "mocking", name: "Mocks, Stubs & Fakes", concepts: [
        "mock vs stub vs fake", "network interception", "test doubles at boundaries",
        "over-mocking smells", "contract drift",
      ] },
      { slug: "mobile-testing", name: "Mobile Testing", concepts: [
        "emulators vs real devices", "Appium basics", "gestures", "app permissions",
        "network conditions", "device fragmentation",
      ] },
    ],
  },
  {
    slug: "devops",
    name: "DevOps & Cloud",
    emoji: "⚙️",
    topics: [
      { slug: "ci-cd", name: "CI/CD Pipelines", weight: 1.5, concepts: [
        "pipeline stages", "build artifacts", "caching", "quality gates",
        "blue-green deploys", "canary releases", "rollback",
      ] },
      { slug: "docker", name: "Docker & Containers", concepts: [
        "images vs containers", "layers and caching", "volumes", "networking",
        "multi-stage builds", "health checks",
      ] },
      { slug: "git", name: "Git Workflows", concepts: [
        "branching strategies", "rebase vs merge", "pull requests", "resolving conflicts",
        "bisect", "tags and releases",
      ] },
      { slug: "observability", name: "Monitoring & Observability", concepts: [
        "logs metrics traces", "SLIs and SLOs", "alert fatigue", "dashboards",
        "structured logging", "error budgets",
      ] },
    ],
  },
  {
    slug: "python",
    name: "Python",
    emoji: "🐍",
    topics: [
      { slug: "python-basics", name: "Python Fundamentals", concepts: [
        "mutable vs immutable", "list comprehensions", "truthiness", "slicing",
        "dict methods", "f-strings", "exceptions",
      ] },
      { slug: "python-testing", name: "pytest", weight: 1.5, concepts: [
        "fixtures", "parametrize", "assert introspection", "markers", "monkeypatch",
        "conftest.py", "tmp_path",
      ] },
      { slug: "python-advanced", name: "Python Deeper", concepts: [
        "generators", "decorators", "context managers", "default argument pitfalls",
        "closures", "async await basics",
      ] },
    ],
  },
  {
    slug: "javascript",
    name: "JavaScript / TypeScript",
    emoji: "🟨",
    topics: [
      { slug: "js-basics", name: "JavaScript Essentials", concepts: [
        "let const var", "equality == vs ===", "truthy falsy", "array methods",
        "closures", "this binding", "destructuring",
      ] },
      { slug: "js-async", name: "Async JavaScript", concepts: [
        "promises", "async await", "event loop", "Promise.all vs allSettled",
        "error handling in async", "timers",
      ] },
      { slug: "typescript", name: "TypeScript", concepts: [
        "type inference", "union types", "narrowing", "generics", "interfaces vs types",
        "strict null checks",
      ] },
    ],
  },
  {
    slug: "ai",
    name: "AI & LLMs",
    emoji: "🧠",
    topics: [
      { slug: "llm-basics", name: "How LLMs Work", weight: 1.5, concepts: [
        "tokens", "context window", "temperature", "hallucination", "embeddings",
        "fine-tuning vs prompting",
      ] },
      { slug: "prompting", name: "Prompt Engineering", concepts: [
        "few-shot examples", "structured output", "system prompts", "chain of thought",
        "prompt injection", "evaluation of outputs",
      ] },
      { slug: "ai-agents", name: "AI Agents & Tools", concepts: [
        "tool calling", "agent loops", "retrieval augmented generation", "guardrails",
        "evals for agents", "cost and latency trade-offs",
      ] },
      { slug: "testing-ai", name: "Testing AI Systems", concepts: [
        "non-determinism", "golden datasets", "LLM-as-judge", "regression evals",
        "bias checks", "safety testing",
      ] },
    ],
  },
  {
    slug: "data",
    name: "Data & SQL",
    emoji: "🗄️",
    topics: [
      { slug: "sql-basics", name: "SQL Fundamentals", weight: 1.5, concepts: [
        "SELECT WHERE ORDER BY", "joins", "GROUP BY and HAVING", "NULL handling",
        "subqueries", "aggregate functions",
      ] },
      { slug: "databases", name: "Database Concepts", concepts: [
        "indexes", "transactions and ACID", "normalization", "isolation levels",
        "deadlocks", "migrations",
      ] },
      { slug: "data-testing", name: "Data Quality Testing", concepts: [
        "data validation rules", "referential integrity", "test data management",
        "anonymization", "ETL testing",
      ] },
    ],
  },
  {
    slug: "cs",
    name: "CS Fundamentals",
    emoji: "💻",
    topics: [
      { slug: "data-structures", name: "Data Structures", concepts: [
        "arrays vs linked lists", "hash tables", "stacks and queues", "trees", "heaps",
        "graphs",
      ] },
      { slug: "algorithms", name: "Algorithms & Big-O", concepts: [
        "Big-O notation", "binary search", "sorting trade-offs", "recursion",
        "two pointers", "dynamic programming basics",
      ] },
      { slug: "networking", name: "Networking Basics", concepts: [
        "DNS", "TCP vs UDP", "HTTP request lifecycle", "TLS", "cookies and sessions",
        "latency vs bandwidth",
      ] },
      { slug: "os-concepts", name: "Operating Systems", concepts: [
        "processes vs threads", "memory and the stack", "file descriptors",
        "race conditions", "environment variables", "signals",
      ] },
    ],
  },
  {
    slug: "security",
    name: "Security",
    emoji: "🔐",
    topics: [
      { slug: "web-security", name: "Web Security (OWASP)", weight: 1.5, concepts: [
        "SQL injection", "XSS", "CSRF", "broken access control", "security headers",
        "input validation",
      ] },
      { slug: "auth", name: "Authentication & Authorization", concepts: [
        "sessions vs tokens", "OAuth flows", "JWT pitfalls", "password hashing", "MFA",
        "least privilege",
      ] },
      { slug: "secrets", name: "Secrets & Supply Chain", concepts: [
        "secret scanning", "key rotation", "environment secrets", "dependency pinning",
        "SBOM", "signed releases",
      ] },
    ],
  },
  {
    slug: "career",
    name: "Tech Career & Interviews",
    emoji: "🚀",
    topics: [
      { slug: "sdet-interviews", name: "SDET Interview Prep", weight: 1.5, concepts: [
        "testing a login page", "test a vending machine", "explain flaky tests",
        "automation ROI", "STAR answers", "debugging walk-through",
      ] },
      { slug: "communication", name: "Engineering Communication", concepts: [
        "writing a clear bug report", "status updates", "giving review feedback",
        "estimating", "saying no with options",
      ] },
      { slug: "growth", name: "Career Growth", concepts: [
        "T-shaped skills", "portfolio projects", "learning in public", "mentorship",
        "promotion evidence",
      ] },
    ],
  },
];
