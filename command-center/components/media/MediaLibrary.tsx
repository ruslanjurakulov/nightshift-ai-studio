"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useChannelPath } from "@/lib/channels-client";
import { Check, ChevronDown, FolderInput, Images, Search, Upload } from "lucide-react";
import { StatusPill } from "@/components/ui";
import { focusWasLost } from "@/components/ui/returnFocus";
import { useI18n } from "@/lib/i18n/context";
import { useDay } from "@/components/usage/useDay";
import { fmt } from "@/lib/i18n";
import {
  UPLOAD_ACCEPT,
  formatDuration,
  formatMediaBytes,
  isUploadInFlight,
  isWaitingForCheck,
  knownUploadReason,
  pipelineIsDown,
  type LibraryAsset,
  type MediaLibraryData,
  type MediaUpload,
  type UploadStatus,
} from "@/lib/media";
import { isDismissable } from "@/lib/media-dismiss";
import { SEARCH_MAX, cleanSearch, type FolderError } from "@/lib/media-folders";
import { KIND_ICON } from "./kindIcon";
import { LibrarySkeleton } from "./LibrarySkeleton";
import { MediaViewer } from "./MediaViewer";
import { LibraryDialog } from "./LibraryDialog";
import { SavedAssetComparison } from "./SavedAssetComparison";
import { savedAssetComparisonInput } from "./savedAssetComparisonInput";
import { ImproveWithAi } from "@/components/ai/ImproveWithAi";
import { isImproveKind } from "@/lib/creative/improve";
import type { StudioModel } from "@/lib/creative/studio";
import { FolderRail } from "./FolderRail";
import { FolderMenu } from "./FolderMenu";
import { DeleteFolderDialog, FolderNameDialog } from "./FolderDialogs";
import { MoveSheet } from "./MoveSheet";
import { Chip, ChipRow } from "@/components/ui/Chip";
import { ContactSheet, Frame } from "@/components/ui/ContactSheet";
import { createFolder, deleteFolder, moveAssets, renameFolder } from "./folderApi";
import {
  DEFAULT_VIEW,
  LIBRARY_FILTERS,
  applyViewToSearch,
  commonFolder,
  countByFilter,
  fileCount,
  guessUploadKind,
  inFolder,
  isNarrowed,
  parseView,
  selectRange,
  visibleAssets,
  visibleUploads,
  type LibrarySort,
  type LibraryView,
} from "./libraryView";

const STATUS_TONE: Record<UploadStatus, "ok" | "run" | "fail" | "warn" | "idle"> = {
  requested: "idle",
  receiving: "run",
  uploaded: "idle",
  ingesting: "run",
  ingested: "ok",
  rejected: "fail",
  expired: "warn",
};

/** A signed link lives 10 minutes; fetch fresh ones well before that. */
const RESIGN_MS = 5 * 60_000;
const POLL_MS = 3000;
/** Files taken from one drop or one pick; the rest are said to be left out. */
const MAX_FILES = 20;
/** Answers that will be the same for every further file: the queue stops instead of repeating them. */
const STOP_QUEUE_ON = new Set([
  "too_many_uploads",
  "quota_exceeded",
  "server_full",
  "unauthorized",
  "forbidden",
  "not_available",
  "media_unavailable",
]);
/** Room for a tile's caption (name and date) under its picture, kept clear of the floating bar when a tile is focused. */
const CAPTION_PX = 72;
const MIN_TILE_PX = 150;
/** How long the search box waits for typing to stop before asking the server. */
const SEARCH_DEBOUNCE_MS = 350;

type ErrorWord = keyof ReturnType<typeof useI18n>["t"]["media"]["errors"];
type LibraryReadRetry = { button: HTMLButtonElement; folder: string | null; query: string };

/** Which library dialog is open, if any. */
type Dialog = { kind: "create" | "rename" | "delete" | "move" | "bulk-delete" } | null;

/**
 * The library's interactive half: upload (ticket -> streamed PUT with
 * progress), the uploads still being checked, folders (migration 0049), the
 * assets as a grid with chips / search / sort, a viewer, delete and move (one,
 * or several in a row).
 *
 * Nothing here decides anything: /api/media/uploads asks the database for a
 * ticket (membership, type, size, quota), the PUT route streams the body to
 * the server, and the media worker checks the content. Folders are created,
 * renamed, deleted and filled by the database's own functions, which check
 * that the member edits the organization and that every file and folder is
 * its own. The list is what GET /api/media returns under the member's
 * session — for the open folder, refreshed while an upload is on its way, and
 * every few minutes so the signed links stay fresh. Deleting several files is
 * the same DELETE /api/media/{id}, once per file; moving several is one call.
 *
 * Search narrows what is loaded at once; when the library is larger than one
 * page, it also asks the server, so older files are found too.
 *
 * Without `initial` the list is fetched on mount, and until it arrives the
 * page shows a skeleton — never "nothing here yet". Before 0049 is applied
 * the page has no folders at all, and works exactly as it did.
 *
 * A file uploaded while a folder is open goes into that folder (0051): the
 * ticket names it, and the database checks it and re-checks it when the file
 * is registered. Its card waits in that folder meanwhile. `canEditFolders`
 * (editor or more, the database's own answer for this organization) decides
 * whether folder controls are offered at all — a viewer reads folders, opens
 * them and uploads to All files; the database refuses them the rest anyway.
 */
export function MediaLibrary({
  orgId,
  initial,
  canEditFolders = true,
  initialView,
  aiTools = null,
  aiModels = null,
  imageEditor = false,
  noSigningHint = null,
}: {
  orgId: string;
  /** The AI tools sold here (lib/server/ai-tools); null = not known. Drives the tiles' "Improve with AI". */
  aiTools?: readonly string[] | null;
  /** The Studio's models for those tools (lib/server/ai-tools loadImproveModels); null = not known (the Studio picks). */
  aiModels?: readonly StudioModel[] | null;
  /** NIGHTSHIFT_IMAGE_EDITOR as the server read it; passed on to the viewer's "Edit" link. Default off. */
  imageEditor?: boolean;
  /** The operator's sentence naming the signing variable (lib/server/config-hints.ts), or null for the dictionary's. */
  noSigningHint?: string | null;
  initial?: MediaLibraryData | null;
  /** The view named by the address (?kind=&q=&sort=), read on the server so the first paint already has it. */
  initialView?: LibraryView;
  /** Editor or more in this organization: may create, rename, delete, move and upload into folders. */
  canEditFolders?: boolean;
}) {
  const { t, locale } = useI18n();
  const day = useDay();
  const channelPath = useChannelPath();
  const tm = t.media;
  const tf = tm.folders;
  const tu = t.libraryUx;
  const [data, setData] = useState<MediaLibraryData | null>(initial?.error ? null : initial ?? null);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [dismissError, setDismissError] = useState<{ id: string; message: string } | null>(null);
  const dismissInFlight = useRef(false);
  const dismissedUploads = useRef(new Set<string>());
  const [readFailure, setReadFailure] = useState<{ folder: string | null; query: string } | null>(() =>
    initial?.error ? { folder: initial.folder ?? null, query: initial.query ?? "" } : null,
  );
  const [retrying, setRetrying] = useState<LibraryReadRetry | null>(null);
  const retryIntent = useRef<LibraryReadRetry | null>(null);
  const [view, setView] = useState<LibraryView>(initialView ?? DEFAULT_VIEW);
  const [batchOutcome, setBatchOutcome] = useState<{ attempted: number; failures: string[]; notSent: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const uploadingRef = useRef(false);
  const cancelQueue = useRef(false);
  const stopQueueButton = useRef<HTMLButtonElement>(null);
  const [barSpace, setBarSpace] = useState<number | null>(300);
  const barRef = useRef<HTMLDivElement>(null);
  const dropGate = useRef<{ allowed: boolean; start: (files: File[]) => void }>({ allowed: false, start: () => {} });
  const searchParams = useSearchParams();
  const urlKey = searchParams?.toString() ?? "";
  const [queue, setQueue] = useState<{ i: number; n: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const anchor = useRef<string | null>(null);
  const lastView = useRef(view);
  const [folder, setFolder] = useState<string | null>(initial?.folder ?? null);
  const [serverQuery, setServerQuery] = useState(initial?.query ?? "");
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [comparison, setComparison] = useState<{ ids: readonly [string, string]; origin: string } | null>(null);
  const comparisonHintId = useId();
  const compareButton = useRef<HTMLButtonElement>(null);
  const comparisonAfterClose = useRef<(() => void) | null>(null);
  const closeComparison = useCallback(() => {
    comparisonAfterClose.current = () => {
      if (!focusWasLost()) return;
      const compare = compareButton.current;
      if (compare?.isConnected && !compare.disabled) {
        compare.focus({ preventScroll: true });
        return;
      }
      (selectButton.current ?? searchInput.current ?? uploadTrigger.current ?? libraryRegion.current)?.focus();
    };
    setComparison(null);
  }, []);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const bulkInFlight = useRef(false);
  const bulkDeleteButton = useRef<HTMLButtonElement>(null);
  const bulkCancelButton = useRef<HTMLButtonElement>(null);
  const bulkAfterClose = useRef<(() => void) | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const input = useRef<HTMLInputElement>(null);
  const uploadTrigger = useRef<HTMLButtonElement>(null);
  const libraryRegion = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const allButton = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const selectButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  /** Where focus goes once the next render is on screen (after a dialog whose opener is gone). */
  const focusNext = useRef<(() => HTMLElement | null) | null>(null);
  /** Only the latest read may land: a slow answer for the last folder must not replace this one's. */
  const readSeq = useRef(0);
  const inputId = useId();

  // The view lives in the address (?kind=&q=&sort=): a filter or sort change is
  // a history step (Back undoes it), typing in the search box only rewrites
  // the current one. Other keys of the address are left alone.
  useEffect(() => {
    const prev = lastView.current;
    lastView.current = view;
    try {
      const next = applyViewToSearch(window.location.search, view);
      if (next === (window.location.search === "?" ? "" : window.location.search)) return;
      const url = `${window.location.pathname}${next}${window.location.hash}`;
      const typingOnly = prev.filter === view.filter && prev.sort === view.sort;
      if (typingOnly) window.history.replaceState(window.history.state, "", url);
      else window.history.pushState(window.history.state, "", url);
    } catch {
      /* an address that cannot be written (sandboxed frame): the view still works on the page */
    }
  }, [view]);
  // Back / Forward: read the view from the address again.
  useEffect(() => {
    const onPop = () => {
      const v = parseView(new URLSearchParams(window.location.search));
      lastView.current = v;
      setView((cur) => (cur.filter === v.filter && cur.query === v.query && cur.sort === v.sort ? cur : v));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Files dragged over the page. A file drag is always cancelled here (left
  // alone, the browser would open the file in this tab and the page would be
  // lost); it starts an upload only when nothing else wants the drop: not in
  // the viewer or a dialog, not on a text field, not while an upload runs.
  useEffect(() => {
    const files = (e: globalThis.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const wanted = (e: globalThis.DragEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('[role="dialog"], input, textarea, select, [contenteditable="true"]')) return false;
      return dropGate.current.allowed;
    };
    const over = (e: globalThis.DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      const ok = wanted(e);
      if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? "copy" : "none";
      setDragging(ok);
    };
    const leave = (e: globalThis.DragEvent) => {
      if (files(e) && !e.relatedTarget) setDragging(false);
    };
    const drop = (e: globalThis.DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDragging(false);
      if (wanted(e)) dropGate.current.start(Array.from(e.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", over);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", over);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // Reserve room for the floating bar, or put it after the grid if the shell
  // and the dock would leave too little viewport space to reach a tile.
  useLayoutEffect(() => {
    const el = barRef.current;
    const root = document.documentElement;
    if (!selecting || !el) return;
    const before = root.style.scrollPaddingBottom;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      const wide = typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1024px)").matches;
      const bottom = Number.parseFloat(window.getComputedStyle(el).bottom) || (wide ? 12 : 76);
      const header = Number.parseFloat(root.style.getPropertyValue("--ns-shell-h")) || 0;
      const space = Math.ceil(h + bottom + 16);
      const padding = space + CAPTION_PX;
      const dock = window.innerHeight - header - padding >= MIN_TILE_PX;
      setBarSpace(dock ? space : null);
      root.style.scrollPaddingBottom = dock ? `${padding}px` : before;
    };
    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingBottom = before;
    };
  }, [selecting]);

  // A soft navigation to another address of this page (the sidebar's Library
  // link while ?kind=video is open): the address wins, unless it is only the
  // echo of a view this page wrote itself.
  useEffect(() => {
    try {
      const search = window.location.search;
      const now = search === "?" ? "" : search;
      setView((cur) => {
        if (applyViewToSearch(search, cur) === now) return cur;
        const v = parseView(new URLSearchParams(search));
        lastView.current = v;
        return v;
      });
    } catch {
      /* no address to read */
    }
  }, [urlKey]);

  const refresh = useCallback(async () => {
    const seq = ++readSeq.current;
    const q = new URLSearchParams({ org: orgId });
    if (folder) q.set("folder", folder);
    if (serverQuery) q.set("q", serverQuery);
    try {
      const res = await fetch(`/api/media?${q.toString()}`, { cache: "no-store" });
      if (seq !== readSeq.current) return false;
      if (!res.ok) {
        setReadFailure({ folder, query: serverQuery });
        return false;
      }
      const next = (await res.json()) as MediaLibraryData;
      if (seq !== readSeq.current) return false;
      if (!next.available || next.error) {
        setReadFailure({ folder, query: serverQuery });
        return false;
      }
      // The upload poll may recover this read before the manual retry answers.
      // Capture focus before the accepted response removes the retry control.
      const retry = retryIntent.current;
      if (retry && retry.folder === folder && retry.query === serverQuery) {
        if (retry.button.isConnected && (document.activeElement === retry.button || focusWasLost())) {
          focusNext.current = () => focusWasLost()
            ? searchInput.current ?? uploadTrigger.current ?? libraryRegion.current
            : null;
        }
        retryIntent.current = null;
        setRetrying(null);
      }
      setData(dismissedUploads.current.size > 0
        ? { ...next, uploads: next.uploads.filter((upload) => !isDismissable(upload) || !dismissedUploads.current.has(upload.id)) }
        : next);
      setReadFailure(null);
      return true;
    } catch {
      if (seq === readSeq.current) setReadFailure({ folder, query: serverQuery });
      return false;
    }
  }, [orgId, folder, serverQuery]);

  const refreshUploadView = useRef(refresh);
  useLayoutEffect(() => {
    refreshUploadView.current = refresh;
  }, [refresh]);

  // No list from the server render: read it now (the skeleton shows meanwhile).
  useEffect(() => {
    if (!initial) void refresh();
    // Only on mount: `initial` is the server's first answer, not a live input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Another folder or another server search: read that list.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    void refresh();
    // `refresh` changes exactly when the folder or the server search does.
  }, [refresh]);

  const inFlight = Boolean(data?.uploads.some(isUploadInFlight));
  useEffect(() => {
    if (!inFlight) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [inFlight, refresh]);

  useEffect(() => {
    const timer = setInterval(refresh, RESIGN_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // A complete, unfiltered response can be searched locally. A partial or
  // filtered response still needs the server, including when clearing search.
  const searchOnServer = Boolean(data?.truncated || data?.query || serverQuery);
  const requestedQuery = searchOnServer ? cleanSearch(view.query).slice(0, SEARCH_MAX) : "";
  const readFailed = serverQuery === requestedQuery
    && readFailure !== null
    && readFailure.folder === folder
    && readFailure.query === serverQuery;
  useEffect(() => {
    if (requestedQuery === serverQuery) return;
    const timer = setTimeout(() => setServerQuery(requestedQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [requestedQuery, serverQuery]);

  // After a dialog whose opener has gone (a moved selection, a deleted folder):
  // focus lands somewhere that still exists rather than on <body>.
  // One try, on the render right after: a target that is not there then
  // (the list emptied) must not steal focus later.
  useEffect(() => {
    const find = focusNext.current;
    if (!find) return;
    focusNext.current = null;
    const target = find();
    if (target && target.isConnected) target.focus();
  });

  const foldersState = data?.folders;
  const foldersOn = Boolean(foldersState?.available);
  const folderList = useMemo(() => foldersState?.folders ?? [], [foldersState]);
  const openFolder = foldersOn && folder ? (folderList.find((f) => f.id === folder) ?? null) : null;
  // The answer on screen may still be the last folder's for a moment: narrow
  // it here too, so a folder never shows a file that is not in it.
  const assets = useMemo(() => inFolder(data?.assets ?? [], foldersOn ? folder : null), [data, foldersOn, folder]);
  const waitingForSearch = Boolean(data) && (serverQuery !== requestedQuery || (data?.query ?? "") !== requestedQuery);
  const waitingForView = Boolean(data) && (waitingForSearch || (foldersOn && (data?.folder ?? null) !== folder));
  const switching = waitingForView && !readFailed;
  const counts = useMemo(() => countByFilter(assets), [assets]);
  const shown = useMemo(() => visibleAssets(assets, view, (k) => tm.kinds[k], locale), [assets, view, tm, locale]);
  // An upload waits where it will land: in All files every one, in a folder
  // the ones asked into it (0051; before it, none name a folder).
  const folderUploads = useMemo(() => (data?.uploads ?? []).filter((u) => folder === null || u.folderId === folder), [data, folder]);
  const pending = useMemo(() => visibleUploads(folderUploads, view), [folderUploads, view]);
  const comparisonAllowed = selecting && !viewerId && !dialog;
  const comparisonOrigin = typeof window === "undefined" ? "" : window.location.origin;
  const compareReady = comparisonAllowed ? savedAssetComparisonInput(shown, [...selected], comparisonOrigin) : null;
  let comparisonHint: string | undefined;
  if (compareReady && !compareReady.ok) {
    if (selected.size !== 2) comparisonHint = tm.comparisonSelection.selectTwo;
    else if (compareReady.error === "not_image") comparisonHint = tm.comparisonSelection.imagesOnly;
    else comparisonHint = tm.comparisonSelection.differentPair;
  }
  const comparisonInput = comparison && comparisonAllowed && comparison.ids.every((id) => selected.has(id))
    ? savedAssetComparisonInput(shown, comparison.ids, comparison.origin) : null;
  const comparisonOpen = Boolean(comparisonInput?.ok);
  useEffect(() => {
    if (!comparison || comparisonOpen) return;
    // A newly opened viewer/dialog or bulk action owns focus; do not pull it back to Compare.
    if (viewerId || dialog) setComparison(null);
    else closeComparison();
  }, [comparison, comparisonOpen, closeComparison, viewerId, dialog]);
  const viewerIndex = viewerId ? shown.findIndex((a) => a.id === viewerId) : -1;

  // The open file left the grid (deleted elsewhere, filtered away): the viewer closes.
  useEffect(() => {
    if (viewerId && viewerIndex < 0) setViewerId(null);
  }, [viewerId, viewerIndex]);

  // Selection only ever holds files that are on screen: a filter, search or
  // sort that hides a file also drops it from the selection, so a bulk move or
  // delete never acts on something the member cannot see.
  useEffect(() => {
    setSelected((prev) => {
      const ids = new Set(shown.map((a) => a.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [shown]);
  useEffect(() => {
    if (!selecting) anchor.current = null;
  }, [selecting]);

  // The open dialog handles its own Escape. Otherwise clear the selection first.
  const dialogOpen = dialog !== null;
  useEffect(() => {
    if (!selecting || viewerId || dialogOpen || comparisonOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) return;
      if (selected.size > 0) setSelected(new Set());
      else {
        setSelecting(false);
        focusNext.current = () => selectButton.current;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting, viewerId, dialogOpen, selected.size, comparisonOpen]);

  // Only a response for the current folder can say it went away. The last
  // folder list may still be on screen just after creating a folder.
  useEffect(() => {
    if (foldersOn && folder && data?.folder === folder && !foldersState?.error && !folderList.some((f) => f.id === folder)) {
      setFolder(null);
    }
  }, [data?.folder, foldersOn, folder, folderList, foldersState]);

  async function retryRead(button: HTMLButtonElement) {
    const active = retryIntent.current;
    if (active && active.folder === folder && active.query === serverQuery) return;
    const retry = { button, folder, query: serverQuery };
    retryIntent.current = retry;
    setRetrying(retry);
    await refresh();
    if (retryIntent.current === retry) {
      retryIntent.current = null;
      setRetrying(null);
    }
  }

  const retryingCurrentView = retrying !== null && retrying.folder === folder && retrying.query === serverQuery;
  const readError = readFailed && (
    <div className="panel flex flex-wrap items-center justify-between gap-2 px-4 py-3" data-library-error>
      <p role="alert" className="m-0 text-sm text-[var(--color-fail)]">{tm.listReadFailed}</p>
      <button
        type="button"
        aria-disabled={retryingCurrentView || undefined}
        aria-busy={retryingCurrentView || undefined}
        onClick={(event) => void retryRead(event.currentTarget)}
        className="btn-quiet min-h-11"
      >
        {retryingCurrentView ? t.common.retrying : t.common.retry}
      </button>
    </div>
  );

  if (!data) {
    return readFailed ? readError : <LibrarySkeleton label={tm.loading} />;
  }

  const canUpload = data.host.media && data.host.staging;
  const busy = !canUpload || progress !== null || uploading;
  const maxLabel = formatMediaBytes(data.quota.maxUploadBytes);
  // File checking is down (not reporting, or failed) AND something is waiting
  // on it: say so instead of "waiting for the server" for good. "unknown"
  // (0045 missing, or the read failed) says nothing.
  const checkingDown = pipelineIsDown(data.pipeline) && data.uploads.some(isWaitingForCheck);
  const libraryEmpty =
    folder === null && serverQuery === "" && !waitingForView && assets.length === 0 && data.uploads.length === 0 && progress === null;
  // Nothing at all, and no folder to show either: the first-run empty state.
  const nothingAtAll = libraryEmpty && (!foldersOn || folderList.length === 0);
  const folderEmpty =
    openFolder !== null && !waitingForView && assets.length === 0 && serverQuery === "" && folderUploads.length === 0 && progress === null;
  // Only an editor files an upload; a viewer's upload goes to All files, and the folder says so.
  const uploadFolder = foldersOn && canEditFolders && openFolder ? openFolder : null;
  const nothingShown = shown.length === 0 && pending.length === 0 && progress === null;
  const viewCount = openFolder ? openFolder.count : foldersOn ? (foldersState?.total ?? null) : assets.length;

  function errorText(word: unknown, max?: number | null): string {
    const key = (typeof word === "string" && word in tm.errors ? word : "failed") as ErrorWord;
    return fmt(tm.errors[key], { max: formatMediaBytes(max ?? data?.quota.maxUploadBytes ?? null) || "—" });
  }

  function send(url: string, file: File): Promise<{ status: number; body: { error?: string; max_bytes?: number } }> {
    // XMLHttpRequest, not fetch: only it reports upload progress.
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setProgress({ name: file.name, pct: Math.floor((e.loaded / e.total) * 100) });
      };
      xhr.onload = () => {
        let body = {};
        try {
          body = JSON.parse(xhr.responseText || "{}");
        } catch {
          body = {};
        }
        resolve({ status: xhr.status, body });
      };
      xhr.onerror = () => reject(new Error("network"));
      xhr.onabort = () => reject(new Error("network"));
      xhr.send(file);
    });
  }

  /** One file: ticket, then the streamed PUT. Returns the words for what went wrong (and whether every further file would hit the same wall), or null. Never throws. */
  async function uploadOne(file: File, target: typeof uploadFolder): Promise<{ problem: string; stop: boolean } | null> {
    setProgress({ name: file.name, pct: 0 });
    let out: { problem: string; stop: boolean } | null = null;
    try {
      const res = await fetch("/api/media/uploads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          org_id: orgId,
          filename: file.name,
          mime: file.type,
          bytes: file.size,
          ...(target ? { folder_id: target.id } : {}),
        }),
      });
      const ticket = (await res.json().catch(() => ({}))) as {
        upload_url?: string;
        error?: string;
        max_bytes?: number;
        folder_applied?: boolean | null;
      };
      if (!res.ok || !ticket.upload_url) {
        return { problem: errorText(ticket.error, ticket.max_bytes), stop: STOP_QUEUE_ON.has(String(ticket.error)) };
      }
      // The deployment cannot file uploads yet (0051 missing): it goes to All files, said plainly.
      if (target && ticket.folder_applied === false) setNotice(tf.uploadedToAll);
      await refreshUploadView.current();
      const put = await send(ticket.upload_url, file);
      if (put.status < 200 || put.status >= 300) {
        out = {
          problem: put.status === 408 ? tm.errors.network : errorText(put.body.error, put.body.max_bytes),
          stop: STOP_QUEUE_ON.has(String(put.body.error)),
        };
      }
    } catch {
      out = { problem: tm.errors.network, stop: false };
    } finally {
      setProgress(null);
      await refreshUploadView.current();
    }
    return out;
  }

  function restoreStopFocus() {
    if (stopQueueButton.current === document.activeElement) {
      (uploadTrigger.current ?? searchInput.current ?? libraryRegion.current)?.focus();
    }
  }

  /**
   * One or several files, one after the other (each is the same checked upload
   * a single file makes). Only one run at a time. A refusal that every further
   * file would get too (storage full, session ended…) stops the run; "stop"
   * ends it after the file in flight.
   */
  async function uploadFiles(picked: readonly File[]) {
    if (uploadingRef.current) return;
    const files = picked.slice(0, MAX_FILES);
    if (files.length === 0) return;
    uploadingRef.current = true;
    cancelQueue.current = false;
    setStopping(false);
    setUploading(true);
    setError(null);
    setNotice(picked.length > files.length ? fmt(tu.dropTooMany, { max: MAX_FILES }) : null);
    setBatchOutcome(null);
    // The folder open when the files were chosen, fixed now: switching folders
    // during the upload does not move where they go. Refreshes follow the open view.
    const target = uploadFolder;
    const failures: string[] = [];
    let notSent = 0;
    try {
      for (let i = 0; i < files.length; i += 1) {
        if (i === files.length - 1) restoreStopFocus();
        setQueue(files.length > 1 ? { i: i + 1, n: files.length } : null);
        const r = await uploadOne(files[i], target);
        if (r) failures.push(files.length === 1 ? r.problem : fmt(tu.fileFailed, { name: files[i].name, reason: r.problem }));
        if ((r?.stop || cancelQueue.current) && i < files.length - 1) {
          notSent = files.length - 1 - i;
          break;
        }
      }
    } finally {
      restoreStopFocus();
      setQueue(null);
      if (input.current) input.current.value = "";
      uploadingRef.current = false;
      setUploading(false);
    }
    if (files.length === 1) setError(failures[0] ?? null);
    else if (failures.length > 0 || notSent > 0) {
      setBatchOutcome({
        attempted: files.length - notSent,
        failures,
        notSent,
      });
    }
  }

  /** One DELETE; true when the server took it. Never throws. */
  async function deleteOne(id: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`/api/media/${id}`, { method: "DELETE" });
      if (res.ok) return { ok: true };
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error };
    } catch {
      return { ok: false, error: "network" };
    }
  }

  /**
   * Dismiss a refused or expired card: one POST, then the card leaves the list
   * and focus moves to the next card that can also be dismissed (else the one
   * before it, else the search box, else the upload button when the page has
   * nothing left but its empty state), so the keyboard never falls back to the
   * top of the page. The line in the live region says what happened. Never throws.
   */
  async function dismissUpload(u: MediaUpload, trigger: HTMLButtonElement) {
    if (dismissInFlight.current || !isDismissable(u)) return;
    dismissInFlight.current = true;
    const readAtStart = readSeq.current;
    const at = pending.findIndex((x) => x.id === u.id);
    const others = [...pending.slice(at + 1), ...pending.slice(0, Math.max(at, 0)).reverse()].filter(
      (x) => x.id !== u.id && isDismissable(x),
    );
    const nextId = others[0]?.id ?? null;
    setDismissing(u.id);
    setDismissError((current) => current?.id === u.id ? null : current);
    setError(null);
    setNotice(null);
    let failure: string | null = null;
    let gone = false;
    try {
      const res = await fetch(`/api/media/uploads/${u.id}/dismiss`, { method: "POST" });
      if (res.ok) gone = true;
      else {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        failure = body.error ?? "failed";
        // Already gone for this person, or not ours any more: the card has no business staying.
        if (res.status === 404) gone = true;
      }
    } catch {
      failure = "network";
    }
    if (gone) {
      if (document.activeElement === trigger || focusWasLost()) {
        focusNext.current = () => {
          if (!focusWasLost()) return null;
          return (nextId ? libraryRegion.current?.querySelector<HTMLElement>(`[data-dismiss-id="${nextId}"]`) : null) ??
            searchInput.current ?? uploadTrigger.current ?? libraryRegion.current;
        };
      }
      // An in-flight read may have started before the server hid this card.
      dismissedUploads.current.add(u.id);
      setData((prev) => (prev ? { ...prev, uploads: prev.uploads.filter((x) => x.id !== u.id) } : prev));
      if (!failure) setNotice(fmt(tm.dismissed, { name: u.name }));
    }
    if (failure) {
      const message = failure === "network" ? tm.errors.network : errorText(failure);
      if (gone) setError(message);
      else setDismissError({ id: u.id, message });
      // Let a newer read reconcile the status, especially after a folder switch.
      if (readSeq.current === readAtStart) void refresh();
    }
    dismissInFlight.current = false;
    setDismissing(null);
  }

  function removeDeletedFromList(deleted: ReadonlySet<string>) {
    if (deleted.size === 0) return;
    // A read begun before these replies may still include files the server deleted.
    readSeq.current += 1;
    setData((prev) => {
      if (!prev) return prev;
      const affected = new Set(prev.assets.filter((asset) => deleted.has(asset.id)).map((asset) => asset.folderId));
      if (affected.size === 0) return prev;
      const assets = prev.assets.filter((asset) => !deleted.has(asset.id));
      const folders = prev.folders;
      if (!folders) return { ...prev, assets };
      const unknownFolder = affected.has(undefined);
      // The list and folder counts are separate reads. Keep counts for other
      // folders, and let the next response supply the changed counts.
      return {
        ...prev,
        assets,
        folders: {
          ...folders,
          total: null,
          unfiled: unknownFolder || affected.has(null) ? null : folders.unfiled,
          folders: folders.folders.map((folder) =>
            unknownFolder || affected.has(folder.id) ? { ...folder, count: null } : folder,
          ),
        },
      };
    });
  }

  async function removeFromViewer(asset: LibraryAsset): Promise<string | null> {
    const at = shown.findIndex((a) => a.id === asset.id);
    const neighbour = shown[at + 1] ?? shown[at - 1];
    const result = await deleteOne(asset.id);
    if (!result.ok) return result.error === "network" ? tm.errors.network : errorText(result.error);

    removeDeletedFromList(new Set([asset.id]));
    setViewerId(neighbour?.id ?? null);
    if (!neighbour) {
      focusNext.current = () => searchInput.current ?? uploadTrigger.current ?? libraryRegion.current;
    }
    setNotice(fmt(tm.bulkDeleted, { files: fileCount(tf, 1) }));
    void refresh();
    return null;
  }

  async function removeSelected() {
    const ids = [...selected];
    if (bulkInFlight.current || ids.length === 0) return;
    bulkInFlight.current = true;
    setBulkBusy(true);
    setBulkError(null);
    setError(null);
    setNotice(null);
    const deleted = new Set<string>();
    // One at a time: each is the same checked DELETE a single delete makes.
    for (const id of ids) {
      const r = await deleteOne(id);
      if (r.ok) deleted.add(id);
    }
    removeDeletedFromList(deleted);
    const failed = ids.length - deleted.size;
    if (failed > 0) {
      setSelected((current) => new Set([...current].filter((id) => !deleted.has(id))));
      setBulkError(fmt(tm.bulkPartial, { failed, n: ids.length }));
    } else {
      setSelected(new Set());
      setSelecting(false);
      setNotice(fmt(tm.bulkDeleted, { files: fileCount(tf, ids.length) }));
    }
    bulkAfterClose.current = () => {
      const retry = bulkDeleteButton.current;
      const target = failed > 0 && retry && !retry.disabled ? retry : selectButton.current;
      (target ?? searchInput.current ?? uploadTrigger.current ?? libraryRegion.current)?.focus();
    };
    bulkInFlight.current = false;
    setBulkBusy(false);
    setDialog(null);
    await refresh();
  }

  // ── folders ──────────────────────────────────────────────────────────────

  function chooseFolder(id: string | null) {
    if (id === folder) return;
    setFolder(id);
    setNotice(null);
    setError(null);
    setBulkError(null);
    setSelected(new Set());
  }

  async function submitNewFolder(name: string): Promise<FolderError | null> {
    const r = await createFolder(orgId, name);
    if (!r.ok) return r.error;
    setDialog(null);
    setNotice(fmt(tf.created, { name: r.value.name }));
    setFolder(r.value.id);
    setSelected(new Set());
    return null;
  }

  async function submitRename(name: string): Promise<FolderError | null> {
    if (!openFolder) return "not_found";
    const r = await renameFolder(openFolder.id, name);
    if (!r.ok) return r.error;
    setDialog(null);
    setNotice(fmt(tf.renamed, { name: r.value.name }));
    await refresh();
    return null;
  }

  async function confirmDeleteFolder(): Promise<FolderError | null> {
    if (!openFolder) return "not_found";
    const r = await deleteFolder(openFolder.id);
    if (!r.ok) return r.error;
    setDialog(null);
    setNotice(tf.deleted);
    focusNext.current = () => allButton.current;
    if (folder === null) await refresh();
    else setFolder(null);
    return null;
  }

  async function moveSelected(target: string | null, targetName: string | null): Promise<FolderError | null> {
    const ids = [...selected];
    const r = await moveAssets(orgId, target, ids);
    if (!r.ok) {
      if (r.error === "not_found") void refresh();
      return r.error;
    }
    setDialog(null);
    setSelected(new Set());
    setSelecting(false);
    setNotice(
      r.value.moved === 0
        ? tf.movedNone
        : target === null
          ? fmt(tf.movedOut, { n: r.value.moved, files: fileCount(tf, r.value.moved) })
          : fmt(tf.moved, { n: r.value.moved, files: fileCount(tf, r.value.moved), folder: targetName ?? "" }),
    );
    focusNext.current = () => selectButton.current;
    await refresh();
    return null;
  }

  async function createMoveDestination(name: string) {
    const made = await createFolder(orgId, name);
    // A successful create remains visible even if a subsequent move fails.
    if (made.ok) void refresh();
    return made;
  }

  // ── selection, viewer ────────────────────────────────────────────────────

  function openViewer(asset: LibraryAsset, from: HTMLElement) {
    opener.current = from;
    setViewerId(asset.id);
  }

  function closeViewer() {
    // Back to the tile of the file that was showing — after arrowing through
    // five files, that is where the reader is, not where they started.
    const id = viewerId;
    setViewerId(null);
    const tile = id ? tiles.current.get(id) : null;
    if (tile && tile.isConnected) tile.focus();
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** A click in select mode: toggles one file, or with Shift takes everything from the last one clicked. */
  function clickSelect(id: string, shift: boolean) {
    if (shift && anchor.current && anchor.current !== id) {
      const range = selectRange(
        shown.map((a) => a.id),
        anchor.current,
        id,
      );
      setSelected((prev) => new Set([...prev, ...range]));
    } else toggleSelected(id);
    anchor.current = id;
  }

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
    focusNext.current = () => selectButton.current;
  }

  const allShownSelected = shown.length > 0 && shown.every((a) => selected.has(a.id));
  const setFilter = (filter: LibraryView["filter"]) => setView((v) => ({ ...v, filter }));
  const q = data.quota;
  const storageLine =
    q.limitBytes === null
      ? fmt(tm.storageUnknown, { used: formatMediaBytes(q.usedBytes) || "0 KB" })
      : fmt(tm.storageUsed, { used: formatMediaBytes(q.usedBytes) || "0 KB", limit: formatMediaBytes(q.limitBytes) || "0 KB" });
  const usedPct = q.limitBytes ? Math.min(100, Math.round((q.usedBytes / q.limitBytes) * 100)) : null;
  const folderName = (id: string | null | undefined) => (id ? (folderList.find((f) => f.id === id)?.name ?? null) : null);
  const truncatedLine =
    data.truncated && serverQuery === ""
      ? viewCount !== null && viewCount > data.assets.length
        ? fmt(tf.truncatedOf, { shown: data.assets.length, total: viewCount })
        : fmt(tf.truncated, { files: fileCount(tf, data.assets.length) })
      : null;

  const uploadButton = (
    <button
      ref={uploadTrigger}
      type="button"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) input.current?.click();
      }}
      className="btn-primary min-h-11 max-w-full gap-2 px-4 aria-disabled:opacity-50"
    >
      <Upload className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{progress ? fmt(tm.uploading, { name: progress.name, pct: progress.pct }) : tm.upload}</span>
    </button>
  );

  const headingId = `${inputId}-assets`;
  const noticeLine = (
    <p role="status" aria-live="polite" className={notice ? "m-0 text-sm text-[var(--color-ok)]" : "sr-only"} data-library-notice>
      {notice ?? ""}
    </p>
  );

  // Dropping files on the page: the same upload the button makes (handlers are
  // on the window, see the effect above the early return).
  dropGate.current = { allowed: canUpload && !busy && !viewerId && dialog === null, start: (files) => void uploadFiles(files) };

  return (
    <div ref={libraryRegion} tabIndex={-1} className="flex min-w-0 flex-col gap-4" data-media-library>
      {dragging && (
        <div
          aria-hidden
          data-library-drop
          className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-[var(--ns-r-frame)] border-2 border-dashed border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-bg)_88%,transparent)] p-6 text-center text-base font-semibold text-[var(--color-fg)]"
        >
          {uploadFolder ? fmt(tu.dropHereFolder, { folder: uploadFolder.name }) : tu.dropHere}
        </div>
      )}
      {readError}

      <input
        ref={input}
        type="file"
        accept={UPLOAD_ACCEPT}
        hidden
        disabled={busy}
        multiple
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) void uploadFiles(picked);
        }}
      />

      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-start gap-2" data-library-actions>
          {canUpload && uploadButton}
          {queue && queue.i < queue.n && (
            <button
              ref={stopQueueButton}
              type="button"
              aria-disabled={stopping || undefined}
              aria-busy={stopping || undefined}
              onClick={() => {
                if (cancelQueue.current) return;
                cancelQueue.current = true;
                setStopping(true);
              }}
              className="btn-quiet min-h-11 aria-disabled:opacity-50"
            >
              {stopping ? tu.stoppingQueue : tu.cancelQueue}
            </button>
          )}
          {canUpload || usedPct !== null ? <details className="group min-w-0 max-w-xl">
            <summary className="btn-quiet flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 [&::-webkit-details-marker]:hidden">
              <span>{tm.storage}</span>
              <span className="text-xs text-[var(--color-muted)]">{storageLine}</span>
              <ChevronDown className="size-4 shrink-0 group-open:rotate-180" aria-hidden />
            </summary>
            <div className="panel mt-2 flex flex-col gap-2 px-4 py-3 text-xs leading-relaxed text-[var(--color-muted)]">
              {usedPct !== null && (
                <div
                  className="h-1.5 w-56 max-w-full overflow-hidden rounded-[var(--ns-r-frame)] bg-[var(--color-panel-2)]"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={usedPct}
                  aria-label={tm.storage}
                >
                  <div className="h-full bg-[var(--color-primary)]" style={{ width: `${usedPct}%` }} />
                </div>
              )}
              {canUpload && (
                <>
                  <p className="m-0">
                    {tm.accepted}
                    {maxLabel ? ` · ${fmt(tm.maxSize, { max: maxLabel })}` : ""}
                  </p>
                  <p className="m-0">{tm.checkNote}</p>
                  <p className="m-0 pointer-coarse:hidden max-sm:hidden">{tu.dropHint}</p>
                </>
              )}
            </div>
          </details> : (
            <p className="m-0 flex min-h-11 flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{tm.storage}</span>
              <span className="text-xs text-[var(--color-muted)]">{storageLine}</span>
            </p>
          )}
        </div>
        {!canUpload && <p className="m-0 text-xs leading-relaxed text-[var(--color-muted)]">{tm.noHost}</p>}
        {canUpload && !data.host.signing && <p className="m-0 text-xs leading-relaxed text-[var(--color-muted)]">{noSigningHint ?? tm.noSigning}</p>}
        {error && (
          <p role="alert" className="m-0 text-sm text-[var(--color-fail)]">
            {error}
          </p>
        )}
        {batchOutcome && batchOutcome.failures.length > 0 && (
          <div role="alert" className="flex flex-col gap-1 text-sm text-[var(--color-fail)]">
            <p className="m-0">{fmt(tu.someFailed, { failed: batchOutcome.failures.length, n: batchOutcome.attempted })}</p>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
              {batchOutcome.failures.map((f, i) => (
                <li key={i} className="break-words">{f}</li>
              ))}
            </ul>
          </div>
        )}
        {batchOutcome && batchOutcome.notSent > 0 && (
          <p role="status" className="m-0 text-sm text-[var(--color-muted)]">
            {fmt(tu.notSent, { files: fileCount(tf, batchOutcome.notSent) })}
          </p>
        )}
      </div>

      {nothingAtAll ? (
        <section className="panel ns-desk flex flex-col items-center gap-5 px-6 py-14 text-center" data-library-empty>
          <span
            aria-hidden
            className="grid size-14 place-items-center rounded-[var(--ns-r-key)] border border-[var(--color-border)] bg-[var(--color-panel-2)] text-[var(--color-muted)]"
          >
            <Images className="size-6" strokeWidth={1.5} />
          </span>
          <p className="m-0 max-w-[46ch] text-sm font-light leading-relaxed text-[var(--color-muted)]">{canUpload ? tm.empty : tm.emptyNoUpload}</p>
          {/* Always mounted (sr-only while empty): a live region added with its text is often not announced. */}
          {noticeLine}
          <div className="flex flex-wrap items-center justify-center gap-3">
            {/* The other way in: what is made in Create lands here. Never a dead end, even where nothing can be uploaded. */}
            <Link href={channelPath("/create")} className={`${canUpload ? "btn-quiet" : "btn-primary"} inline-flex min-h-11 items-center px-4 text-sm`} data-testid="library-empty-create">
              {tm.emptyCreate}
            </Link>
          </div>
        </section>
      ) : (
        <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
          {foldersOn && foldersState && (
            <FolderRail
              state={foldersState}
              current={folder}
              onSelect={chooseFolder}
              onNew={() => setDialog({ kind: "create" })}
              allRef={allButton}
              newRef={newButton}
              canCreate={canEditFolders}
            />
          )}

          <section className="flex min-w-0 flex-1 flex-col gap-3" aria-labelledby={headingId}>
            {foldersOn ? (
              <div className="flex min-w-0 items-start justify-between gap-3" data-folder-header>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 id={headingId} className="m-0 truncate text-[18px] font-semibold leading-tight text-[var(--color-fg)]" title={openFolder?.name}>
                    {openFolder ? openFolder.name : tf.allFiles}
                  </h2>
                  <span className="text-xs text-[var(--color-muted)]">
                    {[
                      viewCount === null ? null : fileCount(tf, viewCount),
                      openFolder ? (uploadFolder ? tf.uploadsLandHere : tf.uploadsLand) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {openFolder && canEditFolders && (
                  <FolderMenu
                    ref={menuButton}
                    label={tf.actions}
                    renameLabel={tf.rename}
                    deleteLabel={tf.delete}
                    onRename={() => setDialog({ kind: "rename" })}
                    onDelete={() => setDialog({ kind: "delete" })}
                  />
                )}
              </div>
            ) : (
              <h2 id={headingId} className="sr-only">
                {fmt(tm.assets, { n: assets.length })}
              </h2>
            )}

            {noticeLine}

            <ChipRow label={tm.filterLabel} className="flex-wrap">
              {LIBRARY_FILTERS.map((f) => (
                <Chip key={f} pressed={view.filter === f} count={counts[f]} onClick={() => setFilter(f)}>
                  {tm.filters[f]}
                </Chip>
              ))}
            </ChipRow>

            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-0 flex-[1_1_12rem]">
                <span className="sr-only">{tm.search}</span>
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--color-muted)]"
                />
                <input
                  ref={searchInput}
                  type="search"
                  value={view.query}
                  onChange={(e) => setView((v) => ({ ...v, query: e.target.value }))}
                  placeholder={tu.searchPlaceholder}
                  enterKeyHint="search"
                  maxLength={SEARCH_MAX * 2}
                  className="min-h-9 w-full rounded-[var(--ns-r-key)] border border-[var(--ns-rule-strong)] bg-[var(--ns-key)] py-2 pl-9 pr-3 text-base max-sm:min-h-11 pointer-coarse:min-h-11 text-[var(--color-fg)] outline-none placeholder:text-[var(--color-muted)] focus:border-[var(--color-primary)] sm:pointer-fine:text-[13px]"
                />
              </label>
              <label className="min-w-0 max-w-full">
                <span className="sr-only">{tm.sort}</span>
                <select
                  value={view.sort}
                  onChange={(e) => setView((v) => ({ ...v, sort: e.target.value as LibrarySort }))}
                  className="min-h-9 max-w-full rounded-[var(--ns-r-key)] border border-[var(--ns-rule-strong)] bg-[var(--ns-key)] px-3 py-2 text-base max-sm:min-h-11 pointer-coarse:min-h-11 text-[var(--color-fg)] outline-none focus:border-[var(--color-primary)] sm:pointer-fine:text-[13px]"
                >
                  <option value="newest">{tm.sortNewest}</option>
                  <option value="oldest">{tm.sortOldest}</option>
                  <option value="name">{tu.sortName}</option>
                </select>
              </label>
              {!selecting && assets.length > 0 && (
                <button
                  ref={selectButton}
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setBulkError(null);
                    setSelecting(true);
                  }}
                  className="btn-quiet shrink-0"
                >
                  {tm.select}
                </button>
              )}
            </div>

            {checkingDown && (!folder || pending.some(isWaitingForCheck)) && (
              <p role="status" data-pipeline-down className="m-0 text-sm text-[var(--color-warn)]">
                {tm.pipelineDown}
              </p>
            )}
            {truncatedLine && <p className="m-0 text-xs text-[var(--color-muted)]" data-library-truncated>{truncatedLine}</p>}
            <p role="status" className={switching && waitingForSearch ? "m-0 text-xs text-[var(--color-muted)]" : "sr-only"}>
              {switching && waitingForSearch ? tf.searching : ""}
            </p>

            {waitingForSearch || (waitingForView && readFailed) ? null : folderEmpty ? (
              <div className="panel flex flex-col items-center gap-3 px-6 py-10 text-center" data-folder-empty>
                <p className="m-0 max-w-[46ch] text-sm leading-relaxed text-[var(--color-muted)]">
                  {canEditFolders ? tf.emptyFolder : tf.emptyFolderReadOnly}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    focusNext.current = () => allButton.current ?? searchInput.current ?? libraryRegion.current;
                    chooseFolder(null);
                  }}
                  className="btn-quiet"
                >
                  {tf.allFiles}
                </button>
              </div>
            ) : libraryEmpty ? (
              <div className="panel flex flex-col items-center gap-4 px-6 py-10 text-center" data-library-empty-all>
                <p className="m-0 max-w-[46ch] text-sm leading-relaxed text-[var(--color-muted)]">{tf.emptyAll}</p>
              </div>
            ) : nothingShown ? (
              <div className="panel flex flex-col items-center gap-3 px-6 py-10 text-center" data-library-no-match>
                <p className="m-0 text-sm text-[var(--color-muted)]">{switching ? tm.loading : tm.noMatches}</p>
                {isNarrowed(view) && !switching && (
                  <button
                    type="button"
                    onClick={() => {
                      setView((current) => ({ ...current, filter: DEFAULT_VIEW.filter, query: "" }));
                      searchInput.current?.focus();
                    }}
                    className="btn-quiet"
                  >
                    {tm.showAll}
                  </button>
                )}
              </div>
            ) : (
              <div aria-busy={switching || undefined} className={`transition-opacity ${switching ? "opacity-60" : ""}`}>
                <ContactSheet label={tm.title} min={MIN_TILE_PX}>
                  {progress && (
                    <Frame aspect="1 / 1" data-upload-local body={<span className="block truncate text-sm" title={progress.name}>{progress.name}</span>}>
                      <div className="flex h-full w-full flex-col items-center justify-center gap-3 border border-dashed border-[var(--ns-amber)] p-4 text-center text-[var(--ns-on-film)]">
                        <Upload className="size-6 text-[var(--ns-amber)]" strokeWidth={1.5} aria-hidden />
                        <span className="text-xs">{fmt(tm.uploadingCard, { pct: progress.pct })}</span>
                        {queue && <span className="text-xs opacity-80">{fmt(tu.queue, queue)}</span>}
                        <div
                          className="h-1 w-full max-w-[8rem] overflow-hidden rounded-[1px] bg-[color-mix(in_srgb,var(--ns-on-film)_25%,transparent)]"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={progress.pct}
                          aria-label={progress.name}
                        >
                          <div className="h-full bg-[var(--ns-amber)] transition-[width]" style={{ width: `${progress.pct}%` }} />
                        </div>
                      </div>
                    </Frame>
                  )}
                  {pending.map((u) => (
                    <UploadCard
                      key={u.id}
                      upload={u}
                      checkingDown={checkingDown}
                      dismissing={dismissing === u.id}
                      locked={dismissing !== null}
                      dismissError={dismissError?.id === u.id ? dismissError.message : null}
                      onDismiss={(trigger) => void dismissUpload(u, trigger)}
                    />
                  ))}
                  {shown.map((a) => {
                    const Icon = KIND_ICON[a.kind];
                    const name = a.name ?? tm.kinds[a.kind];
                    const isSelected = selected.has(a.id);
                    const previewNoteId = a.thumbUrl ? undefined : `library-preview-note-${encodeURIComponent(a.id)}`;
                    const duration = a.kind === "video" || a.kind === "audio" ? formatDuration(a.durationS) : "";
                    // In All files a tile says which folder it is in.
                    const where = folder === null ? folderName(a.folderId) : null;
                    const date = a.createdAt ? day(a.createdAt) : "";
                    return (
                      <Frame
                        key={a.id}
                        data-asset-kind={a.kind}
                        aspect="1 / 1"
                        selected={isSelected}
                        edge={[tm.kinds[a.kind], duration, formatMediaBytes(a.bytes)]}
                        body={
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-[1_1_6rem]">
                              <span className="block truncate text-sm text-[var(--color-fg)]" title={name}>
                                {name}
                              </span>
                              <span className="block truncate text-xs text-[var(--color-muted)]">
                                {[where, date].filter(Boolean).join(" · ")}
                              </span>
                            </div>
                            {!selecting && isImproveKind(a.kind) && (
                              <ImproveWithAi
                                assetId={a.id}
                                kind={a.kind}
                                durationS={a.durationS}
                                name={a.name}
                                available={aiTools}
                                models={aiModels}
                                orgId={orgId}
                                variant="icon"
                                className="tap-icon press grid size-9 shrink-0 place-items-center rounded-[var(--ns-r-key)] border border-[var(--ns-rule-strong)] bg-[var(--ns-key)] text-[var(--color-fg)] max-sm:size-11 pointer-coarse:size-11"
                              />
                            )}
                          </div>
                        }
                      >
                        <button
                          type="button"
                          ref={(el) => {
                            if (el) tiles.current.set(a.id, el);
                            else tiles.current.delete(a.id);
                          }}
                          onClick={(e) => (selecting ? clickSelect(a.id, e.shiftKey) : openViewer(a, e.currentTarget))}
                          aria-pressed={selecting ? isSelected : undefined}
                          aria-label={fmt(selecting ? tm.selectItem : tm.openItem, { name })}
                          aria-describedby={previewNoteId}
                          className="press absolute inset-0 block h-full w-full text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--ns-cue)]"
                        >
                          {a.thumbUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element -- a signed, short-lived same-origin link; next/image would re-host it
                            <img src={a.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
                          ) : (
                            <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-2 text-center text-[var(--ns-on-film)] opacity-70">
                              <Icon className="size-7" strokeWidth={1.25} aria-hidden />
                              <span id={previewNoteId} className="max-w-full text-xs [overflow-wrap:anywhere]">{tm.noPreview}</span>
                            </span>
                          )}
                          {selecting && (
                            <span
                              aria-hidden
                              className={`absolute right-2 top-2 grid size-6 place-items-center rounded-[var(--ns-r-chip)] border-2 ${
                                isSelected
                                  ? "border-[var(--ns-amber)] bg-[var(--ns-amber)] text-[var(--ns-film)]"
                                  : "border-[var(--ns-on-film)] bg-[color-mix(in_srgb,var(--ns-film)_60%,transparent)]"
                              }`}
                            >
                              {isSelected && <Check className="size-3.5" strokeWidth={3} />}
                            </span>
                          )}
                        </button>

                      </Frame>
                    );
                  })}
                </ContactSheet>
              </div>
            )}

            {selecting ? (
              <div
                ref={barRef}
                data-bottom-bar
                className={`panel ${barSpace === null ? "static max-lg:max-w-[calc(100vw-2rem)]" : "fixed lg:sticky"} inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 flex flex-wrap items-center justify-between gap-3 px-4 py-3 lg:inset-x-auto lg:bottom-3`}
                // Inline: .panel's own (unlayered) rules would beat a utility, and a bar that floats over tiles must be solid.
                style={{ background: "var(--color-panel)", borderColor: "var(--ns-rule-strong)", boxShadow: "0 -8px 20px color-mix(in srgb, var(--color-fg) 14%, transparent)" }}
                data-library-selection
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-3">
                  <div className="min-w-0" role="status" aria-live="polite" aria-atomic="true">
                    <div className="text-sm font-semibold">{fmt(tm.selectedCount, { n: selected.size })}</div>
                    {comparisonHint && (
                      <div id={comparisonHintId} className="mt-0.5 text-xs leading-snug text-[var(--color-muted)]">
                        {comparisonHint}
                      </div>
                    )}
                  </div>
                  {shown.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelected(allShownSelected ? new Set() : new Set(shown.map((a) => a.id)))}
                      className="inline-flex min-h-11 items-center px-1 text-sm text-[var(--color-primary)] underline-offset-4 hover:underline lg:min-h-9"
                    >
                      {allShownSelected ? tf.clearSelection : tf.selectAll}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button ref={compareButton} type="button" className="btn-quiet" disabled={!compareReady?.ok}
                    aria-describedby={comparisonHint ? comparisonHintId : undefined}
                    onClick={() => {
                      if (!compareReady?.ok) return;
                      setComparison({ ids: [compareReady.left.id, compareReady.right.id], origin: comparisonOrigin });
                    }}>
                    {tm.comparison.action}
                  </button>
                  {foldersOn && canEditFolders && (
                    <button
                      ref={moveButton}
                      type="button"
                      disabled={selected.size === 0}
                      onClick={() => {
                        setNotice(null);
                        setDialog({ kind: "move" });
                      }}
                      className="btn-primary disabled:opacity-40"
                    >
                      <FolderInput className="size-4" aria-hidden />
                      {tf.moveTo}
                    </button>
                  )}
                  <button
                    ref={bulkDeleteButton}
                    type="button"
                    disabled={selected.size === 0}
                    onClick={() => setDialog({ kind: "bulk-delete" })}
                    className="btn-quiet btn-danger-quiet disabled:opacity-40"
                  >
                    {fmt(tm.deleteSelected, { n: selected.size })}
                  </button>
                  <button type="button" onClick={stopSelecting} className="btn-quiet">
                    {tm.selectDone}
                  </button>
                </div>
                {bulkError && <p role="alert" className="m-0 w-full text-sm text-[var(--color-fail)]">{bulkError}</p>}
                <p className="m-0 w-full text-xs text-[var(--color-muted)] max-sm:hidden pointer-coarse:hidden">{tu.selectionHint}</p>
              </div>
            ) : null}
            {/* A phone's bar is fixed above the tab bar: keep the last row of tiles clear of it. */}
            {selecting && barSpace !== null && <div aria-hidden className="lg:hidden" style={{ height: barSpace }} />}
          </section>
        </div>
      )}

      {comparisonInput?.ok && (
        <SavedAssetComparison
          left={comparisonInput.left}
          right={comparisonInput.right}
          labels={{ ...tm.comparison, version: (n) => fmt(tm.comparison.version, { n }) }}
          onDismiss={closeComparison}
          opener={compareButton}
          afterClose={comparisonAfterClose}
        />
      )}

      {viewerId && viewerIndex >= 0 && (
        <MediaViewer
          items={shown}
          index={viewerIndex}
          onNavigate={(i) => setViewerId(shown[i]?.id ?? null)}
          onClose={closeViewer}
          onDelete={removeFromViewer}
          opener={opener}
          folderName={foldersOn ? folderName : undefined}
          orgId={orgId}
          aiTools={aiTools}
          aiModels={aiModels}
          imageEditor={imageEditor}
        />
      )}

      {dialog?.kind === "bulk-delete" && (
        <LibraryDialog
          title={fmt(tm.deleteSelectedTitle, { files: fileCount(tf, selected.size) })}
          description={tm.deleteSelectedConfirm}
          onClose={() => setDialog(null)}
          opener={bulkDeleteButton}
          initialFocus={bulkCancelButton}
          afterClose={bulkAfterClose}
          closeLabel={tm.viewer.close}
          busy={bulkBusy}
          footer={
            <>
              <button ref={bulkCancelButton} type="button" disabled={bulkBusy} onClick={() => setDialog(null)} className="btn-quiet">
                {tm.cancel}
              </button>
              <button
                type="button"
                disabled={selected.size === 0 && !bulkBusy}
                aria-disabled={bulkBusy || undefined}
                aria-busy={bulkBusy || undefined}
                onClick={() => void removeSelected()}
                className="btn-danger min-h-11 aria-disabled:opacity-40"
              >
                {bulkBusy ? tm.deleting : fmt(tm.deleteSelected, { n: selected.size })}
              </button>
            </>
          }
        />
      )}

      {canEditFolders && dialog?.kind === "create" && (
        <FolderNameDialog mode="create" onSubmit={submitNewFolder} onClose={() => setDialog(null)} opener={newButton} />
      )}
      {canEditFolders && dialog?.kind === "rename" && openFolder && (
        <FolderNameDialog
          mode="rename"
          initialName={openFolder.name}
          onSubmit={submitRename}
          onClose={() => setDialog(null)}
          opener={menuButton}
        />
      )}
      {canEditFolders && dialog?.kind === "delete" && openFolder && (
        <DeleteFolderDialog
          name={openFolder.name}
          count={openFolder.count}
          onConfirm={confirmDeleteFolder}
          onClose={() => setDialog(null)}
          opener={menuButton}
        />
      )}
      {canEditFolders && dialog?.kind === "move" && (
        <MoveSheet
          count={selected.size}
          folders={folderList}
          here={commonFolder(assets, selected)}
          onMove={moveSelected}
          onCreateFolder={createMoveDestination}
          onClose={() => setDialog(null)}
          opener={moveButton}
        />
      )}
    </div>
  );
}

/**
 * An upload that is not in the library yet: on its way, waiting for the
 * server's check, being checked, refused or expired — said plainly on a card
 * the shape of the tiles it will become.
 */
function UploadCard({
  upload: u,
  checkingDown,
  dismissing,
  locked,
  dismissError,
  onDismiss,
}: {
  upload: MediaUpload;
  checkingDown: boolean;
  dismissing: boolean;
  /** Another card is being dismissed: one at a time keeps focus and the notice unambiguous. */
  locked: boolean;
  dismissError: string | null;
  onDismiss: (trigger: HTMLButtonElement) => void;
}) {
  const { t } = useI18n();
  const tm = t.media;
  const dismissErrorId = useId();
  const kind = guessUploadKind(u.name);
  const Icon = kind ? KIND_ICON[kind] : Upload;
  const reason = knownUploadReason(u.reason);
  const failed = u.status === "rejected" || u.status === "expired";
  const paused = checkingDown && isWaitingForCheck(u);
  return (
    <Frame
      aspect="1 / 1"
      data-upload-status={paused ? "paused" : u.status}
      edge={[formatMediaBytes(u.bytes)]}
      body={
        <>
          <span className="block truncate text-sm" title={u.name}>
            {u.name}
          </span>
          {isDismissable(u) && (
            // btn-quiet is 44px high on every screen; the accessible name contains the visible word (label in name).
            <button
              type="button"
              data-dismiss-id={u.id}
              onClick={(event) => onDismiss(event.currentTarget)}
              // aria-disabled, not disabled: a disabled button drops keyboard focus, and a failed try must leave it where it was.
              aria-disabled={locked}
              aria-busy={dismissing || undefined}
              aria-describedby={dismissError ? dismissErrorId : undefined}
              aria-label={fmt(tm.dismissItem, { name: u.name })}
              className={`btn-quiet mt-1.5 w-full ${locked ? "opacity-50" : ""}`}
            >
              {dismissing ? tm.dismissing : tm.dismiss}
            </button>
          )}
          {dismissError && isDismissable(u) && (
            <p id={dismissErrorId} role="alert" className="m-0 mt-1.5 break-words text-xs leading-relaxed text-[var(--color-fail)]">
              {dismissError}
            </p>
          )}
        </>
      }
    >
      <div
        className={`flex h-full w-full flex-col items-center justify-center gap-2.5 border border-dashed p-3 text-center ${
          failed ? "border-[var(--ns-tally)]" : "border-[color-mix(in_srgb,var(--ns-on-film)_40%,transparent)]"
        }`}
      >
        <Icon className={`size-6 ${failed ? "text-[var(--ns-tally)]" : "text-[var(--ns-on-film)]"}`} strokeWidth={1.5} aria-hidden />
        {paused ? (
          <StatusPill tone="warn" label={tm.status.paused} />
        ) : (
          <StatusPill tone={STATUS_TONE[u.status]} label={tm.status[u.status]} live={isUploadInFlight(u)} />
        )}
        {failed && (
          <span className="line-clamp-4 text-xs leading-snug text-[var(--ns-on-film)] opacity-80">
            {reason ? tm.reasons[reason] : tm.reasons.other}
          </span>
        )}
      </div>
    </Frame>
  );
}
