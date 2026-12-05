"use client";

import { useCallback, useState } from "react";
import { ImageOff, Palette, Plus, UserRound } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useConfirm } from "@/components/feedback/ConfirmDialog";
import { ContactSheet, Frame } from "@/components/ui/ContactSheet";
import { Chip } from "@/components/ui/Chip";
import { StyleEditorSheet, type EditorTarget } from "@/components/studio/StyleEditorSheet";
import {
  CHARACTER_LIMITS,
  KIT_LIMITS,
  coverOf,
  missingCount,
  type Character,
  type StyleKit,
  type StyleReference,
} from "@/lib/style-kits";

/**
 * The Studio's two library-built sections (migration 0047): style kits and
 * characters, each a grid of cards with a create / edit sheet and a confirmed
 * delete. With one channel in view, a kit can be made that channel's default
 * look.
 *
 * Everything goes through /api/style-kits and /api/characters under the
 * member's session. Nothing here generates, renders, spends or publishes, and
 * nothing reads a kit during a run yet.
 */
export function StyleSections({
  orgId,
  canEdit,
  initialKits,
  initialCharacters,
  channelId,
  channelKitId,
  libraryHref,
}: {
  orgId: string;
  canEdit: boolean;
  initialKits: StyleKit[];
  initialCharacters: Character[];
  /** The scoped channel, or null with "All channels" in view. */
  channelId: string | null;
  /** That channel's default kit, when it has one. */
  channelKitId: string | null;
  libraryHref: string;
}) {
  const { t } = useI18n();
  const ts = t.styleKits;
  const [kits, setKits] = useState(initialKits);
  const [characters, setCharacters] = useState(initialCharacters);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [attached, setAttached] = useState<string | null>(channelKitId);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ section: "kit" | "character"; text: string } | null>(null);
  const { confirm, dialog } = useConfirm();

  const refreshKits = useCallback(async () => {
    try {
      const res = await fetch(`/api/style-kits?org=${encodeURIComponent(orgId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("read");
      setKits(((await res.json()) as { kits: StyleKit[] }).kits ?? []);
    } catch {
      setNotice({ section: "kit", text: ts.readFailed });
    }
  }, [orgId, ts.readFailed]);

  const refreshCharacters = useCallback(async () => {
    try {
      const res = await fetch(`/api/characters?org=${encodeURIComponent(orgId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("read");
      setCharacters(((await res.json()) as { characters: Character[] }).characters ?? []);
    } catch {
      setNotice({ section: "character", text: ts.readFailed });
    }
  }, [orgId, ts.readFailed]);

  async function remove(target: { mode: "kit"; item: StyleKit } | { mode: "character"; item: Character }) {
    const isKit = target.mode === "kit";
    const ok = await confirm({
      title: isKit ? ts.deleteKitTitle : ts.deleteCharTitle,
      message: fmt(isKit ? ts.deleteKitMessage : ts.deleteCharMessage, { name: target.item.name }),
      confirmLabel: ts.delete,
      cancelLabel: ts.cancel,
    });
    if (!ok) return;
    setBusy(target.item.id);
    setNotice(null);
    try {
      const res = await fetch(`${isKit ? "/api/style-kits" : "/api/characters"}/${target.item.id}`, { method: "DELETE" });
      // Already gone is the outcome that was asked for.
      if (!res.ok && res.status !== 404) throw new Error("delete");
      if (isKit) {
        setKits((k) => k.filter((x) => x.id !== target.item.id));
        if (attached === target.item.id) setAttached(null);
      } else {
        setCharacters((c) => c.filter((x) => x.id !== target.item.id));
      }
    } catch {
      setNotice({ section: target.mode, text: ts.deleteFailed });
    } finally {
      setBusy(null);
    }
  }

  async function attach(kitId: string | null) {
    if (!channelId) return;
    setBusy(kitId ?? attached);
    setNotice(null);
    try {
      const res = await fetch("/api/style-kits/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel_id: channelId, kit_id: kitId }),
      });
      if (!res.ok) throw new Error("attach");
      setAttached(kitId);
    } catch {
      setNotice({ section: "kit", text: ts.attachFailed });
    } finally {
      setBusy(null);
    }
  }

  function onSaved() {
    const mode = editor?.mode;
    setEditor(null);
    setNotice(null);
    if (mode === "kit") void refreshKits();
    else void refreshCharacters();
  }

  const newKit = canEdit ? () => setEditor({ mode: "kit", item: null }) : undefined;
  const newCharacter = canEdit ? () => setEditor({ mode: "character", item: null }) : undefined;

  return (
    <>
      {/* Style kits */}
      <section className="g3-section" aria-labelledby="style-kits-title">
        <SectionHead
          id="style-kits-title"
          title={ts.kitsTitle}
          hint={fmt(ts.kitsHint, { min: KIT_LIMITS.minRefs, max: KIT_LIMITS.maxRefs })}
          action={ts.newKit}
          onAction={newKit}
          disabled={kits.length >= KIT_LIMITS.perOrg}
          primary
        />
        {canEdit && !channelId && kits.length > 0 && <p className="g3-sub m-0">{ts.pickChannelForKit}</p>}
        {notice?.section === "kit" && <Notice text={notice.text} />}
        {kits.length === 0 ? (
          <EmptyCard icon="kit" text={canEdit ? ts.emptyKits : ts.emptyKitsReadOnly} action={ts.newKit} onAction={newKit} />
        ) : (
          <ContactSheet min={220} label={ts.kitsTitle}>
            {kits.map((k, i) => {
              const isDefault = attached === k.id;
              return (
                  <Card
                    key={k.id}
                    n={i + 1}
                    references={k.references}
                    title={k.name}
                    subtitle={k.description}
                    badge={isDefault ? ts.channelDefault : null}
                    canEdit={canEdit}
                    busy={busy === k.id}
                    onEdit={() => setEditor({ mode: "kit", item: k })}
                    onDelete={() => void remove({ mode: "kit", item: k })}
                    extra={
                      channelId ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void attach(isDefault ? null : k.id)}
                          aria-pressed={isDefault}
                          className="btn-quiet w-full disabled:opacity-50"
                        >
                          {isDefault ? ts.removeFromChannel : ts.useForChannel}
                        </button>
                      ) : null
                    }
                  />
              );
            })}
          </ContactSheet>
        )}
      </section>

      {/* Characters */}
      <section className="g3-section" aria-labelledby="characters-title">
        <SectionHead
          id="characters-title"
          title={ts.charsTitle}
          hint={fmt(ts.charsHint, { min: CHARACTER_LIMITS.minRefs, max: CHARACTER_LIMITS.maxRefs })}
          action={ts.newChar}
          onAction={newCharacter}
          disabled={characters.length >= CHARACTER_LIMITS.perOrg}
        />
        {notice?.section === "character" && <Notice text={notice.text} />}
        {characters.length === 0 ? (
          <EmptyCard
            icon="character"
            text={canEdit ? ts.emptyChars : ts.emptyCharsReadOnly}
            action={ts.newChar}
            onAction={newCharacter}
          />
        ) : (
          <ContactSheet min={220} label={ts.charsTitle}>
            {characters.map((c, i) => (
                <Card
                  key={c.id}
                  n={i + 1}
                  references={c.references}
                  title={`@${c.name}`}
                  mono
                  subtitle={c.description}
                  badge={c.kind === "product" ? ts.kindProduct : ts.kindCharacter}
                  quietBadge
                  canEdit={canEdit}
                  busy={busy === c.id}
                  onEdit={() => setEditor({ mode: "character", item: c })}
                  onDelete={() => void remove({ mode: "character", item: c })}
                />
            ))}
          </ContactSheet>
        )}
      </section>

      {canEdit && editor && (
        <StyleEditorSheet
          key={`${editor.mode}:${editor.item?.id ?? "new"}`}
          target={editor}
          orgId={orgId}
          libraryHref={libraryHref}
          onClose={() => setEditor(null)}
          onSaved={onSaved}
        />
      )}
      {canEdit && dialog}
    </>
  );
}

function SectionHead({
  id,
  title,
  hint,
  action,
  onAction,
  disabled,
  primary = false,
}: {
  id: string;
  title: string;
  hint: string;
  action: string;
  onAction?: () => void;
  disabled: boolean;
  /** The page's one filled key. */
  primary?: boolean;
}) {
  return (
    <div className="g3-head">
      <div className="min-w-0 flex-1 basis-64">
        <h2 id={id} className="t-panel">
          {title}
        </h2>
        {onAction && <p className="g3-hint">{hint}</p>}
      </div>
      {onAction && (
        <button
          type="button"
          onClick={onAction}
          disabled={disabled}
          className={`disabled:opacity-50 ${primary ? "btn-primary" : "btn-quiet"} inline-flex items-center gap-1.5 text-sm`}
        >
          <Plus aria-hidden className="size-4" />
          {action}
        </button>
      )}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <p role="alert" className="text-sm" style={{ color: "var(--color-fail)" }}>
      {text}
    </p>
  );
}

function EmptyCard({
  icon,
  text,
  action,
  onAction,
}: {
  icon: "kit" | "character";
  text: string;
  action: string;
  onAction?: () => void;
}) {
  const Icon = icon === "kit" ? Palette : UserRound;
  return (
    <div className="g3-empty">
      <Icon aria-hidden className="size-6 text-[var(--color-muted)]" strokeWidth={1.5} />
      <p className="m-0 max-w-[46ch] text-base text-[var(--color-muted)]">{text}</p>
      {onAction && (
        <button type="button" onClick={onAction} className="disabled:opacity-50 btn-quiet text-sm">
          {action}
        </button>
      )}
    </div>
  );
}

function Card({
  n,
  references,
  title,
  mono,
  subtitle,
  badge,
  quietBadge,
  canEdit,
  busy,
  onEdit,
  onDelete,
  extra,
}: {
  n: number;
  references: StyleReference[];
  title: string;
  mono?: boolean;
  subtitle: string;
  badge: string | null;
  quietBadge?: boolean;
  canEdit: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  extra?: React.ReactNode;
}) {
  const { t } = useI18n();
  const ts = t.styleKits;
  const cover = coverOf(references);
  const missing = missingCount(references);
  return (
    <Frame
      number={String(n).padStart(2, "0")}
      aspect="4 / 3"
      selected={Boolean(badge && !quietBadge)}
      aria-busy={busy}
      body={
        <div className="flex h-full flex-col gap-1.5">
          <div className="flex items-start justify-between gap-2">
            <h3 className={`m-0 min-w-0 truncate text-base font-semibold text-[var(--color-fg)] ${mono ? "mono" : ""}`} title={title}>
              {title}
            </h3>
            {badge && (
              <Chip plain tone={quietBadge ? undefined : "lit"} className="shrink-0">
                {badge}
              </Chip>
            )}
          </div>
          {subtitle && <p className="m-0 line-clamp-2 text-sm text-[var(--color-muted)]">{subtitle}</p>}
          <p className="tnum m-0 text-sm text-[var(--color-muted)]">
            {fmt(ts.imagesCount, { n: references.length - missing })}
            {missing > 0 && <span style={{ color: "var(--color-warn)" }}> · {fmt(ts.missingRefs, { n: missing })}</span>}
          </p>
          {canEdit && (
            <div className="mt-auto flex flex-col gap-2 pt-2">
              {extra}
              <div className="flex gap-2">
                <button type="button" onClick={onEdit} disabled={busy} className="btn-quiet flex-1 text-sm disabled:opacity-50">
                  {ts.edit}
                </button>
                <button
                  type="button"
                  onClick={onDelete}
                  disabled={busy}
                  className="btn-quiet flex-1 text-sm disabled:opacity-50"
                  style={{ color: "var(--color-fail)" }}
                >
                  {ts.delete}
                </button>
              </div>
            </div>
          )}
        </div>
      }
    >
      {cover?.thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cover.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="grid h-full w-full place-items-center gap-1 text-sm text-[var(--ns-on-film)]">
          <ImageOff aria-hidden className="size-5 opacity-70" />
          {ts.noPreview}
        </span>
      )}
    </Frame>
  );
}
