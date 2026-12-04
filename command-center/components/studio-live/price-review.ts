"use client";

import { createContext } from "react";

export interface ChatReviewTarget {
  sessionId: string;
  element: HTMLElement;
  priced: boolean;
}

/** The Plan tab can reveal an existing control from the same conversation. */
export const StudioReviewRegistration = createContext<((target: ChatReviewTarget | null) => void) | null>(null);
