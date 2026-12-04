# S4 — the vendor balance guard (migration 0273)

Before a creative job holds a person's credits for a model, the database asks whether the vendor account behind that model is
known to be empty or below a floor. If it is, the job is refused before the hold, with the word `provider_unavailable`, and
the operator is alerted. The person reads that the model is temporarily unavailable from its provider. They never read anything
about the vendor's money (BR-L-021).

## What the guard reads

`public.provider_balances` rows with `source = 'api'`, written by `modules/provider_balance.py` (every 6 hours, after each
daily run, and on a Billing refresh). A failed read writes no row. Rows the owner typed (`source = 'manual'`) never count.

`public.provider_balance_floors` says which vendor accounts are guarded:

| provider | metric | low_below | why |
| :-- | :-- | :-- | :-- |
| elevenlabs | credits | 15000 | `ELEVENLABS_LOW_CREDITS`' default, the number the platform already alerts on |
| runway | credits | NULL | nobody has measured what a Runway job needs, so only an empty account refuses |

No other vendor reports a balance, so every other model reads `unchecked` and is not affected.
`max_age` defaults to 30 hours, the operator bot's `PROVIDER_STALE`.

`provider_balance_state(provider)` (service role only) answers one of these states:

| state | meaning | the job |
| :-- | :-- | :-- |
| `ok` | fresh, above the floor | proceeds, recorded `ok` |
| `low` | fresh, below `low_below` | refused before the hold |
| `empty` | fresh, `remaining <= 0` | refused before the hold |
| `unknown` | no reading, a null or non-finite amount, older than `max_age`, or dated in the future | proceeds, recorded `unknown`, operator alerted |
| `unchecked` | the vendor has no enabled floor | proceeds, recorded `unchecked` |

An unknown balance is never treated as enough, and never as empty either. Refusing on unknown would stop every guarded vendor each
time the 6-hourly read fails. So the job runs, and `creative_jobs.vendor_balance_state` records that the balance was not
verified. Members cannot read that column.

## Where it runs

| Path | How it is covered |
| :-- | :-- |
| Studio quote and create, workflows | `creative_price` (0228's body plus one hunk, after the owner's switch) |
| API (`api_creative_quote` / `api_creative_create`) | `creative_price`; `api_creative_refusal` answers HTTP 503 `provider_unavailable` |
| Connected apps (`oauth_creative_quote` / `oauth_creative_create`) | `creative_price`; the same 503 through `api_creative_refusal` |
| Router (`route_model`) and failover (`reroute_creative_job`) | each candidate is priced through `creative_price`, so a refused vendor is skipped. With none left the answer is `no_model_available` |
| Film quote and start | `film_price` reads `creative_price`. `start_film` refuses with `provider_unavailable` before `reserve_credits` |
| Film take (`film_take_job`) | a BEFORE INSERT trigger on `creative_jobs` refuses the take's job. The worker fails the take with `provider_unavailable` through 0171, which charges a provider_error take nothing |
| A queued job whose vendor turned low after it was made | `advance_creative_job('submitting')` ends the unsent job and releases its hold through `creative_end_locked` |

### Not covered

- **The channel pipeline.** This covers `approve_storyboard`, `request_scene_regenerate`, `request_repurpose`,
  `start_series_episode`, the agent run, `api_create_video` and `oauth_create_video`. Their holds are render_jobs holds, and
  `main.py` picks the vendor (the narration voice, the video and image providers) at run time, not in SQL. This is a
  follow-up for the queue worker. The natural place is `modules/model_switch.check`, which already stops a run before it spends
  when its provider is switched off. It would call `provider_balance_state` with the service key.
- **Character swap** (`request_character_swap`). Its two models belong to vendors with no balance API (Kling, ByteDance), so
  the guard would always read `unchecked`.

## Alerts

These rows go into `alert_events` with `channel_id` null, so only a platform admin can read them. Each kind is written at most
once an hour per vendor and title.

| kind | severity | written when |
| :-- | :-- | :-- |
| `provider.balance_refused` | critical when empty, warn when low | an `api` reading leaves its vendor empty or low (a trigger on `provider_balances`), or the last gate ends a job |
| `provider.balance_unknown` | warn | a job proceeds on an unknown balance |

A refusal at quote or create cannot write a row of its own, because the refusal aborts its own transaction. So the operator
hears about it from the reading that closed the guard. The operator bot turns both kinds into Telegram alerts
(`modules/operator_bot/reliability.provider_guard_alerts`, en/ru/uz). The Command Center counts them once per kind, title and
day (`lib/alert-count.ts`).

## Changing a floor

Change a floor from the SQL editor. No API role writes the table.

```sql
update public.provider_balance_floors set low_below = 5000 where provider = 'elevenlabs' and metric = 'credits';
update public.provider_balance_floors set enabled = false where provider = 'runway';   -- stop guarding Runway
select public.provider_balance_state('elevenlabs'), public.provider_balance_state('runway');
```
