# Nightshift Studio: interaction benchmark

Date: 2026-11-14. Desk research on public, signed-out pages only: no accounts, no sign-in, no
generations, no form submits. The only clicks were on composer chips, tabs and FAQ accordions,
never on Generate. Fresh evidence (text dumps and screenshots, 5.6 MB) is kept outside the
repository, in `research/studio-bench/`. Earlier work is reused, not redone: `film.md` (the
14-product study), the earlier per-leader study of Leader A, `creative.md`, `video-makers.md`,
`youtube-auto.md`, `film-design.md` (our spec) and `film-prototype.html`.

Products are named **Leader A, B, C, F, G, H, I** (the same letters as `docs/design/S5_BENCHMARK.md`
where a product appears in both; G onwards are new here). The mapping to real products is
deliberately not written in this repository. Competitor wording is paraphrased, not quoted, and
competitor prices are left out: only the *shape* of how a price is shown is recorded.

**Leader J is out of scope.** Its site now presents it as an inference and infrastructure company
(inference, model training, GPU sandboxes). Its docs cover only a developer API, and its app goes
straight to a sign-in page. There is no public studio to benchmark, so **Leader I** takes its
place, as the brief allows.

Labels: **[V]** the vendor's own docs or help centre · **[O]** observed live in a signed-out
page this session · **[B]** vendor marketing or blog · **[R]** third party (including
competitors reviewing each other) · **[P]** earlier study, section given · **UNVERIFIED** means
we could not confirm it without signing in. Action counts come from the documented steps; none
were carried out end to end.

---

## 1. Interaction table: idea → finished multi-scene video

Sources are coded in square brackets and listed in §1.1.

| | **Leader A** (cinema tool, canvas) | **Leader B** (video studio, agent, nodes) | **Leader C** (agent, edit tab) | **Leader G** (storyboard studio) | **Leader F** (multi-shot model) | **Leader H** (one-shot film app, video composer) | **Leader I** (scenes, agent), standing in for Leader J |
|---|---|---|---|---|---|---|---|
| **Steps from idea to film** | Cinema tool: one prompt plus 5 chips (references up to 50, film setup, camera, colour palette, lighting) and settings, then **Generate**. One generation is up to 30 s with cuts inside it [A-CL Aug 12] [O]. A longer film means repeating that, plus extending forward or backward. The canvas has 6 documented steps: new canvas → prompt node → generation node → connect → Generate *on each node* → save template [A-CV]. | The video studio has 6 steps (image or video → describe → references → camera/scene/colour → Enter → refine) for **one** generation [B-SS]. For many scenes you use either the agent (brief → plan → an approval prompt before an expensive step → files) [B-AG] or nodes. Neither has a storyboard. | 4 documented steps: a one-sentence prompt → the agent asks questions and plans → you tell it to proceed → it generates, and multi-shot output is combined in an **edit tab** [C-AG]. | Upload a script (.txt) or a concept → **a shot-breakdown preview where you merge, split or rewrite shots for free** → storyboard frames → elements extracted → video per shot → timeline → MP4 or PDF deck [R I-REV] [P film.md §2.2]. 4 starting points: script, concept, image, video [B G-ST]. | Per generation: a multi-shot switch with a custom mode that sets the number of shots and their durations; up to 15 s in one generation [F-V3]. The web app is behind sign-in [O]. Agent canvas [P film.md §2.8]. | The one-shot film app has 3 steps (story, look, build); the app builds everything else, from script to storyboard to the final film [O, FAQ]. Whether the storyboard can be reviewed before spend is UNVERIFIED. | Brief and/or references → a storyboard of keyframes generated together → regenerate, comment on or replace any keyframe → drag it in time → render with one of two video models → export. The vendor says nothing renders before your approval [I-SC Aug 11]. |
| **Where they wait** | One third-party model runs in a shared queue whose speed depends on load [A-CL]. Unlimited plans: users report waits of minutes to hours [P film.md §2.1, U]. The progress UI is UNVERIFIED. | The agent shows its plan and outputs as it works [B-AG]. Some nodes have live previews [B-NO]. The progress UI is UNVERIFIED. | Everything from a session collects in a generations grid [C-AG]. The progress UI is UNVERIFIED. | The **desktop** app queues multiple generations, lets you reorder or cancel jobs, and can be monitored from a phone [G-RN Oct 9]. The web progress UI is UNVERIFIED. | UNVERIFIED (behind sign-in). | Vendor claim for its fast model: a 15 s clip in a few seconds [B H-FM]. The film app shows a 4-segment step bar [O]. | UNVERIFIED. |
| **Keeping characters consistent** | `@` elements and up to 50 references [O]. On the canvas the same wire means different things per model: one model takes a connected image as the **start frame**, another ignores it unless the prompt states its role [V A-CV]. | **Elements**: up to 8 images and 400 characters of guidelines under one `@tag`. Per-model limits are listed, and the studio **asks before truncating** an element [V B-EL]. A custom look turns a reference image into editable notes [B-SS]. | Brand kits, character and reference sheets made by the agent [C-AG]. | Elements: character (which can have a voice), object, location, style, colour (HEX); up to 10 references; `@Name`; they cannot be renamed [V G-EL]. | Elements from 2–4 images **or a 3–8 s video**, with **the voice bound to the element** [V F-V3, F-OM]. | A character tool: a three-view sheet from one photo on a white background, with a voice field [O]. The video composer takes up to 30 images, 10 videos and 10 audio files, `@`-mentioned [O]. | Keyframes are generated in one context so look, environment and spatial logic hold [B I-SC]. An image model keeps brand references [B I-DM]. |
| **Editing one shot** | Modal **tile pickers** with a reset: lighting presets (plus a custom preset), named colour palettes, film setup (genre, era, tempo), camera (setup, movement) [O]. No preview of *your* shot inside the picker (signed out). Relight and colour palette also work on an existing clip [A-CL]. Draft mode: 480p first, then 1080p of the chosen draft with the same seed [A-CL Sep 22]. | Camera setup: focal length 8–100 mm and f/1.4–f/11 **snap sliders, with the preview updating as you adjust**. Movement tiles **play on hover**. A **3D camera editor** with keyframes (position, aim, focal length, timing, easing) attaches its rendered path as a reference. **Annotate**: draw or comment on a frame [V B-SS]. Nodes rerun only what is downstream [V B-NO]. | Text edits that keep the original motion and framing (restyle, lighting, environment). **Mentioning the agent in a comment on an asset** posts the result in the thread [V C-AG]. | A retake tool regenerates a 2–16 s segment [R I-REV]. Camera presets (dolly, pan, tilt, handheld, static); a round trip through a separate generation space. | Per-shot duration, framing, angle and camera in the custom multi-shot mode, which means regenerating the whole multi-shot clip [V F-V3]. | An edit tab, object swap, extend, colour grade; the fast model edits by prompt or reference [O, B H-FM]. | Regenerate, comment on or replace one keyframe; frames already approved stay exactly as they are [B I-SC]. Its own video model: up to 16 keyframes per clip, reframe [B I-RM]. |
| **Assembly** | The cinema tool has no timeline (cuts happen inside one generation). The canvas is a graph [P film.md §2.1]. | A stitch-videos node; the agent's edit-and-assemble step is UNVERIFIED. No timeline documented. | **The edit tab**: split, trim, track volume, add a media track, **undo/redo**; the agent can also edit by chat [V C-AG]. | A timeline editor [B G-ST]. Whether it exports XML is disputed: [P film.md] says XML on some workflows, while Leader I's review says there are no native connections to external editing software [R I-REV]. UNVERIFIED. | None beyond the cuts inside a 15 s generation. | No timeline: its apps are self-contained tools [B]. The film app assembles by itself. | Timing by dragging keyframes; audio is produced separately [R I-FS]. |
| **Seeing the cost** | **Price on the key, re-priced live**: the figure on Generate dropped after switching from 1080p to 720p [O]. No project total. Failed jobs are refunded automatically, per the changelog [A-CL Nov 2]. A permanent discount badge sits in the sidebar [O]. | Image and video tools show an estimate before a run that stays stable while you type [V B-CL]. Nodes show the cost per node and nothing runs until you say go [V B-NO]. Its MCP preflight returns an estimate, whether it is estimated, and whether it is affordable [V B-CL]. Signed out, the video studio composer shows **no** price [O]. With no compute left, the agent stops before the next billable turn and keeps the draft [V B-CR]. | **The default generation mode generates automatically**: it spends right after planning. An opt-in ask-first mode shows model, prompt and estimated credits [V C-AG]. Its marketing still says nothing runs without you [B C-PR]. Each agent message carries its own credit fee, depending on the chat model [V C-AG]. Auto-duration jobs **hold the maximum and refund later**, which shows up as two lines in billing history [V C-RF]. | Partner models consume significantly more [R I-REV]. Per-action display is UNVERIFIED. | UNVERIFIED (behind sign-in). | The video composer key shows a tilde estimate. The fast model shows a tilde estimate with a **draft mode** toggle [O]. **The film app's key shows no price** [O]. | Fixing one scene costs one scene [B I-SC]. Per-scene display is UNVERIFIED. |
| **Export / publish** | Download per clip. Short-video platform publishing through its MCP tools [P film.md §2.1]. **No YouTube.** The canvas autosaves periodically; its own help page lists losing work after a freeze [V A-CV]. | Files panel and context library; sessions have no share link [V B-AG]. No publish. | Upscale to 4K, download [V C-AG]. No publish documented. | MP4, PDF pitch deck, project sharing [V G-SH]. No publish. | Download. No publish. | Download; the fast model exports **3 audio stems** (dialogue, music, effects) [B H-FM]. No publish. | Full clip, separate clips or panels; HDR/EXR. Connectors to design, review and ad tools [B I-DM]. No YouTube. |
| **Notable trap** | The same wire means different things on different models (above). | The agent retries most generation failures on its own [V B-AG]: the person never chose those retries. | Auto-spend by default; the agent picks a model capable of the request regardless of your preference [V C-AG]. | Elements cannot be renamed, and deleting one is permanent [V G-EL]. | Dialogue in a language outside its 5 supported ones **is translated into English** [V F-V3]: a silent fallback that would hit uz and ru. | The one-shot film flow shows no price. | Its board organiser does it right: it offers, you accept, nothing moves until you say yes, and any organising run can be reversed [B I-BM Nov 14]. |

**Two patterns where we would be first:** no competitor makes a *private YouTube upload with a
person's approval of the exact cut* the last step of a film flow [P film.md §3, row "Approval
gate"], and none blocks assembly while a scene is unresolved [P film.md §0.10]. Every product
above ends at a download.

### 1.1 Sources (all read on 2026-11-14; URLs and captures are kept with the evidence outside the repository)

| Code | What it is |
|---|---|
| A-CL | Leader A changelog (cinema tool Aug 12 2026; draft mode Sep 22 2026; failure refunds Nov 2 2026; exact price on the Generate button) |
| A-CV | Leader A help centre, canvas how-to (Aug 1 2026) |
| B-SS | Leader B docs, video studio feature guide |
| B-EL | Leader B docs, elements |
| B-AG / B-CR | Leader B docs, agent overview · agent plans and credits |
| B-NO | Leader B docs, nodes |
| B-CL | Leader B changelog (cost estimate before runs; MCP preflight; video studio; tools open without a login wall) |
| C-AG | Leader C help centre, creating with the agent |
| C-RF | Leader C help centre, why a charge and a refund appear for the same generation |
| C-CR | Leader C help centre, how credits work (auto refill so generation continues without interruption) |
| C-PR | Leader C product page for the agent |
| G-RN | Leader G release notes (desktop app, Oct 9 2026) |
| G-EL / G-SH | Leader G help centre, elements · sharing a project |
| G-ST | Leader G studio page (signed-out tabs: storyboard, timeline editor) |
| I-REV | Leader I's review of Leader G (Sep 15 2026; a competitor reviewing another, so read with care) |
| F-V3 / F-OM | Leader F model user guides, multi-shot model and its omni variant (Feb 6 2026); app sign-in wall observed |
| H-* / H-FM | Leader H app pages: one-shot film app, video composer, fast model, character tool |
| I-SC | Leader I blog, introducing scenes (Aug 11 2026) |
| I-FS | Leader I blog, its scenes compared with a large platform's scene builder |
| I-BM | Leader I blog, board manager (Nov 14 2026) |
| I-RM | Leader I blog, its video model release (Jun 9 2026) |
| I-DM | Leader I product page and app |
| J | Leader J home, docs and app (sign-in wall) |
---

## 2. "Must beat" list (25 testable requirements)

Each requirement is held to our honesty rules: a price appears only when the backend quoted it,
progress comes only from real job events, no model, voice or language is ever substituted
silently, and nothing goes public without a person (CLAUDE.md rules 2–5).

| # | Requirement | Competitor pattern it beats | How we measure it |
|---|---|---|---|
| 1 | **Topic to a visible storyboard in ≤ 2 actions** (type or paste, then "Split into scenes"). The first cell appears ≤ 3 s after the click and the cells stream in reading order. | Leader C's agent asks questions before it plans [C-AG]; Leader G needs a .txt upload, then a breakdown; Leader H's film app builds the film before you see a board. | E2E counts the actions. Time to first cell is the server event timestamp minus the click, p75 under 3 s. |
| 2 | **The board is free and fully editable before any spend**: split, merge, insert, delete, rewrite and retime a scene. | Leader G lets you merge or split before generating [R I-REV], and Leader I approves before rendering [I-SC]; we match both. We beat Leader C's auto-generate default [C-AG] and Leader H's one-shot film flow. | An integration test performs 20 board edits and then asserts **zero** ledger holds or captures. |
| 3 | **Reorder scenes by drag, by keyboard (Alt+↑/↓) and by touch long-press**, with an announcement ("Scene 4 moved to position 2") and undo. | A large platform's scene builder and Leader C's edit tab reorder only *after* generating, and only with a pointer [I-FS, C-AG]. | A Playwright test reorders keyboard-only; axe reports no violations; the live region text is asserted. |
| 4 | **A whole-film quote before any spend**: a price per scene, the total, and "with retakes" labelled as an assumption. The Start key carries the total. | Leader A prices one generation at a time [O]; Leader C holds the maximum and refunds later [C-RF]; Leader H shows a "~" estimate per generation and none on its film app [O]. Leader B prices per node only [B-NO]. | Every rendered price links to a `quote_id`. With no quote, the copy reads "not priced" and the key is disabled (test). |
| 5 | **Every paid key shows its own price and re-prices within 300 ms (p95) of a setting change**, from a backend quote, with the change shown ("+21 cr"). | Leader A swaps one figure for another without saying what changed [O]; Leader H shows a tilde estimate [O]. | A test changes the resolution and asserts that the key value equals the API quote; latency is measured in the browser. |
| 6 | **Spending always waits for a person.** There is no "auto-generate" setting anywhere in the Studio; Start, Retry and Re-shoot are the only things that create a hold. | Leader C's default generates automatically [C-AG]; Leader B's agent API approves cost prompts automatically [B-CL]; Leader B's agent retries failures on its own [B-AG]. | A code audit plus a test: no client path creates a hold without a Start, Retry or Re-shoot request row signed by the user. |
| 7 | **A budget cap per film**: when the next step would cross it, the run pauses and asks. It never lowers the resolution or switches model to fit. | Leader C's auto refill [C-CR] and another product's reported large spend without warning [P film.md §2.4]. | A test crosses the cap: state becomes `paused_budget`, no new hold is made, and the model and resolution are unchanged. |
| 8 | **Live per-scene progress from real state**: queue position, stage (key frame or clip), elapsed time, and an estimate marked "~" with its basis. No indeterminate spinner. | Leader A's queue whose speed depends on load [A-CL]; the others were UNVERIFIED and show no documented per-scene states. | Every progress value maps to a stored job event. A lint rule bans the spinner component in `studio/`. Progress never moves backwards and never shows 100% before the provider reports done. |
| 9 | **Approve scene 2 while scene 9 renders** (parallel lanes; risky scenes first, as an option). | Leader H's film app is one block [O]; Leader C's agent works through steps in chat [C-AG]. | E2E approves a take while another job is running and asserts both states. |
| 10 | **Survives refresh, a closed tab or an expired session**: after reload the same state is back within 1 s, from the server. | Leader A's canvas autosaves periodically, and its help page lists losing work [A-CV]. | E2E reloads mid-job, closes and reopens the tab, and compares a snapshot of the DOM state. |
| 11 | **Re-shooting one scene never changes its neighbours**: the sha256 of every other take is unchanged. | The "fixing shot three changes the actor's face" leak [P film.md §2.2]; Leader F's custom multi-shot mode regenerates every shot in the clip [F-V3]. We match Leader I's promise that approved frames stay exactly as they are [I-SC]. | Hash test before and after a re-shoot. |
| 12 | **Change camera or light on one shot, with a before/after compare** (a wipe you can drag or move with arrow keys), a framing preview labelled "not a render", and the price on the re-shoot key. Relighting keeps the existing motion. | Leader A's tile pickers show no preview of your shot [O]; we match Leader B's focal-length slider preview [B-SS]. | The compare control works by keyboard (arrows move 5%). The preview updates in one frame. The re-shoot key's price equals the quote. |
| 13 | **A take stack**: every take is kept, any two can be compared, one is approved with one key (`A`), and going back to an earlier take takes one action. | Leaders B, H and A show a flat feed of results [B-SS, O]. | E2E: compare takes 1 and 3, approve 3, revert to 1; assembly then reads the approved take. |
| 14 | **Consistency you can see**: no video spend until the cast is approved. Every reference has a stated role. Model limits are shown *before* attaching, with no silent truncation. Each scene shows "identity: 0.91 measured" or "not checked". | Leader A's wires mean different things per model [A-CV]; Leader G's compatibility varies by model [P film.md §2.2]. We match Leader B asking before it truncates [B-EL]. | Adapter tests per model; the UI never shows an identity number without a stored measurement. |
| 15 | **A failure shows its class, the remedy and the refunded amount on the scene card**, within 5 s of the provider event, with "Retry \| price". | Leader C's refund appears only as a line in billing history [C-RF]; Leader A reports automatic refunds only in its changelog [A-CL]; Leader B retries silently [B-AG]. | Each failure class maps to its copy (unit test); time from failure event to rendered card; any auto-retry is bounded and named on the card. |
| 16 | **No silent model, voice or language substitution.** If what was chosen is unavailable, the run stops and says what to do. Narration is never translated by the model. | Leader F translates unsupported dialogue into English [F-V3]; Leader C's agent picks a model regardless of your preference [C-AG]. | A test makes the provider unavailable: the run reaches `stopped` with a remedy, and there is no take from another model. |
| 17 | **One action to assemble once every scene is approved.** Until then the key is disabled and names the unresolved scenes. A rough cut plays at any time, with placeholders labelled. | Leaders A, H and F have no long-form assembly [P film.md §3]; Leader G's export goes elsewhere [R I-REV]. | E2E with one failed scene: the key is disabled and names it. Placeholders cannot be exported. |
| 18 | **Narration is the clock.** Scene boundaries snap to word gaps in the narration; `J/K/L` and Space scrub and play; a click on a block seeks. | Leader I drags keyframes with no audio track [I-FS]; Leader C's edit tab splits and trims by hand [C-AG]. | Unit test of snapping to word timings; keyboard E2E on the transport. |
| 19 | **Undo and redo for every board and timeline edit** (Ctrl/Cmd+Z, ≥ 50 steps, saved on the server), never for a spend. | Leader C's undo works only in its edit tab [C-AG]; Leader I's organiser is reversible [I-BM]; Leader G's element deletion is permanent [G-EL]. | E2E: 50 edits, undo all of them, and the result matches the original board. |
| 20 | **Directions in plain language land as visible, undoable diffs** ("make scene 4 warmer" turns into a highlighted change plus a price chip). They never spend on their own. | Leader C's agent mention in a comment *runs* the edit [C-AG]; Leader B's agent approves inside chat. | Test: a direction creates a draft diff with zero holds, and spending requires the re-shoot key. |
| 21 | **A draft pass, only where the backend prices one**: draft every scene cheaply, then upgrade the chosen ones, keeping the seed. Both prices are shown. | Leader A's draft mode [A-CL Sep 22] and Leader H's draft mode [O] work one clip at a time. | Shown only when the quote API returns a draft price; the upgrade reuses the stored params and seed (test). |
| 22 | **One flow to a private YouTube upload with approval**: from the assembled cut to "Private on YouTube (read back)" in ≤ 2 actions; "Approve this exact cut" binds to the sha256, and a re-shoot voids it. | Nobody does this. Everyone ends at a download, one other product publishes publicly [P film.md §2.12], and Leader A publishes to a short-video platform [P film.md §2.1]. | E2E against a mocked YouTube API: privacy read back `private`; the approval row carries the cut's sha256; any re-shoot clears the approval. |
| 23 | **The core loop works on a phone**: board, compare takes, approve, and the approval panel, at 360 px. | Leader B's video studio is desktop-only for now [B-SS]; Leader F's recorded elements work in its mobile app only [F-V3]. | Playwright at 360 × 800: no horizontal overflow in en/ru/uz × every state, and targets of at least 44 px. |
| 24 | **The film's language is separate from the interface language**; voices that cannot speak the film's language are shown disabled with the reason. | Leader F supports 5 dialogue languages and translates the rest [F-V3]; no competitor separates the two. | A test with film = uz: every voice without uz is `aria-disabled` with a reason. |
| 25 | **Fast on a mid-range phone**: INP < 100 ms with 60 scenes, a 60-scene board scrolls without long tasks over 50 ms, and route JS ≤ 180 KB gz. | Not measured for competitors, so this is a floor, not a comparison. | Lighthouse and WebPageTest on a Moto G-class profile; the Long Animation Frames API in E2E. |

---

## 3. "Feels like the future" interactions (13)

Every one of these has a reduced-motion version (instant, with the state still legible), works
from the keyboard, and costs nothing while idle. None adds a wait.

| # | Interaction | Where | Web tech and budget | Why it beats competitors |
|---|---|---|---|---|
| F1 | **The sentence becomes the card.** As the agent writes the storyboard, each scene's sentence in the composer lifts out and morphs into its film cell. | Idea → Storyboard | View Transitions API (`view-transition-name` per scene), streamed rows over Supabase Realtime. Falls back to a fade. | Leaders G and H show a breakdown only after a wait. Here you watch your own words become the plan, so the link between script and scene is obvious. |
| F2 | **Light-wipe compare.** A draggable seam drawn as a thin beam splits take A from take B (or before and after relight). Arrow keys move it 5%, `\` swaps the sides, and double-click flips between them. | Rig, take stack, relight | CSS `clip-path: inset()` driven by one custom property; no canvas. | Leader A's tile modals show no result of your own shot. A wipe is the fastest way to judge a small change. |
| F3 | **Price delta ticker.** When a setting changes, the key's figure rolls to the new quote (tabular figures) and a small "+21 cr" floats off for 1.2 s. The scene chip and the HUD total change in the same frame. | Every paid key, HUD | CSS counter animation on the digits; the value comes only from the quote response. Under reduced motion the figure changes and the delta stays as text. | Leader A silently swaps one figure for another. Seeing the *difference* teaches the cost of each setting. |
| F4 | **Zoom through levels**: film → scene → take. The cell grows into the inspector or screen, and Back shrinks it home. | Board ↔ scene detail ↔ take | A View Transitions shared-element morph; the URL holds the level (`/studio/{film}/scene/{n}`). | Leaders A and B open modals that hide the context. Here you never lose your place in the film. |
| F5 | **Lift and part.** A scene picked up to reorder lifts (scale 1.03, deeper shadow); the others slide apart and an amber insertion beam marks the drop. Alt+↑/↓ plays the same animation. | Board, timeline strip | FLIP with `transform` only; a 10 ms `navigator.vibrate` on pick-up on Android, off with reduced motion. | Competitors reorder only after generating, or not at all. This makes structure feel like a physical thing you hold. |
| F6 | **Magnetic narration.** Dragging a scene boundary snaps to the gaps between words; the word under the boundary lights up and its syllable plays (≤ 300 ms). | Timeline voice track | Precomputed word timings; Web Audio `AudioBufferSourceNode` for the snippet, muted by default. | Leader I drags keyframes with no audio. Cutting on the word is what editors do by hand. |
| F7 | **Ignition wave** (in the spec). On Start, a violet wave crosses the queued cells in reading order, then the run begins. It plays once, never loops. | Price HUD → board | Already in the spec. One staggered CSS animation. | Spending is the most important moment and the only one that should feel heavy. Nobody else marks it. |
| F8 | **Queue telemetry on the cell.** A queued cell shows "#3 in queue" counting down from real queue events; a running cell's scanline sits at the real progress (in the spec). | Film cells | Values in CSS custom properties patched by one rAF loop that stops when idle (spec §10). | A queue whose speed depends on load [A-CL] is all a competitor tells you. A real position is calmer than any spinner. |
| F9 | **Sonic status (opt-in).** Three short synthesized tones, for scene ready, decision needed and failed. Never for progress ticks. Off by default, and always paired with the polite or assertive live region. | Global | Web Audio oscillators, under 1 KB, no files. | Lets the operator look away during a 20-minute render. No competitor tells you when it needs you. |
| F10 | **The tab works as a monitor.** The title and favicon badge read "3/10 ready · Film". With permission, a system notification arrives only when a decision is needed. | Global | `document.title`, a canvas favicon, the Notifications API; driven by the same events. | The others assume you keep watching the tab. |
| F11 | **Diff halo.** After a direction, bulk edit or undo, the changed fields glow amber for 900 ms, and a "3 changes" pill lists each change with its own undo. | Board, inspector | CSS outline animation; the diff is computed on the server. | Leader I's organiser tells you what changed [I-BM]; we do it for every edit, so an agent's work stays visible. |
| F12 | **Hover-scrub filmstrip.** Moving the pointer across a ready cell scrubs its take; `,` and `.` step frames on the focused cell. | Ready cells, take stack | One 480p sprite sheet per take (background-position), no video decode. | Leader B's hover-play tiles stream whole videos. A sprite is lighter on a mid-range phone and still lets you inspect motion. |
| F13 | **The cut seal with a validity ring** (in the spec). The sha256 fingerprint ring closes on approval, and an outer amber arc counts down the 24-hour hold. | Approval panel | SVG stroke-dashoffset, updated once a minute. | Nobody else has an approval step. This makes "this exact cut, until then" readable at a glance. |

**Rejected as gimmicks:** a full WebGL 3D scene for the board (it breaks the 180 KB budget and
hurts INP on phones), particles, hover-autoplay of real clips across the board, voice-only
control, and any "AI thinking" animation that is not tied to an event.

---

## 4. Gap check against `film-design.md` and `film-prototype.html`

### 4.1 Already matches or leads

- **Board before burn**, nothing rendered until Start, price on the Start key, and per-scene
  price chips (spec §8.2–8.3; prototype `board-1440-dark.png`). This leads Leader C (auto by
  default) and Leader H's film app (no price on the key).
- **A quote with the retake assumption labelled** (§8.3). No competitor quotes a whole project.
- **Progress as position, lamps instead of spinners, `~` estimates with their basis** (§5, §8.2).
- **Failure with class, remedy, refund amount, and Retry with its price** (§8.8). This leads
  everyone.
- **A camera rig with a framing preview labelled "not a render", lens, motion, a light dial,
  A/B and a live re-price** (§8.4). This leads Leader A's preset tiles and matches Leader B's
  slider preview.
- **A voice picker that disables voices which cannot speak the film's language, with the rule-4
  copy** (§8.5), and film language kept apart from UI language. This leads Leader F.
- **The approval moment**: the sha256 seal, private read-back, the "publish when approved"
  switch shown as admin-only and off (§8.6). No competitor has one.
- **Accessibility and phone layout**: the listbox with roving tabindex, reduced motion and
  reduced transparency, checked at 360 px in en/ru/uz.

### 4.2 Missing or weaker (ranked by how much they hurt the "more convenient, more interactive" brief)

| Gap | Where it shows | What to add | Must-beat # |
|---|---|---|---|
| **The board cannot be edited.** There is no split, merge, insert, delete or rewrite of a scene, and **no reorder** (no drag handlers; the prototype's only `data-act`s are rig/quote/play/start/lock/…). The spec never mentions reorder. | Spec §8.2, prototype | Scene actions on each cell and in the inspector; drag, Alt+↑/↓ and long-press reorder; F5 | 2, 3 |
| **No undo or redo**, and no edit history (0 matches in the prototype). | Both | A server-side command log; Ctrl/Cmd+Z; F11 | 19 |
| **No budget cap UI.** The spec only says "in production, add a per-film budget cap" (§8.3). | Spec §8.3 | A cap field in the quote details and a "paused at cap" dialog with the shortfall | 7 |
| **Take stack is thin.** A cell shows "Take 2", and the rig has a side-by-side A/B, but there is no list of takes, no way to compare *any* two, no revert, and no wipe. | §8.2, §8.4 | A take-stack strip in the scene inspector; F2 wipe; F12 scrub | 12, 13 |
| **Consistency is cosmetic.** "Kept consistent: Aziza · Coach Bek · Neon chrome" chips have no cast gate, no reference roles, no per-model limits and no identity badge. | Prototype header, spec | A cast panel (sheet, roles, `@tag`), model-limit warning before attaching, "identity: measured / not checked" | 14 |
| **The timeline is read-mostly.** Clicking a block seeks, but there is no boundary drag, no snapping to narration, and no `J/K/L` (0 matches). | §8.7 | Draggable boundaries snapping to word timings; `J/K/L`; F6 | 18 |
| **Progress is simulated, and the realtime contract is not specified.** No queue position or elapsed time, and nothing shows that state survives a reload (deep links only). | §8.2, prototype | Specify the event schema (`queued{pos}`, `stage`, `elapsed`, `estimate{basis}`) and the reconnect behaviour; F8 | 8, 10 |
| **Step order conflicts with our own blueprint.** `film.md` §6.1 puts **narration first** (audio is the clock), but the flight track goes Idea → Storyboard → **Sound** → Shoot. | Spec §8.1 | Either generate narration timings during Split (cheap) or explain why sound comes later; durations must come from narration before the quote | 18, 4 |
| **No natural-language direction** and no command bar (Ctrl/Cmd+K), unlike `film.md` §6.2 ("Director" side panel). | Both | A command bar that produces priced, undoable diffs | 20 |
| **No attention features.** The tab title, favicon and notifications are unused (0 matches). | Both | F9, F10 | 9 |
| **No motion between levels.** Board, inspector and screen swap rather than morph (no View Transitions). | Both | F1, F4 | 1 |
| **No draft tier.** | Spec | Show it only when the backend prices drafts | 21 |
| **No pre-flight panel.** Only the Start key's disabled reason exists (voice). `film.md` §6.1 step 0 checks keys, models, voice, balance and YouTube connection before anything is spent. | Prototype | A pre-flight strip at the Idea step, with a remedy per check (rule 6) | 16 |
| **Export is YouTube only.** There is no download of the review copy, SRT or per-scene clips. Leader I exports separate clips and Leader H exports stems [I-SC, H-FM]. | §8.6 | "Download review copy / captions (SRT) / scene clips", which spends nothing | (new, low) |
| **No annotate-on-frame or comments.** Leader B annotates frames and Leader C takes agent comments [B-SS, C-AG]. | Both | Pin a note to a frame or time; it can feed a direction (rule 3: a row, not a run) | 20 |

### 4.3 Things *not* to copy, confirmed again this session

Auto-generate as the default (Leader C); agents that retry failures silently (Leader B);
per-message chat fees that are not in the quote (Leader C); hold-the-maximum with the refund
visible only in billing history (Leader C); language fallback to English (Leader F); a permanent
discount badge in the work surface (Leader A); and periodic autosave (Leader A's canvas).
