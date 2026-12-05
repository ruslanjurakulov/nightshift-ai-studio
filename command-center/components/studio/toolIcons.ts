import { AudioLines, AudioWaveform, Clapperboard, MicVocal, Eraser, Expand, Film, Image as ImageIcon, Languages, Mic, MonitorUp, Play, ScanText, Scissors, SquareDashedMousePointer, SunMedium, Video, Wand2, ZoomIn, type LucideIcon } from "lucide-react";
import type { StudioCapability } from "@/lib/creative/studio";

/** One mark per Studio tool, shared by the tabs, the templates and the result cards. */
export const TOOL_ICONS: Record<StudioCapability, LucideIcon> = {
  t2i: ImageIcon,
  t2v: Film,
  tts: Mic,
  edit: Wand2,
  i2v: Play,
  upscale: ZoomIn,
  remove_bg: Scissors,
  voice_change: AudioLines,
  dub: Languages,
  video_upscale: MonitorUp,
  describe: ScanText,
  expand: Expand,
  relight: SunMedium,
  erase: Eraser,
  video_edit: Clapperboard,
  video_reframe: Video,
  video_remove_bg: SquareDashedMousePointer,
  sfx: AudioWaveform,
  // 0284: a video drawn over the person's own voice.
  voice_explainer: MicVocal,
};
