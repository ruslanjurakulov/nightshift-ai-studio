import "server-only";
import { createClient } from "@/lib/supabase/server";
import { coerceModels, withPreviews, withTiers } from "@/lib/creative/studio";
import { loadOperatorPreviewModels, withStudioModelLocks } from "@/lib/server/creative";
import { hideBlockedModelsHere } from "@/lib/server/geo";
import { isOperatorOrg } from "@/lib/channel-tokens";
import { viewingAsOperator } from "@/lib/server/owner-view";
import { filmModelChoices, type FilmModelChoice } from "@/lib/films-models";

/** Film settings must only offer what a film can use. A failed sale-catalogue read stays unknown. */
export async function readFilmProjectModels(orgId: string): Promise<FilmModelChoice[] | null> {
  try {
    const supabase = await createClient();
    if (!supabase) return null;
    const { data, error } = await supabase.rpc("sellable_models", { p_capability: null, p_surface: "web" });
    if (error || !Array.isArray(data)) return null;
    const publicModels = await hideBlockedModelsHere(withTiers(coerceModels(data), data));
    const previews = isOperatorOrg(orgId) && (await viewingAsOperator()) ? await loadOperatorPreviewModels(orgId) : [];
    return filmModelChoices(await withStudioModelLocks(withPreviews(publicModels, previews), orgId));
  } catch {
    return null;
  }
}
