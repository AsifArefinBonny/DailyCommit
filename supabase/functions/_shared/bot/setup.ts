// One-off bot configuration: webhook (with secret), command menu, descriptions, profile photo.
export const COMMANDS = [
  { command: "learn", description: "Take a lesson now (or /learn <topic>)" },
  { command: "progress", description: "Your streak, XP and accuracy" },
  { command: "history", description: "Your past lessons" },
  { command: "settings", description: "Topics, time, time zone, reminders" },
  { command: "feedback", description: "Report a bug or suggest an idea" },
  { command: "help", description: "How DailyCommit works" },
  { command: "stop", description: "Pause daily lessons" },
];
export const DESCRIPTION =
  "DailyCommit — 5 minutes a day, real tech skills that compound.\n\n" +
  "Short interactive lessons on testing, automation, DevOps, Python/JS, AI, data, security and CS — " +
  "checked by two AIs before you see them. Build a streak, see why every wrong answer is wrong, " +
  "and learn more whenever you like. Free. No sign-up.";
export const SHORT_DESCRIPTION = "5-minute interactive tech lessons daily. Streaks, explanations, free.";
export const MINIAPP_URL = "https://asifarefinbonny.github.io/DailyCommit/app/";
export const LOGO_URL = "https://raw.githubusercontent.com/AsifArefinBonny/DailyCommit/main/assets/brand/avatar-512.png";

/** The project's database region; functions run here so DB round trips stay local (~ms, not ~150 ms each). */
export const DB_REGION = "ap-south-1";

/** Telegram calls from Europe; pin the webhook to the DB's region instead of the caller's nearest one. */
export function webhookUrl(supabaseUrl: string, region: string | undefined): string {
  return `${supabaseUrl}/functions/v1/telegram-webhook?forceFunctionRegion=${region || DB_REGION}`;
}

export async function setupBot(
  token: string,
  webhookUrl: string,
  secret: string,
  f: typeof fetch = fetch,
): Promise<Record<string, string>> {
  const api = (m: string) => `https://api.telegram.org/bot${token}/${m}`;
  const out: Record<string, string> = {};
  const post = async (method: string, payload: Record<string, unknown>) => {
    try {
      const r = await f(api(method), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      out[method] = j.ok ? "ok" : `failed: ${j.description ?? r.status}`;
    } catch (e) {
      out[method] = `failed: ${String(e).slice(0, 100)}`;
    }
  };
  await post("setWebhook", {
    url: webhookUrl, secret_token: secret, allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true, max_connections: 20,
  });
  await post("setMyCommands", { commands: COMMANDS });
  await post("setMyDescription", { description: DESCRIPTION });
  await post("setMyShortDescription", { short_description: SHORT_DESCRIPTION });
  await post("setChatMenuButton", { menu_button: { type: "web_app", text: "Open app", web_app: { url: MINIAPP_URL } } });
  // Profile photo (supported on recent Bot API versions; otherwise set via @BotFather /setuserpic).
  try {
    const img = await f(LOGO_URL);
    if (!img.ok) throw new Error(`logo HTTP ${img.status}`);
    const form = new FormData();
    form.append("photo", JSON.stringify({ type: "static", photo: "attach://logo" }));
    form.append("logo", new Blob([await img.arrayBuffer()], { type: "image/png" }), "logo.png");
    const r = await f(api("setMyProfilePhoto"), { method: "POST", body: form });
    const j = await r.json().catch(() => ({}));
    out.setMyProfilePhoto = j.ok ? "ok" : `failed: ${j.description ?? r.status}`;
  } catch (e) {
    out.setMyProfilePhoto = `failed: ${String(e).slice(0, 100)}`;
  }
  return out;
}
