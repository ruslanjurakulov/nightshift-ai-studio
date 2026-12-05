"""Which ElevenLabs model speaks which language: one table, read before anything spends.

Why this exists
---------------
The default narration model is ``eleven_multilingual_v2``. ElevenLabs' own model
page does not list Uzbek for it, so an Uzbek channel would get Uzbek text read
by a model that does not claim to speak Uzbek. Nothing fails. The video just
sounds wrong, and with auto publish on the audience hears it first. That is a
silent quality downgrade (CLAUDE.md rule 4), so the run stops instead.

What was verified, and only that
--------------------------------
Source: https://elevenlabs.io/docs/overview/models, read 2026-11-14. Only
``uz``, ``ru`` and ``en`` were checked against that page for each model below.
A language outside these three is *not known* here. :func:`speaks` answers None
for it, never True. The Command Center keeps the same table in
``command-center/lib/ttsLanguages.ts``, and ``tests/test_tts_languages.py`` keeps
the two equal.

* Uzbek (uz) is listed for eleven_v4, eleven_v4_turbo, eleven_v3,
  eleven_v3_conversational and eleven_ttv_v3.
* Uzbek is NOT listed for eleven_multilingual_v2, eleven_flash_v2_5,
  eleven_turbo_v2_5 (deprecated: equivalent to Flash v2.5),
  eleven_multilingual_sts_v2 or eleven_multilingual_ttv_v2.
* Russian and English are listed for all of them.

Stdlib only, no side effects: main.py's preflight and the creative adapters
import it before anything heavy.
"""

from __future__ import annotations

import re
from typing import Optional

SOURCE_URL = "https://elevenlabs.io/docs/overview/models"
SOURCE_READ_ON = "2026-11-14"

#: The languages these lists were checked for. A code outside this set is unknown.
VERIFIED_LANGUAGES = ("uz", "ru", "en")

#: vendor model id -> the VERIFIED_LANGUAGES the docs page lists for it.
MODEL_LANGUAGES: dict[str, tuple[str, ...]] = {
    "eleven_v4": ("uz", "ru", "en"),
    "eleven_v4_turbo": ("uz", "ru", "en"),
    "eleven_v3": ("uz", "ru", "en"),
    "eleven_v3_conversational": ("uz", "ru", "en"),
    "eleven_ttv_v3": ("uz", "ru", "en"),
    "eleven_multilingual_v2": ("ru", "en"),
    "eleven_flash_v2_5": ("ru", "en"),
    "eleven_turbo_v2_5": ("ru", "en"),
    "eleven_multilingual_sts_v2": ("ru", "en"),
    "eleven_multilingual_ttv_v2": ("ru", "en"),
}

#: Vendor models that take ``language_code`` in a TTS or Text to Dialogue body, which "enforces language and normalisation".
#: Without it a v3/v4 model guesses the language from the text, and Uzbek in Latin letters can be read with another
#: language's numbers and stress: the quiet downgrade rule 4 forbids. Sources, read 2026-11-22:
#: https://elevenlabs.io/docs/api-reference/text-to-speech/convert ("not supported for multilingual_v2 models"; a code the
#: model does not support "will be ignored") and https://elevenlabs.io/docs/overview/models, which says of v4, v4 Turbo, v3
#: and v3 Conversational alike "The `language_code` parameter accepts ISO 639-1 two-letter codes". Left out on purpose:
#: eleven_flash_v2_5 (the models page does not mention ``language_code`` for it, and a field the docs do not promise is not
#: sent), the deprecated eleven_turbo_v2_5, and every multilingual_v2 model (the API reference refuses them by name).
LANGUAGE_CODE_MODELS = frozenset({"eleven_v4", "eleven_v4_turbo", "eleven_v3", "eleven_v3_conversational"})

#: Models the docs mark as deprecated. Turbo v2.5 is equivalent to Flash v2.5.
DEPRECATED_MODELS = ("eleven_turbo_v2_5",)

#: What a person calls the language in a channel's settings or on the Create page.
#: The pipeline stores names ("Uzbek"), the films table codes ("uz"), and people type
#: the rest. Keys are folded first (lowercase, one apostrophe, see _fold), so each
#: spelling is listed once. A superset of youtube_uploader.CAPTION_LANGUAGES,
#: ai_disclosure._LANGS and channel-dna.ts for these three languages; the tests hold
#: that, and hold this map equal to LANGUAGE_NAMES in ttsLanguages.ts.
LANGUAGE_NAMES = {
    "english": "en",
    "russian": "ru",
    "русский": "ru",
    "uzbek": "uz",
    "uzbekcha": "uz",
    "o'zbek": "uz",
    "o'zbekcha": "uz",
    "ozbek": "uz",
    "ozbekcha": "uz",
    "ўзбек": "uz",
    "ўзбекча": "uz",
    "узбек": "uz",
    "узбекча": "uz",
    "узбекский": "uz",
}

#: Every apostrophe-like character people type in O'zbek: ' ’ ʼ ʻ ‘ ` and the prime.
_APOSTROPHES = re.compile("[\u0027\u2019\u02bc\u02bb\u2018\u0060\u2032]")
_TAG_ALIASES = {"uzb": "uz", "uzn": "uz", "rus": "ru", "eng": "en"}


def _fold(value: str) -> str:
    return _APOSTROPHES.sub("'", " ".join(value.split()).lower())


#: The remedy rule 6 asks for, worded once so the run, the creative worker and
#: the tests cannot drift apart.
#: There is no per-channel model setting, so the remedy names the two real ones. It names
#: Eleven v3 only: eleven_v4 speaks Uzbek on paper but has not been called through this
#: pipeline yet, and a remedy must not send a person to an untried model.
UZBEK_FIX = ("Pick Eleven v3 as the voice model for this run on the Create page, or set the "
             "ELEVENLABS_MODEL_ID repository variable to eleven_v3 (that changes the narration "
             "model of every channel)")

_MODEL_NAMES = {
    "eleven_multilingual_v2": "Eleven Multilingual v2",
    "eleven_flash_v2_5": "Eleven Flash v2.5",
    "eleven_turbo_v2_5": "Eleven Turbo v2.5",
    "eleven_multilingual_sts_v2": "Eleven Multilingual STS v2",
    "eleven_multilingual_ttv_v2": "Eleven Multilingual TTV v2",
    "eleven_v4": "Eleven v4",
    "eleven_v4_turbo": "Eleven v4 Turbo",
    "eleven_v3": "Eleven v3",
    "eleven_v3_conversational": "Eleven v3 Conversational",
}


def language_code(language) -> Optional[str]:
    """``uz`` from "Uzbek", "uz", "uz_UZ", "uz-Latn", "Oʻzbek", "O’zbek", "Ўзбек"; None when it is
    not a language this module can name. A miss here lets the run through, so a spelling
    people really use must not miss (rule 4)."""
    if not isinstance(language, str):
        return None
    value = _fold(language)
    if not value:
        return None
    if re.fullmatch(r"[a-z]{2,3}([-_][a-z0-9]{2,8})*", value):
        primary = re.split(r"[-_]", value)[0]
        return _TAG_ALIASES.get(primary, primary)
    # "Uzbek (Latin script)", "Oʻzbek tili" and the like: the first word names the language.
    return LANGUAGE_NAMES.get(value) or LANGUAGE_NAMES.get(value.split(" (")[0].split(" ")[0])


def vendor_language_code(model: str, language) -> Optional[str]:
    """The ISO 639-1 code to send as ``language_code`` for ``language`` on ``model``, or None to send nothing: the model does
    not take the field, or the language is not one of VERIFIED_LANGUAGES (an unverified code is not ours to enforce)."""
    code = language_code(language)
    if model not in LANGUAGE_CODE_MODELS or code not in VERIFIED_LANGUAGES:
        return None
    return code


def speaks(model: str, language) -> Optional[bool]:
    """True/False when both the model and the language were verified, else None (unknown, never a guess)."""
    code = language_code(language)
    langs = MODEL_LANGUAGES.get(model or "")
    if code is None or code not in VERIFIED_LANGUAGES or langs is None:
        return None
    return code in langs


def refusal(model: str, language) -> Optional[str]:
    """The reason this model must not read this language, or None.

    A verified "no" refuses: Uzbek on a model the docs do not list it for. So does a
    language a LANGUAGE_CODE_MODELS model would have to be told but cannot be: the
    request names a language, and it is not one of VERIFIED_LANGUAGES (or not a
    language at all). Sending it without ``language_code`` would let the model guess,
    and sending an unchecked code would be "ignored" by the vendor when unsupported;
    either way the film says nothing and sounds wrong (rule 4). This matches 0214's
    voice_language_unknown, which refuses the same languages before the hold. On
    any other model an unknown model or an unverified language is not refused here;
    the guess would be worse than the gap, and the gap is named in the module
    docstring. Text with no language named is not judged."""
    if speaks(model, language) is not False:
        named = isinstance(language, str) and language.strip()
        if model in LANGUAGE_CODE_MODELS and named and vendor_language_code(model, language) is None:
            name = _MODEL_NAMES.get(model, model)
            return (f"{name} is told the language it reads, and {language.strip()[:40]!r} is not one checked for it "
                    f"(only English, Russian and Uzbek were, {SOURCE_URL}, read {SOURCE_READ_ON}). Set the language to "
                    "one of them, or choose a voice model that is not told its language. Nothing was sent; no other "
                    "language or model is substituted.")
        return None
    code = language_code(language)
    name = _MODEL_NAMES.get(model, model)
    if code == "uz":
        return (f"{name} does not speak Uzbek. {UZBEK_FIX}. Checked against {SOURCE_URL} on "
                f"{SOURCE_READ_ON}. No other model is substituted.")
    return (f"{name} does not list language {code!r} ({SOURCE_URL}, read {SOURCE_READ_ON}). "
            "No other model is substituted.")
