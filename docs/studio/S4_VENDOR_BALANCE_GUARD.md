# S4 — the vendor balance guard (migration 0273)

Before a creative job holds a person's credits for a model, the database asks whether the vendor account behind that model is
known to be empty or below a floor. If it is, the job is refused before the hold, with the word `provider_unavailable`, and
the operator is alerted. The person reads that the model is temporarily unavailable from its provider. They never read anything
about the vendor's money (BR-L-021).

## What the guard reads

The guard reads `public.provider_balances`: the newest snapshot that is a **measurement**. A measurement means:

- `source = 'api'`;
- an amount that is a finite number;
- a finite time no later than five minutes from now.

`modules/provider_balance.py` writes these rows every 6 hours, after each daily run, and on a Billing refresh. A failed read
writes no row. Rows the owner typed (`source = 'manual'`) never count. Rows with no amount, NaN, or an infinite or future time
are skipped (BR-L-219, BR-L-220): they can neither hide a fresh "empty" nor break the reader. `max_age` then applies to the
measurement that was found.

`public.provider_balance_floors` says which vendor accounts are guarded:

| provider | metric | low_below | enabled | why |
| :-- | :-- | :-- | :-- | :-- |
| runway | credits | no floor set | yes | nobody has measured what a Runway job needs, so only an empty account refuses |
| elevenlabs | credits | no floor set | **no** | BR-L-229: off until a Scout check (below) |

A floor that is not set reads "no floor set", never 0, in the alerts and in this doc.

ElevenLabs stays off because `parse_elevenlabs` records limit minus used, floored at 0, and drops the account's
`allowed_to_extend_character_limit`. `modules/audio_mixer.py:248` already reads that flag as "not short". So an account with
usage-based overage would be recorded as 0 and every ElevenLabs job refused for a balance that is not empty. ElevenLabs is not
sold to customers today, so this costs nothing. The existing `provider.balance_low` warning (`ELEVENLABS_LOW_CREDITS`) is
unchanged.

No other vendor reports a balance, so every other model reads `unchecked` and is not affected.
`max_age` defaults to 30 hours, the operator bot's `PROVIDER_STALE`.

`provider_balance_state(provider)` (service role only) answers one of these states:

| state | meaning | the job |
| :-- | :-- | :-- |
| `ok` | fresh measurement, at or above the floor | proceeds, recorded `ok` |
| `low` | fresh measurement, below `low_below` | refused before the hold |
| `empty` | fresh measurement, `remaining <= 0` | refused before the hold |
| `unknown` | no measurement, or the newest one older than `max_age` | proceeds, recorded `unknown`, operator alerted |
| `unchecked` | the vendor has no enabled floor | proceeds, recorded `unchecked` |

An unknown balance is never treated as enough, and never as empty either. Refusing on unknown would stop every guarded vendor each
time the 6-hourly read fails. So the job runs, and `creative_jobs.vendor_balance_state` records that the balance was not
verified. Members cannot read that column.

## Where it runs

Each patched function gets one hunk placed by an anchor line, so 0273 applies on 0228's `creative_price` alone, with 0265's, with
0272's, or with both (BR-L-221).

| Path | How it is covered |
| :-- | :-- |
| Studio quote and create | `creative_price` (one hunk, right after the owner's switch) |
| Workflows | Each step is priced through `creative_price`. `start_workflow_run` refuses `provider_unavailable`, naming the steps ("step(s) N use a model that is temporarily unavailable from its provider"), before the generic `unpriced`. The run panel says the same in en/ru/uz. Nothing is held. A step whose job the last gate ends reads its own clause in the run's step list |
| API (`api_creative_quote` / `api_creative_create`) | `creative_price`; `api_creative_refusal` answers HTTP 503 `provider_unavailable` |
| Connected apps (`oauth_creative_quote` / `oauth_creative_create`) | `creative_price`; the same 503 through `api_creative_refusal` |
| Router (`route_model`) and failover (`reroute_creative_job`) | Each candidate is priced through `creative_price`, so a refused vendor is skipped. With none left the answer is `no_model_available` (BR-L-233) |
| Film quote and start | `film_price` reads `creative_price`. `start_film` refuses with `provider_unavailable` before `reserve_credits` |
| Film take (`film_take_job`) | A BEFORE INSERT trigger on `creative_jobs` refuses the take's job. The worker fails the take with `provider_unavailable` through 0171, which charges a provider_error take nothing |
| A queued job whose vendor turned low after it was made | `advance_creative_job('submitting')` hands the job to `vendor_balance_stop_unsent`. That function takes the account and then the job under lock, and ends it only if it is still this worker's, running and unsent (BR-L-224). The hold is released, the text names no payer (BR-L-230), and a Film take keeps the word (BR-L-225) |

### The channel pipeline (migration 0285; BR-L-235, Lens H2: closed)

A channel run's holds are render_jobs holds, and `main.py` picks its vendors when it starts. 0285 gates them before the hold, from what
the database can see, and the queue worker asks again with what its runner will use.

| Path | How it is covered |
| :-- | :-- |
| Run now (`/api/agent/run`, queue and Actions) | `run_vendor_balance_check` as the signed-in user, before `reserve_credits`: 503 `provider_unavailable` |
| Storyboard approval (`approve_storyboard`, `approve_storyboard_at`) | `run_vendor_balance_gate` before the exempt branch, the price and the hold |
| Series episode (`start_series_episode`) | the same, before the price and the hold |
| Scene repair (`request_scene_regenerate`) | the same, on the scene's generator (a repair narrates nothing) |
| Video API and connected apps (`api_create_video`, `oauth_create_video`) | a typed 503 `provider_unavailable`, before the concurrency lock, the price and the hold |
| Any render_jobs row | AFTER INSERT: the gate once more; the state is recorded in `render_job_vendor_balance` (members never read it) |
| The queue worker (`modules/vendor_balance_gate.py`) | after the owner's model switch, before the hold and `main.py`: `run_vendor_balance_state` with the service key and the voice the runner resolves; `[code:provider_unavailable]` |
| Repurpose (`request_repurpose`) | not gated: it cuts the existing master with ffmpeg and calls no vendor with a balance |

The voice the gate reads is the channel's `agent_config.tts_provider` (0005). A channel that names none narrates with the runner's
default (`TTS_PROVIDER`, or ElevenLabs when its key is set), which the database cannot read: the run is recorded `unresolved` and the
queue worker decides. A run on the Actions backend does not pass the worker, so for it the database's answer (the channel's own
setting) is the only one; see below. Unknown proceeds and alerts, exactly as in the Studio.

The ElevenLabs floor stays seeded off (BR-L-229). With 0285 applied it can be switched on without the Studio and the channel pipeline
disagreeing: the lab switches it on and shows every door refusing an empty account before any hold.

### Not covered, or still to confirm

- **Actions runs whose channel names no voice provider.** On the Actions backend nothing between the route and `main.py` knows the
  runner's default voice, so such a run is checked only against the channel's own setting (it reads `unresolved`). Setting
  `tts_provider` on each channel, or running on the queue, closes it. `main.py`'s own voice check (`audio_mixer.verify_voice`) still stops
  it before the audio stage when the key is refused, but after the text stages.

- **Lens M3, to confirm with the owner:** whether the keys that write `provider_balances` (GitHub Actions secrets) are the same
  vendor accounts the workers spend from. The guard reads one account and the workers spend from whatever their own keys name.
  For Runway the repository already says yes: the balance sync and the deployed worker read the same secret
  (`.github/workflows/provider_balances.yml`, `.github/workflows/deploy_web.yml`), and `modules/provider_balance.py` and
  `modules/capabilities/video.py` look the key up in the same order. What remains is a hand edit of the server's env file.
- **Character swap.** Its vendors (Kling, ByteDance) have no balance API, so the guard would always read `unchecked`.
- **Follow-ups**, recorded in docs/security/LEDGER.md:
  - BR-L-224: the same lock for 0124's own gate.
  - BR-L-225: `model_temporarily_off` for Film takes.
  - BR-L-226: workflows waiting on these words (0231 waits on NS429/NS402 only).
  - The operator bot judging the current state, not only the rows.
  - BR-L-233: the router naming `provider_unavailable`.
  - BR-L-234: hiding a refused vendor's models from the lists.
  - BR-L-229: the Scout check, then an `uncapped` column.
  - BR-L-232: the 0225 docs note.

## Alerts

These rows go into `alert_events` with `channel_id` null, so only a platform admin can read them. Each kind is written at most
once an hour per vendor and title. The recent-row check runs first, without a lock. A writer that finds no recent row only
*tries* the advisory lock: no job ever waits on another workspace's open transaction (BR-L-223).

| kind | severity | written when |
| :-- | :-- | :-- |
| `provider.balance_refused` | critical when empty, warn when low | an `api` reading leaves its vendor empty or low; a floor is added, raised or switched on over the current reading (BR-L-228); the last gate ends a job |
| `provider.balance_unknown` | warn | a job proceeds on an unknown balance |

A refusal at quote or create cannot write a row of its own, because the refusal aborts its own transaction. An alert that cannot
be written never costs the job, the reading or the floor: it becomes a warning in the database log.

The operator bot turns both kinds into Telegram alerts (`modules/operator_bot/reliability.provider_guard_alerts`, en/ru/uz):

- It reads over 12 hours.
- It keys each alert by the row's own hour, so a row alerts once across passes.
- It names the source blind when the rows cannot be read (BR-L-227).

The Command Center counts them once per kind, title and day (`lib/alert-count.ts`).

## Changing a floor

Change a floor from the SQL editor. No API role writes the table; the service role may select, insert, update and delete.

```sql
update public.provider_balance_floors set low_below = 5000 where provider = 'runway' and metric = 'credits';
update public.provider_balance_floors set enabled = false where provider = 'runway';   -- stop guarding Runway
select public.provider_balance_state('elevenlabs'), public.provider_balance_state('runway');
```
