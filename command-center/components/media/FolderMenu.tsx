"use client";

import { forwardRef, useRef, useState, type KeyboardEvent } from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";

/**
 * The open folder's small menu: Rename, Delete folder. A button that opens a
 * list of two menu items; ↑/↓ move between them. Choosing an item opens
 * its confirmation dialog.
 */
export const FolderMenu = forwardRef<
  HTMLButtonElement,
  { label: string; renameLabel: string; deleteLabel: string; onRename: () => void; onDelete: () => void }
>(function FolderMenu({ label, renameLabel, deleteLabel, onRename, onDelete }, ref) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const skipRestoreFocus = useRef(false);

  function focusItem(menu: HTMLDivElement, item: HTMLButtonElement | undefined) {
    if (!item) return;
    item.focus({ preventScroll: true });
    // Move only the menu's scrollbar; scrolling the page also moves its anchor.
    const top = menu.getBoundingClientRect().top + menu.clientTop;
    const bottom = top + menu.clientHeight;
    const bounds = item.getBoundingClientRect();
    if (bounds.top < top) menu.scrollTop -= top - bounds.top;
    else if (bounds.bottom > bottom) menu.scrollTop += bounds.bottom - bottom;
  }

  function onMenuKey(e: KeyboardEvent<HTMLDivElement>) {
    const list = items.current.filter((x): x is HTMLButtonElement => Boolean(x));
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      focusItem(e.currentTarget, list[next]);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      focusItem(e.currentTarget, list[e.key === "Home" ? 0 : list.length - 1]);
    } else if (e.key === "Tab") {
      // Continue the page's tab order from the trigger, since the menu is portaled.
      skipRestoreFocus.current = true;
      button.current?.focus({ preventScroll: true });
      if (e.shiftKey) e.preventDefault();
      setOpen(false);
    }
  }

  const choose = (fn: () => void) => () => {
    skipRestoreFocus.current = true;
    setOpen(false);
    fn();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={(el) => {
            button.current = el;
            if (typeof ref === "function") ref(el);
            else if (ref) ref.current = el;
          }}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && !open) {
              e.preventDefault();
              setOpen(true);
            }
          }}
          className="press grid size-9 shrink-0 place-items-center max-sm:size-11 rounded-[var(--ns-r-key)] border border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-fg)]"
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        role="menu"
        aria-label={label}
        onKeyDown={onMenuKey}
        onEscapeKeyDown={(event) => {
          event.stopPropagation();
          button.current?.focus({ preventScroll: true });
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          items.current[0]?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          if (skipRestoreFocus.current) event.preventDefault();
          skipRestoreFocus.current = false;
        }}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-48 max-w-[var(--radix-popover-content-available-width)] flex-col overflow-y-auto rounded-[var(--ns-r-key)] border border-[var(--color-border)] bg-[var(--color-panel)] p-1.5 shadow-[var(--shadow-elevated)] data-[state=closed]:animate-none"
      >
        <button
          ref={(el) => {
            items.current[0] = el;
          }}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={choose(onRename)}
          className="flex shrink-0 items-center gap-2.5 rounded-[var(--ns-r-key)] px-3 py-2.5 text-left text-sm text-[var(--color-fg)] [overflow-wrap:anywhere] hover:bg-[var(--color-panel-2)] focus-visible:bg-[var(--color-panel-2)]"
        >
          <Pencil className="size-4 shrink-0 text-[var(--color-muted)]" aria-hidden />
          <span className="min-w-0">{renameLabel}</span>
        </button>
        <button
          ref={(el) => {
            items.current[1] = el;
          }}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={choose(onDelete)}
          className="flex shrink-0 items-center gap-2.5 rounded-[var(--ns-r-key)] px-3 py-2.5 text-left text-sm text-[var(--color-fail)] [overflow-wrap:anywhere] hover:bg-[var(--color-panel-2)] focus-visible:bg-[var(--color-panel-2)]"
        >
          <Trash2 className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0">{deleteLabel}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
});
