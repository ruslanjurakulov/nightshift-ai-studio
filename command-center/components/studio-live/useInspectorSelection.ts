"use client";

import { useCallback, useState } from "react";

/** Remember the board or lane entry separately from the scene currently being inspected. */
export function useInspectorSelection(plan: string | null) {
  const [selection, setSelection] = useState<{ plan: string | null; selected: string | null; openedAt: string | null }>({
    plan, selected: null, openedAt: null,
  });
  if (selection.plan !== plan) setSelection({ plan, selected: null, openedAt: null });

  const open = useCallback((id: string | null) => {
    setSelection({ plan, selected: id, openedAt: id });
  }, [plan]);
  const setSelected = useCallback((id: string | null) => {
    setSelection((current) => current.plan !== plan || current.selected === id ? current : { ...current, selected: id });
  }, [plan]);
  return { selected: selection.selected, openedAt: selection.openedAt, open, setSelected };
}
