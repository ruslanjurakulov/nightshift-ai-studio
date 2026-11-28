"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

type Observer = { change: () => void; connection: (online: boolean) => void };
type Subscription = { observers: Set<Observer>; channel: RealtimeChannel | null; online: boolean; closing: boolean };
type Client = NonNullable<ReturnType<typeof createClient>>;

// The browser Supabase client reuses a topic's channel until its async leave finishes.
const subscriptions = new Map<string, Subscription>();

function connect(client: Client, topic: string, subscription: Subscription) {
  try {
    const channel = client.channel(topic, { config: { private: true } });
    subscription.channel = channel;
    channel.on("broadcast", { event: "film_changed" }, () => {
      if (subscription.channel === channel && subscription.online) subscription.observers.forEach((observer) => observer.change());
    }).subscribe((status) => {
      if (subscription.channel !== channel || subscription.closing) return;
      subscription.online = status === "SUBSCRIBED";
      subscription.observers.forEach((observer) => observer.connection(subscription.online));
    });
  } catch {
    // An unavailable socket leaves the authorized read and polling active.
  }
}

export function observeFilmTopic(topic: string, observer: Observer) {
  const client = createClient();
  if (!client) return;
  const subscription = subscriptions.get(topic) ?? { observers: new Set<Observer>(), channel: null, closing: false, online: false };
  subscriptions.set(topic, subscription);
  subscription.observers.add(observer);
  observer.connection(subscription.online);
  if (!subscription.channel && !subscription.closing) connect(client, topic, subscription);

  return () => {
    subscription.observers.delete(observer);
    if (subscription.observers.size > 0 || subscription.closing) return;
    subscription.online = false;
    if (!subscription.channel) {
      subscriptions.delete(topic);
      return;
    }
    subscription.closing = true;
    void client.removeChannel(subscription.channel).catch(() => undefined).finally(() => {
      subscription.channel = null;
      subscription.closing = false;
      if (subscription.observers.size > 0) connect(client, topic, subscription);
      else subscriptions.delete(topic);
    });
  };
}
