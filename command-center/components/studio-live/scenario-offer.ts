"use client";

import { createContext, type Dispatch, type SetStateAction } from "react";
import type { ScenarioOption } from "@/components/brain/ScenarioChoice";

export interface ScenarioOffer {
  sessionId: string;
  messageKey: string;
  options: ScenarioOption[];
  disabled: boolean;
  choose: (index: number) => void;
}

/** One mounted Studio workspace supplies its own board with the chat's current choices. */
export const StudioScenarioContext = createContext<{
  offer: ScenarioOffer | null;
  setOffer: Dispatch<SetStateAction<ScenarioOffer | null>>;
} | null>(null);
