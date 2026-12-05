import {
  AudioLines,
  Captions,
  Clapperboard,
  Crop,
  Eraser,
  Expand,
  FileText,
  Film,
  Image as ImageIcon,
  Languages,
  Maximize2,
  Mic,
  Music,
  Pencil,
  Scissors,
  SunMedium,
  Wand2,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  t2i: ImageIcon,
  edit: Pencil,
  t2v: Film,
  i2v: Clapperboard,
  tts: Mic,
  sfx: Music,
  upscale: Maximize2,
  remove_bg: Scissors,
  voice_change: AudioLines,
  dub: Languages,
  video_upscale: Maximize2,
  describe: FileText,
  captions: Captions,
  expand: Expand,
  relight: SunMedium,
  erase: Eraser,
  video_edit: Wand2,
  video_reframe: Crop,
  video_remove_bg: Scissors,
};

/** A model's capabilities as small icons, each with its name for a screen reader and on hover: an icon alone is a guess. */
export function CapabilityIcons({ caps, labels }: { caps: readonly string[]; labels: Readonly<Record<string, string>> }) {
  if (caps.length === 0) return null;
  return (
    <span className="mh-caps">
      {caps.map((c) => {
        const Icon = ICONS[c] ?? Wand2;
        const label = labels[c] ?? c;
        return (
          <span key={c} className="mh-cap" title={label}>
            <Icon aria-hidden size={13} />
            <span className="sr-only">{label}</span>
          </span>
        );
      })}
    </span>
  );
}
