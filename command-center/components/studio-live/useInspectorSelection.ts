"use client";

import { useCallback, useRef, useState } from "react";

/** Remember the board or lane entry separately from the scene currently being inspected. */
export function useInspectorSelection() {
  const [selected, setSelected] = useState<string | null>(null);
  const openedAt = useRef<string | null>(null);
  const open = useCallback((id: string | null) => {
    openedAt.current = id;
    setSelected(id);
  }, []);
  return { selected, setSelected, open, openedAt };
}
