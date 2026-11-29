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
      { slug: "security-testing", name: "Security Testing for QA", concepts: [
        "testing input validation", "auth bypass checks", "OWASP ZAP basics", "session handling tests",
        "IDOR checks", "security bug severity",
      ] },
      { slug: "accessibility-testing", name: "Accessibility Testing", concepts: [
        "WCAG levels", "keyboard-only testing", "screen reader checks", "axe automated scans", "contrast checks",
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
      { slug: "kubernetes", name: "Kubernetes Basics", concepts: [
        "pods and deployments", "services", "config maps and secrets", "liveness and readiness probes",
        "rolling updates", "kubectl debugging",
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
    slug: "frontend",
    name: "Frontend & Web",
    emoji: "🎨",
    topics: [
      { slug: "html-css", name: "HTML & CSS Layout", concepts: [
        "semantic HTML", "flexbox", "CSS grid", "the box model", "responsive design", "specificity and the cascade",
      ] },
      { slug: "react", name: "React", weight: 1.5, concepts: [
        "components and props", "state and re-renders", "useEffect pitfalls", "keys in lists",
        "controlled inputs", "lifting state up", "memoization",
      ] },
      { slug: "web-accessibility", name: "Web Accessibility", concepts: [
        "alt text", "keyboard navigation", "ARIA roles", "color contrast", "focus management", "screen reader testing",
      ] },
      { slug: "web-performance", name: "Web Performance", concepts: [
        "Core Web Vitals", "lazy loading", "caching headers", "bundle size", "render-blocking resources", "image optimisation",
      ] },
    ],
  },
  {
    slug: "backend",
    name: "Backend & APIs",
    emoji: "🧩",
    topics: [
      { slug: "rest-design", name: "REST API Design", weight: 1.5, concepts: [
        "resource naming", "HTTP methods and safety", "status code choice", "versioning", "pagination", "error responses",
      ] },
      { slug: "caching", name: "Caching", concepts: [
        "cache-aside", "TTL and invalidation", "cache stampede", "CDN caching", "write-through vs write-back",
      ] },
      { slug: "messaging", name: "Queues & Events", concepts: [
        "message queues", "at-least-once delivery", "idempotent consumers", "dead-letter queues",
        "pub/sub", "ordering guarantees",
      ] },
      { slug: "graphql-grpc", name: "GraphQL & gRPC", concepts: [
        "GraphQL queries and mutations", "N+1 in resolvers", "schema-first design", "protobuf", "gRPC streaming",
      ] },
    ],
  },
  {
    slug: "java",
    name: "Java",
    emoji: "☕",
    topics: [
      { slug: "java-basics", name: "Java Fundamentals", weight: 1.5, concepts: [
        "classes and interfaces", "equals and hashCode", "collections", "exceptions", "generics", "immutability",
      ] },
      { slug: "java-testing", name: "JUnit & TestNG", concepts: [
        "JUnit 5 lifecycle", "assertions", "parameterized tests", "Mockito mocks", "TestNG groups", "test isolation",
      ] },
      { slug: "java-modern", name: "Modern Java", concepts: [
        "streams", "lambdas", "Optional", "records", "virtual threads", "switch expressions",
      ] },
    ],
  },
  {
    slug: "mobile",
    name: "Mobile Development",
    emoji: "📱",
    topics: [
      { slug: "android", name: "Android Basics", concepts: [
        "activity lifecycle", "Jetpack Compose", "permissions", "ViewModel", "Gradle builds",
      ] },
      { slug: "ios", name: "iOS Basics", concepts: [
        "SwiftUI views", "app lifecycle", "optionals in Swift", "TestFlight", "App Store review",
      ] },
      { slug: "cross-platform", name: "Flutter & React Native", concepts: [
        "widgets vs components", "hot reload", "native bridges", "platform differences", "state management",
      ] },
    ],
  },
  {
    slug: "cloud",
    name: "Cloud",
    emoji: "☁️",
    topics: [
      { slug: "cloud-basics", name: "Cloud Fundamentals", weight: 1.5, concepts: [
        "regions and availability zones", "IaaS vs PaaS vs SaaS", "shared responsibility", "autoscaling",
        "object storage", "pay-as-you-go cost traps",
      ] },
      { slug: "aws-core", name: "AWS Core Services", concepts: [
        "EC2 instances", "S3 buckets", "IAM roles and policies", "Lambda", "VPC basics", "CloudWatch",
      ] },
      { slug: "iac", name: "Infrastructure as Code", concepts: [
        "Terraform state", "plan vs apply", "modules", "drift", "immutable infrastructure",
      ] },
      { slug: "serverless", name: "Serverless", concepts: [
        "cold starts", "event triggers", "function timeouts", "statelessness", "managed queues",
      ] },
    ],
  },
  {
    slug: "system-design",
    name: "System Design",
    emoji: "🏗️",
    topics: [
      { slug: "scalability", name: "Scalability Basics", weight: 1.5, concepts: [
        "vertical vs horizontal scaling", "load balancers", "stateless services", "database replication",
        "sharding", "back-pressure",
      ] },
      { slug: "reliability", name: "Reliability & Resilience", concepts: [
        "SLIs SLOs and SLAs", "retries with backoff", "circuit breakers", "timeouts", "graceful degradation",
        "single points of failure",
      ] },
      { slug: "design-interviews", name: "System Design Interviews", concepts: [
        "clarifying requirements", "back-of-envelope estimates", "designing a URL shortener",
        "designing a news feed", "trade-off discussion",
      ] },
    ],
  },
  {
    slug: "product",
    name: "Agile & Product",
    emoji: "📋",
    topics: [
      { slug: "agile-scrum", name: "Agile & Scrum", weight: 1.5, concepts: [
        "sprint ceremonies", "user stories", "acceptance criteria", "definition of done", "story points",
        "retrospectives",
      ] },
      { slug: "product-thinking", name: "Product Thinking", concepts: [
        "user problems vs features", "MVP", "success metrics", "A/B testing basics", "prioritisation frameworks",
      ] },
      { slug: "requirements", name: "Requirements & Specs", concepts: [
        "ambiguity in requirements", "Given-When-Then", "non-functional requirements", "edge cases in specs",
        "traceability",
      ] },
    ],
  },
  {
    slug: "design",
    name: "UI/UX Design",
    emoji: "✏️",
    topics: [
      { slug: "ux-basics", name: "UX Fundamentals", concepts: [
        "usability heuristics", "user flows", "affordances", "cognitive load", "error prevention",
      ] },
      { slug: "ui-design", name: "UI Design", concepts: [
        "visual hierarchy", "spacing and grids", "typography basics", "design systems", "consistency",
      ] },
      { slug: "ux-research", name: "User Research & Usability Testing", concepts: [
        "user interviews", "usability test tasks", "think-aloud", "personas", "synthesising findings",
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
