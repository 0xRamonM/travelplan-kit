// Web Push (works for the iPhone home-screen app on iOS 16.4+ and desktop browsers).
import webpush from "web-push";
import { deletePushSubscription, markPushed, subscriptionsFor, touchSubscription } from "./store.js";

let configured = false;
export function pushConfigured() {
  if (configured) return true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return false;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:trips@example.com", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  configured = true;
  return true;
}

export type PushPayload = { title: string; body: string; url?: string; tag?: string };

/** Send to every device of a person. Dead subscriptions are removed. Returns how many got it. */
export async function pushToUser(userId: string, payload: PushPayload, notificationId?: string, urgency: "normal" | "high" = "normal"): Promise<number> {
  if (!pushConfigured()) return 0;
  const subs = await subscriptionsFor(userId);
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 24, urgency },
        );
        sent++;
        await touchSubscription(s.id);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await deletePushSubscription(s.endpoint);
        else console.error("push failed", status, (err as Error).message);
      }
    }),
  );
  if (notificationId && sent) await markPushed(notificationId);
  return sent;
}
