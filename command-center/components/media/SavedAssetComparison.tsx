"use client";

import { useId, useState, type RefObject } from "react";
import { LibraryDialog } from "./LibraryDialog";

/** Explicit saved images to inspect; matching names or version numbers imply no lineage. */
export interface ComparisonAsset {
  readonly id: string;
  readonly name: string | null;
  readonly version: number;
  readonly previewUrl: string | null;
}

export interface ComparisonLabels {
  readonly title: string;
  readonly left: string;
  readonly right: string;
  readonly unnamed: string;
  readonly unavailable: string;
  readonly dismiss: string;
  readonly version: (version: number) => string;
}

function Preview({ url, name, unavailable }: { url: string | null; name: string; unavailable: string }) {
  const [failed, setFailed] = useState(false);
  return url?.trim() && !failed ? (
    // eslint-disable-next-line @next/next/no-img-element -- caller supplies the preview; no image loader or read here.
    <img src={url} alt={name} onError={() => setFailed(true)} className="block aspect-[4/3] w-full object-contain" />
  ) : (
    <p role="status" className="m-0 grid aspect-[4/3] place-items-center p-2 text-center text-sm text-[var(--color-muted)] [overflow-wrap:anywhere]">
      {unavailable}
    </p>
  );
}

function ComparisonFigure({ asset, side, labels }: { asset: ComparisonAsset; side: string; labels: ComparisonLabels }) {
  const captionId = useId();
  const name = asset.name?.trim() ? asset.name : labels.unnamed;
  return (
    <figure aria-labelledby={captionId} className="m-0 flex min-w-0 flex-col gap-2">
      <div className="overflow-hidden rounded-[var(--ns-r-key)] border border-[var(--color-border)] bg-[var(--color-panel-2)]">
        <Preview key={`${asset.id}:${asset.previewUrl ?? ""}`} url={asset.previewUrl} name={name} unavailable={labels.unavailable} />
      </div>
      <figcaption id={captionId} className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
        <span className="text-sm text-[var(--color-muted)]">{side}</span>
        <span className="font-medium">{name}</span>
        <span className="text-sm text-[var(--color-muted)]">{labels.version(asset.version)}</span>
      </figcaption>
    </figure>
  );
}

/** Read-only comparison. The caller owns the pair and when the dialog opens. */
export function SavedAssetComparison({ left, right, labels, onDismiss, opener, afterClose }: {
  left: ComparisonAsset;
  right: ComparisonAsset;
  labels: ComparisonLabels;
  onDismiss: () => void;
  opener?: RefObject<HTMLElement | null>;
  afterClose?: RefObject<(() => void) | null>;
}) {
  return (
    <LibraryDialog
      title={labels.title}
      closeLabel={labels.dismiss}
      scrollLabel={labels.title}
      desktopWidth={840}
      opener={opener}
      afterClose={afterClose}
      onClose={onDismiss}
      testId="library-comparison"
    >
      <div className="grid min-w-0 grid-cols-2 gap-3 pb-4 sm:gap-5">
        <ComparisonFigure asset={left} side={labels.left} labels={labels} />
        <ComparisonFigure asset={right} side={labels.right} labels={labels} />
      </div>
    </LibraryDialog>
  );
}
