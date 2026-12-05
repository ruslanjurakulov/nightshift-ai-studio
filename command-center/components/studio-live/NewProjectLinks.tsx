"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";

/**
 * The way on when a paused project cannot be recovered with the same takes: its storyboard, and the Projects shelf to start a new
 * project from it. One component for the recovery panel's refusals (FilmRecovery) and the lane's and the details' "new project"
 * remedy, so the words and the routes are the same everywhere.
 */
export function NewProjectLinks({ filmId, testIdPrefix = "recovery" }: { filmId: string; testIdPrefix?: string }) {
  const { t } = useI18n();
  const path = useChannelPath();
  const c = t.studioLive.recovery;
  return (
    <span className="lv-recovery-links">
      <Link href={path(`/create/projects/${encodeURIComponent(filmId)}`)} data-testid={`${testIdPrefix}-open-storyboard`}>{c.openStoryboard}</Link>
      <Link href={path("/studio?shelf=projects")} data-testid={`${testIdPrefix}-new-project`}>{c.newProject}</Link>
    </span>
  );
}
