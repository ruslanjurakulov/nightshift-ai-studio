/**
 * The download buttons of a finished file (stream S2): the original master and
 * its preview are always two different buttons. English is the source of
 * truth; ru.ts and uz.ts are typed against it.
 */
export const assetDownloadEn = {
  original: "Download original",
  size: "{w}×{h}",
  originalHint: "The full-quality file, exactly as it was made.",
  preview: "Preview",
  previewHint: "A lighter copy for a quick look (480p for a video). It is not the file to publish.",
  captions: "Subtitles (SRT)",
  webvtt: "Subtitles (WebVTT)",
  /** A film master's "no captions": it has no export, so the export's sentence would name the wrong thing. */
  noFilmCaptions: "This film has no subtitle file to download.",
  /** A film's captions file purged from storage: there is no export to make again, and finished-film subtitles cannot be remade yet. */
  filmCaptionsGone: "The film's subtitle file was removed from storage. The video itself still downloads. Subtitles for a finished film cannot be made again yet.",
  checking: "Preparing…",
  newTab: "(opens in a new tab)",
  retry: "Try again",
  signIn: "Sign in",
  backToLibrary: "Back to the library",
  errors: {
    unauthorized: "You are signed out. Sign in again to download.",
    not_found: "This file is no longer in your library.",
    gone: "The file was removed from storage. Export it again to get a new one.",
    media_unavailable: "Files are served only by the Nightshift app on its own server. Open Nightshift there to download this file.",
    no_captions: "This export has no subtitles.",
    no_preview: "This file has no preview yet.",
    captions_unreadable: "The film's subtitle file is damaged, so it cannot be turned into SRT. The video itself still downloads. Subtitles for a finished film cannot be made again yet.",
    server: "The server could not prepare the file just now. Try again in a minute.",
    failed: "The download could not start. Check your connection and try again.",
  },
};

export type AssetDownloadDictionary = typeof assetDownloadEn;
export type AssetDownloadError = keyof AssetDownloadDictionary["errors"];
