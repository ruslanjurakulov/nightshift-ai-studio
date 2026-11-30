export const RESEARCH_STARTER_PARAM = "starter";
export const CHANNEL_RESEARCH_STARTER = "channel-research";
const RESEARCH_STARTERS = [CHANNEL_RESEARCH_STARTER, "channel-analytics", "competitor-research", "audience-themes"] as const;

export type ResearchStarter = (typeof RESEARCH_STARTERS)[number];

export function isResearchStarter(value: unknown): value is ResearchStarter {
  return RESEARCH_STARTERS.some((starter) => starter === value);
}

export function researchStudioPath(starter: ResearchStarter) {
  return `/studio?ai=new&${RESEARCH_STARTER_PARAM}=${starter}`;
}

export const CHANNEL_RESEARCH_STUDIO = researchStudioPath(CHANNEL_RESEARCH_STARTER);
