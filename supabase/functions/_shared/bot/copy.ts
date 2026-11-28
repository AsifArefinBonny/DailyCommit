// Short, warm, varied lines. Never cheesy, never guilt-tripping.
export const COPY = {
  welcome: [
    "Welcome to DailyCommit, {name}! 👋 Five focused minutes a day, real skills that compound.",
    "Hey {name}, welcome aboard! 🚀 One small lesson a day — you'll be surprised what a month adds up to.",
  ],
  greeting: [
    "Good to see you, {name}! ☀️ Today's lesson is ready.",
    "Hi {name} 👋 Your 5-minute lesson for today is here.",
    "Ready for today's commit, {name}? 💪",
  ],
  correct: ["✅ Spot on!", "✅ Nailed it.", "✅ Exactly right.", "✅ Correct — nice thinking.", "✅ Yes! That's it."],
  wrong: [
    "❌ Not quite — this one trips up a lot of people.",
    "❌ Close, but not this time. Here's the catch:",
    "❌ Good guess, but there's a subtlety:",
  ],
  finish: [
    "That's another commit to your skills. 🌱",
    "Small steps, real progress. 👏",
    "Done for today — see you tomorrow? 😊",
    "Knowledge compounding nicely. 📈",
  ],
  perfect: ["Perfect score! 🎯", "Flawless! 🏆", "100% — impressive. 🌟"],
  comeback: ["Welcome back, {name}! 🙌 Let's pick up where you left off.", "Great to have you back, {name}! A fresh start today. 🌅"],
  nudge: [
    "⏰ Your 5-minute lesson is still waiting, {name}.",
    "Quick one? Today's lesson takes ~3 minutes. 🙂",
  ],
  nudgeStreak: [
    "🔥 Your {streak}-day streak is on the line — one lesson keeps it alive!",
    "🔥 {streak} days strong! Keep the streak going with today's lesson.",
  ],
  goodbye: [
    "Paused. 👋 Your progress is saved — send /resume whenever you're ready.",
    "All right, taking a break. Your streak and history are safe. /resume brings everything back. 💙",
  ],
  resume: ["Welcome back! ▶️ Daily lessons are on again.", "You're back! 🎉 Lessons resume tomorrow at your usual time."],
};

export const MILESTONES: Record<number, string> = {
  3: "🔥 3-day streak! Habits start here.",
  7: "🔥 One full week! You're building something real.",
  14: "🔥 Two weeks straight — impressive consistency.",
  30: "🏆 30-day streak! That's a genuine habit now.",
  50: "🏆 50 days! You're in the top tier of learners.",
  100: "👑 100-day streak. Legendary.",
};

export function line(kind: keyof typeof COPY, vars: Record<string, string | number> = {}, rnd: () => number = Math.random): string {
  const list = COPY[kind];
  const s = list[Math.floor(rnd() * list.length) % list.length];
  return s.replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? ""));
}
