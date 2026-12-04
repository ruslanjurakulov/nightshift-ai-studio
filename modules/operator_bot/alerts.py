"""Proactive alerts: what is worth interrupting the owner for, and how not to
overdo it.

Payment problems (a rejected, failed or refunded provider event) are one more
kind, ``payment``: one alert per event and outcome, ids shortened, no free text.

The brand-channel poster is another, ``marketing``, and INFORMATION ONLY: a
count of drafts waiting for the owner, a post that ended ``dead`` or ``failed``
(with the named fix), a post that was sent (its kind and time). Never a post's
words, link, media or chat id; deciding stays in the app behind the second
factor, and there is no button here that could (modules/operator_bot/router.py).

The reliability alerts are one more family (modules/operator_bot/reliability.py): the dead-man switch
(a scheduled operator channel with no video by its publish hour + grace), a failed daily workflow run, a blocked
or failed-upload video, the scheduled readiness check and stale provider balances, kinds ``pipeline`` and
``health``. Their keys end in the UTC date (one alert per cause per channel per day) and the engine follows a
delivered one that has cleared with a single "recovered" note (:meth:`AlertEngine._recovered`).

Film Studio is one more kind, ``film`` (switch-on gates G3 and G4, docs/FILM_STUDIO.md): a settle that could not
capture a charge (critical, once per event), a segment the claim or the sweep skipped, from film_events or 0171's
security_events fallback (warn, once per event), a segment queued with no claim or holding a stale lease (warn, every
STUCK_COOLDOWN), and the sweep overdue by 0212's own measure (critical). Ids cut to 8, amounts, statuses, closed call
words and SQLSTATEs only; "never recorded" is not an alert and never reads as fine.

The film spend watch rides the same kind (the paid test film's hard cap, docs/studio/S2_LIVE_TEST.md): per film with an
open or recently settled segment, the KNOWN vendor dollars of its takes (a recorded usd_estimate, else quantity x the
registry's figure, labelled an estimate), plus what its failed calls would cost if the vendor billed what was asked (said
apart from the known dollars, never relabelling them; analysis.film_spend_watched), against
NIGHTSHIFT_FILM_SPEND_WARN_USD (warn, ``film:spend:<film>:<line>``) and NIGHTSHIFT_FILM_SPEND_STOP_USD (critical, the same key with the stop line, naming runbook step 6's stop ladder), and
a warning ``film:spend_unrecorded:<film>`` when a line has no dollar figure at all, because the cap cannot be watched
for it. Each once. It only reads: a person stops the film.

Detection is pure over the sources (:func:`detect`). Delivery is
:class:`AlertEngine`, which is where the restraint lives:

* **Dedupe.** Every alert has a stable key (``run:123``, ``worker:nightshift-01``).
  A key already seen is not sent again: for a one-off event (a failed job) for
  the 48 hours the store remembers, for a standing condition (a low balance, a
  silent worker) until its cooldown has passed.
* **Rate limit.** At most ``max_alerts_per_hour`` non-critical alerts an hour,
  and (separately, so neither starves the other) at most MAX_CRITICAL_PER_HOUR
  critical ones. Alerts of one kind in one pass are merged into one message, so
  a burst reads as one line list, not a stack of pings.
* **Quiet hours.** Only ``critical`` alerts (a worker gone silent, a security
  event) get through; the rest are held, NOT dropped: they are not recorded, so
  they go out after the window if they still apply.
* **Mute.** The Mute button silences one kind for 24 hours, or ``all`` for
  everything except critical alerts. Muted alerts are recorded as seen, so a
  mute never becomes a flood when it ends.
* **First run.** The first pass only records what already exists, and says so
  once, so turning the bot on does not announce the last day's history.
* **No memory, no message.** If the state cannot be read the engine sends
  nothing (modules/operator_bot/store.py).

An alert's text is built from ids, counts and fixed words only: a failed job is
"Render job #123 failed — <channel id>", never its log. Sending uses
``TelegramControl.send`` (scrubbed, split, never raising).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Callable, Optional

from modules.operator_bot import analysis, reliability
from modules.operator_bot.config import OperatorConfig
from modules.operator_bot.i18n import DEFAULT_LANGUAGE, t
from modules.operator_bot.sources import BOT_WORKER_ID, OperatorSources, age_label, parse_ts
from modules.operator_bot.store import AlertState, AlertStore, MUTE_FOR
from modules.operator_bot import views
from modules.tg_text import safe_id, short_id

logger = logging.getLogger(__name__)

#: How far back a one-off event (a failed job, a new approval) is still news.
#: Longer than the longest sensible quiet window, so a failure at 23:00 is
#: reported at 07:00.
EVENT_WINDOW = timedelta(hours=12)
#: Standing-condition cooldowns, minutes.
BALANCE_COOLDOWN = 12 * 60
WORKER_COOLDOWN = 3 * 60
STUCK_COOLDOWN = 6 * 60
CREATIVE_BURST = 3          # failures of one error code within the hour
CREATIVE_COOLDOWN = 3 * 60
#: The creative seam's estimate refusals (modules/creative_adapters.ESTIMATE_CODES; not imported, the bot stays light)
#: and their lines.
#: "_uncancelled": the DELETE failed or was not confirmed, so the task may still run and bill.
ESTIMATE_ALERTS = {"estimate_over_quote": "alert.creative_estimate_over",
                   "estimate_unreadable": "alert.creative_estimate_unreadable",
                   "estimate_over_quote_uncancelled": "alert.creative_estimate_over_uncancelled",
                   "estimate_unreadable_uncancelled": "alert.creative_estimate_unreadable_uncancelled"}
#: How far back a payment problem is still news. Inside the 48 hours the store
#: remembers, so an alert already sent is never sent a second time.
PAYMENT_WINDOW = timedelta(hours=24)
#: A silent worker whose last word is older than this is gone, not lost
#: (e.g. an old container id); the table keeps such rows for two weeks.
WORKER_LOST_MAX_AGE = timedelta(hours=24)
#: A send result (sent, failed, dead) is news for this long; inside the 48 hours
#: the store remembers, so it is announced once.
MARKETING_WINDOW = timedelta(hours=24)
#: Dedupe-key prefix of the drafts-waiting alert and of its silent markers
#: (``marketing:drafts:<count>[:<epoch>]``); see ``AlertEngine._gate_marketing_drafts``.
MARKETING_DRAFTS = "marketing:drafts:"
#: How far back a film event (a charge not captured, a skipped segment) is still news: inside the 48 hours the store
#: remembers, so one is announced once.
FILM_WINDOW = timedelta(hours=24)
#: The overdue sweep is a standing condition with customers' holds open: repeated like a lost worker.
FILM_SWEEP_COOLDOWN = WORKER_COOLDOWN

#: Critical alerts are not subject to quiet hours, mutes of "all" or the normal
#: hourly budget, but they are not unlimited: a flood of forged or merely noisy
#: events must not become a flood of pings. Generous and finite; the rest wait.
MAX_CRITICAL_PER_HOUR = 20
#: Rows the store refused that are remembered in memory (see AlertEngine), and for how long.
MAX_UNRECORDED = 500
LOOKBACK_UNRECORDED = timedelta(hours=48)

SEVERITY_ORDER = {"critical": 0, "warn": 1, "info": 2}


@dataclass(frozen=True)
class Alert:
    kind: str                       # one of views.ALERT_KINDS
    key: str                        # stable dedupe key
    severity: str                   # info | warn | critical
    line: str                       # one HTML-safe line
    channel_id: Optional[str] = None
    cooldown_min: int = 0           # 0 = one-off: never repeat while remembered


# -- detection -------------------------------------------------------------

def detect(ops: OperatorSources, low_credits: Optional[float] = None, lang: str = DEFAULT_LANGUAGE,
           verdicts: Optional[reliability.Verdicts] = None) -> list[Alert]:
    """Every alert that applies right now, worded in ``lang``. A source that
    cannot answer yields nothing: an unreadable table is not an incident, and
    `/health` says so. The dedupe keys never depend on the language. ``verdicts``
    collects what the reliability detectors could judge, for the "recovered" notes."""
    now, cfg = ops.now(), ops.cfg
    if low_credits is None:
        from modules import provider_balance
        low_credits = provider_balance.low_credit_threshold()
    since = now - EVENT_WINDOW
    out: list[Alert] = []

    rj = ops.render_jobs(since)
    if rj.ok:
        c = analysis.classify_render_jobs(rj.data, now, cfg)
        for r in c["failed"]:
            if (parse_ts(r.get("finished_at")) or now) < since:
                continue
            ch = safe_id(r.get("channel_id"))
            out.append(Alert("run", f"run:{safe_id(r.get('id'), 20)}", "warn",
                             t(lang, "alert.render_failed", id=safe_id(r.get("id"), 20), channel=ch,
                               attempt=r.get("attempts"), max=r.get("max_attempts")),
                             ch or None))
        for r in c["stuck"]:
            ch = safe_id(r.get("channel_id"))
            out.append(Alert("stuck", f"stuck:{safe_id(r.get('id'), 20)}", "warn",
                             t(lang, "alert.render_stuck", id=safe_id(r.get("id"), 20),
                               status=views.status_word(lang, r.get("status")),
                               age=age_label(parse_ts(r.get("created_at")), now), channel=ch),
                             ch or None, STUCK_COOLDOWN))

    cj = ops.creative_jobs(now - timedelta(hours=1))
    if cj.ok:
        c = analysis.classify_creative_jobs(cj.data, now, cfg)
        recent = [r for r in c["failed"] if (parse_ts(r.get("finished_at")) or now) >= now - timedelta(hours=1)]
        for code, n in analysis.count_by(recent, "error_code").items():
            if n >= CREATIVE_BURST:
                out.append(Alert("run", f"creative:{safe_id(code, 40)}", "warn",
                                 t(lang, "alert.creative_burst", n=n, code=safe_id(code, 40)),
                                 None, CREATIVE_COOLDOWN))
        # One alert per job, not a burst of three: a vendor estimate over the price means the price (or the
        # adapter's rate) is wrong for every job of that model, and the cancelled task may still be billed.
        for r in recent:
            code = r.get("error_code")
            if code in ESTIMATE_ALERTS:
                out.append(Alert("run", f"creative:estimate:{safe_id(r.get('id'), 40)}", "critical",
                                 t(lang, ESTIMATE_ALERTS[code], id=safe_id(r.get("id"), 8))))
        for r in c["stuck"]:
            out.append(Alert("stuck", f"stuck:job:{safe_id(r.get('id'), 40)}", "warn",
                             t(lang, "alert.creative_stuck", id=safe_id(r.get("id"), 8),
                               status=views.status_word(lang, r.get("status")),
                               age=age_label(parse_ts(r.get("created_at")), now)),
                             None, STUCK_COOLDOWN))

    bal = ops.balances()
    if bal.ok:
        for r in analysis.balance_flags(bal.data, low_credits):
            if r["low"]:
                out.append(Alert("balance", f"balance:{safe_id(r.get('provider'), 24)}", "warn",
                                 t(lang, "alert.balance_low", provider=safe_id(r.get("provider"), 24),
                                   metric=safe_id(r.get("metric"), 24), left=views.num(lang, r["remaining_n"]),
                                   threshold=views.num(lang, low_credits)),
                                 None, BALANCE_COOLDOWN))

    dep = ops.deploys()
    if dep.ok:
        for wf in dep.data:
            if not wf.get("ok"):
                continue
            run = analysis.latest_run(wf["runs"])
            if run and run.get("conclusion") in ("failure", "timed_out", "startup_failure"):
                label = wf["label"]
                out.append(Alert("deploy", f"{'deploy' if label == 'deploy' else 'ci:' + label}:{safe_id(run.get('id'), 20)}",
                                 "warn",
                                 t(lang, "alert.deploy_failed" if label == "deploy" else "alert.ci_failed",
                                   workflow=label, sha=safe_id(run.get("sha"), 7))))

    ws = ops.workers()
    if ws.ok:
        rows = analysis.classify_workers(ws.data, now)
        # A stale row is an old container's when a fresh one of the same role runs. Kind "other" is split by id
        # prefix (analysis.worker_role), and the bot's own row is judged on its own: neither may hide another
        # worker's silence. A later 'stopped' excuses a stale row ONLY from the same worker (analysis.worker_self):
        # another host stopped on purpose says nothing about a host that crashed. The film worker's id carries its
        # pid, so for it "the same worker" is the same host (restarted with its switch off).
        fresh_roles = {analysis.worker_role(w) for w in rows if w.get("state") in ("running", "starting")
                       and not w["stale"] and w.get("worker_id") != BOT_WORKER_ID}
        stopped_at: dict = {}
        for w in rows:
            at = parse_ts(w.get("updated_at"))
            if w.get("state") == "stopped" and at is not None and w.get("worker_id") != BOT_WORKER_ID:
                me = analysis.worker_self(w)
                stopped_at[me] = max(at, stopped_at.get(me, at))

        def accounted(w) -> bool:
            if w.get("worker_id") == BOT_WORKER_ID:
                return False
            me, at = analysis.worker_self(w), parse_ts(w.get("updated_at"))
            return analysis.worker_role(w) in fresh_roles or (at is not None and me in stopped_at and stopped_at[me] > at)

        for w in rows:
            wid = safe_id(w.get("worker_id"), 60)
            age = w["age_s"]
            if w["stale"] and not accounted(w) \
                    and age is not None and timedelta(seconds=age) <= WORKER_LOST_MAX_AGE:
                out.append(Alert("worker", f"worker:{wid}", "critical",
                                 t(lang, "alert.worker_lost", id=wid, kind=w.get("kind"),
                                   age=age_label(now - timedelta(seconds=age), now)),
                                 None, WORKER_COOLDOWN))
            elif w.get("state") == "failed" and age is not None and age <= 3600:
                out.append(Alert("worker", f"worker:{wid}:failed", "critical",
                                 t(lang, "alert.worker_failed", id=wid, kind=w.get("kind")),
                                 None, WORKER_COOLDOWN))

    pa = ops.publish_approvals()
    if pa.ok:
        for r in pa.data:
            ch = safe_id(r.get("channel_id"))
            out.append(Alert("approval", f"approval:{safe_id(r.get('id'), 40)}", "info",
                             t(lang, "alert.approval", channel=ch), ch or None))

    pay = ops.payment_events(now - PAYMENT_WINDOW)
    if pay.ok:
        out += _payment_alerts(pay.data, now, lang)

    mk = ops.marketing_summary()
    if mk.ok:
        out += _marketing_alerts(mk.data, now, lang)

    out += _film_alerts(ops, now, lang)

    au = ops.audit(since)
    if au.ok:
        for r in au.data:
            tgt = f" → {safe_id(r.get('target'), 40)}" if r.get("target") else ""
            out.append(Alert("audit", f"audit:{safe_id(r.get('id'), 40)}", "critical",
                             t(lang, "alert.security", action=safe_id(r.get("action"), 40), target=tgt),
                             safe_id(r.get("channel_id")) or None))

    # Silence and readiness: the dead-man switch, the daily workflow, per-video events, the scheduled doctor,
    # provider freshness. Guarded detector by detector inside (modules/operator_bot/reliability.py).
    out += reliability.detect(ops, now, low_credits, lang, verdicts if verdicts is not None else reliability.Verdicts())
    return out


def _payment_alerts(rows, now: datetime, lang: str) -> list[Alert]:
    """Payment problems as alerts. A bug here must not silence the other kinds."""
    out: list[Alert] = []
    try:
        c = analysis.classify_payments(rows, now - PAYMENT_WINDOW)
        # Rejected = paid but not credited (or a refund not applied): a person
        # must act. Failed = the provider retries. A refund or chargeback that
        # was applied is news, not an emergency. One alert per event and
        # outcome; the key holds only the tail of the provider's id.
        for outcome, severity, copy in (("rejected", "critical", "alert.payment_rejected"),
                                        ("failed", "warn", "alert.payment_failed"),
                                        ("refunds", "warn", "alert.payment_refund")):
            for r in c[outcome]:
                tail = safe_id(r.get("event_id"), 200)[-8:]
                if not tail:
                    continue
                out.append(Alert("payment", f"payment:{tail}:{outcome}", severity,
                                 t(lang, copy, id=short_id(r.get("event_id")),
                                   kind=views.payment_kind_word(lang, r.get("event_type")),
                                   amount=views.money(lang, r.get("amount_minor"), r.get("currency")))))
    except Exception as e:  # noqa: BLE001 - a malformed row must not end the pass
        logger.warning("payment alerts skipped (%s)", type(e).__name__)
        return []
    return out


def _marketing_alerts(summary, now: datetime, lang: str) -> list[Alert]:
    """The poster's three kinds of news, from counts and closed codes only. A
    bug here must not silence the other kinds."""
    out: list[Alert] = []
    try:
        st = analysis.marketing_state(summary)
        drafts = st["counts"]["draft"]
        if drafts:
            out.append(Alert("marketing", f"marketing:drafts:{drafts}", "info",
                             t(lang, "alert.marketing_draft_one" if drafts == 1 else "alert.marketing_drafts", n=drafts)))
        fail = st["failure"]
        if fail and fail["at"] is not None and now - MARKETING_WINDOW <= fail["at"] <= now + timedelta(minutes=5):
            stamp = int(fail["at"].timestamp())
            kind = views.marketing_kind_word(lang, fail["kind"])
            if fail["status"] == "dead":
                # CRITICAL: a post that may be live on the channel and could be sent again by mistake must not wait
                # for quiet hours or the hourly budget (the hourly cap of critical alerts still applies).
                out.append(Alert("marketing", f"marketing:dead:{stamp}", "critical",
                                 t(lang, "alert.marketing_dead", kind=kind, when=views.marketing_time(fail["at"]))))
            else:
                out.append(Alert("marketing", f"marketing:failed:{stamp}", "warn",
                                 t(lang, "alert.marketing_failed", kind=kind, code=views.code(fail["code"] or "?"),
                                   fix=views.marketing_fix(lang, fail["code"]), when=views.marketing_time(fail["at"]))))
        if st["sent_at"] is not None and now - MARKETING_WINDOW <= st["sent_at"] <= now + timedelta(minutes=5):
            out.append(Alert("marketing", f"marketing:sent:{int(st['sent_at'].timestamp())}", "info",
                             t(lang, "alert.marketing_sent", kind=views.marketing_kind_word(lang, st["sent_kind"]),
                               when=views.marketing_time(st["sent_at"]))))
    except Exception as e:  # noqa: BLE001 - a malformed answer must not end the pass
        logger.warning("marketing alerts skipped (%s)", type(e).__name__)
        return []
    return out


def _film_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    """Film Studio's switch-on gates G3 and G4 (docs/FILM_STUDIO.md). Each source on its own: one that cannot answer
    (0171 or 0212 not applied, a read refused) says nothing here and /health says why, and a bug in one costs the
    others nothing. Lines carry ids (cut to 8), amounts, statuses, closed call words and SQLSTATEs: never a prompt,
    a scene, the database's message or a customer's name."""
    out: list[Alert] = []
    for name, fn in (("events", _film_event_alerts), ("fallbacks", _film_fallback_alerts),
                     ("stuck", _film_stuck_alerts), ("sweep", _film_sweep_alerts), ("spend", _film_spend_alerts)):
        try:
            out += fn(ops, now, lang)
        except Exception as e:  # noqa: BLE001 - a malformed row must not end the pass
            logger.warning("film %s alerts skipped (%s)", name, type(e).__name__)
    return out


def _fid(value) -> str:
    return safe_id(value, 8) or "?"


def _film_event_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    sec = ops.film_alert_events(now - FILM_WINDOW)
    if not sec.ok:
        return []
    out = []
    for r in sec.data or []:
        eid = safe_id(r.get("id"), 20)
        if not eid or (parse_ts(r.get("created_at")) or now) < now - FILM_WINDOW:
            continue
        if r.get("event") == "segment_settled":
            amount = analysis.film_not_captured(r)
            if amount is None:
                continue
            # CRITICAL: credits were spent on a vendor for this film and the customer's hold could no longer pay them.
            out.append(Alert("film", f"film:not_captured:{eid}", "critical",
                             t(lang, "alert.film_not_captured", amount=views.num(lang, amount, 2),
                               org=_fid(r.get("org_id")), film=_fid(r.get("film_id")))))
        elif r.get("event") == "segment_skipped":
            out.append(Alert("film", f"film:skipped:{eid}", "warn",
                             t(lang, "alert.film_skipped", segment=_fid(r.get("segment_id")),
                               call=analysis.film_skip_call(r.get("call")), state=analysis.film_sqlstate(r.get("sqlstate")),
                               org=_fid(r.get("org_id")), film=_fid(r.get("film_id")))))
    return out


def _film_fallback_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    sec = ops.film_skip_fallbacks(now - FILM_WINDOW)
    if not sec.ok:
        return []
    out = []
    for r in sec.data or []:
        eid = safe_id(r.get("id"), 20)
        if not eid or (parse_ts(r.get("at")) or now) < now - FILM_WINDOW:
            continue
        out.append(Alert("film", f"film:skipped:sec:{eid}", "warn",
                         t(lang, "alert.film_skipped_fallback", segment=_fid(r.get("target")),
                           call=analysis.film_skip_call(r.get("call")), state=analysis.film_sqlstate(r.get("sqlstate")))))
    return out


def _film_stuck_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    sec = ops.film_open_segments()
    if not sec.ok:
        return []
    out = []
    for r in analysis.film_stuck_segments(sec.data, now):
        sid = safe_id(r.get("id"), 40)
        if not sid:
            continue
        key = "alert.film_queued_stuck" if r["why"] == "queued" else "alert.film_lease_stuck"
        out.append(Alert("film", f"film:stuck:{sid}", "warn",
                         t(lang, key, segment=_fid(sid), status=views.status_word(lang, r.get("status")),
                           age=age_label(r["since"], now), org=_fid(r.get("org_id"))),
                         None, STUCK_COOLDOWN))
    return out


def _film_sweep_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    sec = ops.film_sweep_status()
    if not sec.ok:
        return []
    st = analysis.film_sweep_state(sec.data)
    # Only an explicit true is an alert. None (never recorded, or a shape this reader does not know) is unknown: no
    # alert, and /health and the digest say "never recorded" rather than reading it as fine (CLAUDE.md #5).
    if st["overdue"] is not True:
        return []
    last = (t(lang, "film.sweep_last", age=age_label(st["last_at"], now)) if st["last_at"] is not None
            else t(lang, "film.sweep_never_completed"))
    # The stuck part only when 0212 says both numbers: a count with no age (or none at all) is not invented.
    stuck = (t(lang, "film.sweep_stuck", n=st["stuck"], minutes=st["oldest_stuck_min"])
             if st["stuck"] and st["oldest_stuck_min"] is not None else "")
    return [Alert("film", "film:sweep_overdue", "critical",
                  t(lang, "alert.film_sweep_overdue", minutes=st["after_min"] if st["after_min"] is not None else "?",
                    open=st["open"] if st["open"] is not None else "?", stuck=views.Raw(stuck), last=views.Raw(last)),
                  None, FILM_SWEEP_COOLDOWN)]


def usd_line(value) -> str:
    """A threshold as it appears in a dedupe key: ``6``, ``6.5`` (never ``6.00`` vs ``6``: one line, one key)."""
    return format(Decimal(str(value)).normalize(), "f")


SPEND_BASIS_KEYS = {"recorded": "film.spend_recorded", "estimated": "film.spend_estimated",
                    "estimated_highest": "film.spend_estimated_highest", "estimated_mixed": "film.spend_estimated_mixed"}


def spend_basis(lang: str, film: dict) -> views.Raw:
    """How a film's known dollars were arrived at, the failed calls kept apart from them (with what they would cost if the
    vendor billed what was asked), and the lines that have no figure (never counted as 0)."""
    basis = t(lang, SPEND_BASIS_KEYS.get(film.get("basis"), "film.spend_nothing_known"))
    failed = film.get("failed_estimate_usd")
    if failed is not None:
        basis += t(lang, "film.spend_failed_calls", n=film.get("failed_calls") or 0, usd=views.num(lang, failed, 2))
    extra = t(lang, "film.spend_unknown_lines", n=film["unknown"]) if film.get("unknown") else ""
    return views.Raw(basis + extra)


def spend_judged(lang: str, film: dict) -> views.Raw:
    """The words before "at or above the line": the lines are judged on the known dollars plus the failed calls' estimate
    (analysis.film_spend_watched), so when there are failed calls that total is said, not only the known sum printed before."""
    if film.get("failed_estimate_usd") is None:
        return views.Raw(t(lang, "film.spend_judged_known"))
    return views.Raw(t(lang, "film.spend_judged_with_failed", n=film.get("failed_calls") or 0,
                       total=views.num(lang, analysis.film_spend_watched(film), 2)))


def spend_watched_total(lang: str, film: dict) -> views.Raw:
    """What a film was ranked by, when it is more than its known dollars (its failed calls' estimate added)."""
    if film.get("failed_estimate_usd") is None:
        return views.Raw("")
    return views.Raw(t(lang, "film.spend_watched_total", total=views.num(lang, analysis.film_spend_watched(film), 2)))


def _film_spend_alerts(ops: OperatorSources, now: datetime, lang: str) -> list[Alert]:
    cfg = ops.cfg
    if getattr(cfg, "film_spend_error", ""):
        # The pass refuses to start on this (tools/run_operator_alerts.py); a caller that did not check must still not
        # judge a paid film against lines the owner did not set.
        return []
    sec = ops.film_spend(now - FILM_WINDOW)
    if not sec.ok:
        return []
    warn, stop = cfg.film_spend_warn_usd, cfg.film_spend_stop_usd
    out = []
    for f in sec.data or []:
        fid = safe_id(f.get("film_id"), 40)
        if not fid:
            continue
        common = dict(film=_fid(fid), org=_fid(f.get("org_id")), usd=views.num(lang, f["usd"], 2),
                      basis=spend_basis(lang, f), judged=spend_judged(lang, f), warn=views.num(lang, warn, 2),
                      stop=views.num(lang, stop, 2))
        watched = analysis.film_spend_watched(f)
        if watched >= stop:
            # CRITICAL: the next take could cross the owner's hard cap. The watch stops nothing: a person does.
            out.append(Alert("film", f"film:spend:{fid}:{usd_line(stop)}", "critical",
                             t(lang, "alert.film_spend_stop", **common)))
        elif watched >= warn:
            out.append(Alert("film", f"film:spend:{fid}:{usd_line(warn)}", "warn",
                             t(lang, "alert.film_spend_warn", **common)))
        if f.get("unknown"):
            out.append(Alert("film", f"film:spend_unrecorded:{fid}", "warn",
                             t(lang, "alert.film_spend_unrecorded", n=f["unknown"], **common)))
    return out


def last_draft_count(state: AlertState) -> int:
    """The drafts-waiting count last seen (announced, muted or silently noted), 0 when none or after a zero."""
    best, count = None, 0
    for at, key, _kind, _delivered, _sev in state.alerts:
        if key.startswith(MARKETING_DRAFTS):
            try:
                n = int(key[len(MARKETING_DRAFTS):].split(":")[0])
            except ValueError:
                continue
            if best is None or at >= best:
                best, count = at, n
    return count


# -- composition -----------------------------------------------------------

def compose(kind: str, alerts: list[Alert], cfg: OperatorConfig, held_back: int = 0,
            lang: str = DEFAULT_LANGUAGE) -> views.Reply:
    """One message for the alerts of one kind: a severity-led header, one line
    each, and buttons — Open (deep link), Mute 24h, Details."""
    top = min(alerts, key=lambda a: SEVERITY_ORDER.get(a.severity, 9)).severity
    lines = [t(lang, "alert.header", sev=t(lang, f"sev.{top}"), label=views.kind_label(lang, kind))]
    lines += [f"• {a.line}" for a in alerts[:10]]
    if len(alerts) > 10:
        lines.append(t(lang, "alert.more", n=len(alerts) - 10))
    if held_back:
        lines.append(t(lang, "alert.held_back", n=held_back))
    channels = {a.channel_id for a in alerts if a.channel_id}
    channel = channels.pop() if len(channels) == 1 else None
    page = views.KIND_PAGE.get(kind)
    open_btn = (views.url_button(t(lang, "btn.open"), views.app_link(cfg, page, channel)) if page
                else views.url_button(t(lang, "btn.open"), views.github_actions_link(cfg))
                if kind in views.GITHUB_KINDS else None)
    row = [x for x in (open_btn,) if x] + [
        views.cb(t(lang, "btn.mute24"), f"a:mute:{kind}"),
        views.cb(t(lang, "btn.details"), f"d:{kind}"),
    ]
    return views.Reply("\n".join(lines), [row])


# -- delivery --------------------------------------------------------------

@dataclass
class TickReport:
    state: str = "ok"            # ok | no_state | not_configured
    baseline: bool = False
    detected: int = 0
    sent: int = 0
    muted: int = 0
    deduped: int = 0
    quiet_held: int = 0
    rate_held: int = 0
    digest_sent: bool = False
    send_failed: int = 0
    #: The owner e-mail sink's pass (modules/operator_bot/owner_mail.py), None while it is off.
    mail: Optional[object] = None


class AlertEngine:
    def __init__(self, ops: OperatorSources, store: AlertStore, control, cfg: OperatorConfig,
                 low_credits: Optional[float] = None, held_fn: Optional[Callable[[], list]] = None,
                 owner_mail=None):
        self.ops, self.store, self.control, self.cfg = ops, store, control, cfg
        self.low_credits = low_credits
        self.held_fn = held_fn
        #: The e-mail sink beside Telegram (owner_mail.OwnerMail), or None: off. It sees the same
        #: detected events and the same alert state, and has a ledger of its own.
        self.owner_mail = owner_mail
        # What this process sent or marked whose row the store did not take (a
        # failed write). The store is the memory of record, but a write that
        # fails must not make the next pass send the same alert again and again,
        # nor lift the hourly cap: these are merged into the state read from the
        # store until the store has the row. Bounded, and only ever in memory.
        self._unrecorded: list = []
        self._digest_unrecorded: set = set()
        self._baseline_unrecorded = False

    def tick(self) -> TickReport:
        rep = TickReport()
        if not getattr(self.control, "enabled", False):
            rep.state = "not_configured"
            return rep
        now = self.ops.now()
        state = self.store.load(now, mail=True) if self.owner_mail is not None else self.store.load(now)
        if state is None:
            rep.state = "no_state"
            return rep

        self._merge_unrecorded(state, now)
        self.ops.reset()
        lang = self._language()
        verdicts = reliability.Verdicts()
        found = detect(self.ops, self.low_credits, lang, verdicts)
        found = found + self._recovered(state, verdicts) + self._blind(state, verdicts, now, lang)
        if self.owner_mail is not None:
            # One info note per day while the owner's e-mail is failing, through the same restraint as any alert.
            found = found + self.owner_mail.outage_alerts(state, now, lang)
        rep.detected = len(found)

        try:
            return self._telegram(found, state, rep, lang, now)
        finally:
            # The e-mail copy runs after Telegram (a slow mail provider must not delay a ping) and on its own
            # ledger: it neither waits for Telegram's baseline nor changes what Telegram records. It never raises.
            if self.owner_mail is not None:
                rep.mail = self.owner_mail.run(found, state, now, lang)

    def _recovered(self, state: AlertState, verdicts: reliability.Verdicts) -> list:
        """The "recovered" notes: an information alert for each delivered reliability alert that has cleared."""
        try:
            return reliability.recoveries(state, verdicts)
        except Exception as e:  # noqa: BLE001 - a bug here must not stop the alerts themselves
            logger.warning("recovered notes skipped (%s)", type(e).__name__)
            return []

    def _blind(self, state: AlertState, verdicts: reliability.Verdicts, now: datetime, lang: str) -> list:
        """"The dead-man switch cannot judge": a silent marker per hour while a source stays unreadable, and one
        information alert a day once that has lasted BLIND_AFTER_HOURS. Not before the first (baseline) pass."""
        try:
            if not state.armed or not verdicts.blind:
                return []
            markers, found = reliability.blind_alerts(state, verdicts.blind, now, lang)
            for m in markers:
                self._record(m, False, now)
            return found
        except Exception as e:  # noqa: BLE001
            logger.warning("blind-source notes skipped (%s)", type(e).__name__)
            return []

    def _telegram(self, found: list, state: AlertState, rep: TickReport, lang: str, now: datetime) -> TickReport:
        if not state.armed:
            return self._baseline(found, rep, lang, now)
        found = self._gate_marketing_drafts(found, state, now)

        quiet = self.cfg.in_quiet_hours(now)
        fresh = []
        for a in found:
            if self._deduped(a, state, now):
                rep.deduped += 1
            elif state.is_muted(a.kind, a.severity):
                rep.muted += 1
                self._record(a, False, now)
            elif quiet and a.severity != "critical":
                rep.quiet_held += 1
            else:
                fresh.append(a)

        # Critical and other alerts have separate hourly budgets, so a flood of
        # one cannot starve the other (and neither is unlimited).
        hour_ago = now - timedelta(hours=1)
        budget = max(0, self.cfg.max_alerts_per_hour - state.delivered_since(hour_ago, critical=False))
        crit_budget = max(0, MAX_CRITICAL_PER_HOUR - state.delivered_since(hour_ago, critical=True))
        fresh.sort(key=lambda a: (SEVERITY_ORDER.get(a.severity, 9), a.key))
        chosen, held = [], 0
        for a in fresh:
            if a.severity == "critical":
                if crit_budget > 0:
                    chosen.append(a)
                    crit_budget -= 1
                else:
                    held += 1
            elif budget > 0:
                chosen.append(a)
                budget -= 1
            else:
                held += 1
        rep.rate_held = held

        by_kind: dict = {}
        for a in chosen:
            by_kind.setdefault(a.kind, []).append(a)
        for i, (kind, items) in enumerate(by_kind.items()):
            reply = compose(kind, items, self.cfg, held_back=held if i == 0 else 0, lang=lang)
            if self.control.send(self.control.chat_id, reply.text, parse_mode=reply.parse_mode,
                                 reply_markup=reply.markup()):
                rep.sent += len(items)
                for a in items:
                    self._record(a, True, now)
            else:
                rep.send_failed += len(items)

        self._maybe_digest(state, now, quiet, rep, lang)
        return rep

    def _gate_marketing_drafts(self, found: list, state: AlertState, now: datetime) -> list:
        """Announce drafts waiting only when their count RISES above the last count seen.

        A key per count with a cooldown would swallow a NEW draft after 1 -> 0 -> 1 within a day, and would announce
        "1 post is waiting" because the owner approved one of two (their own action). So the memory is the count: every
        change is recorded (silently when it does not rise), 0 clears it, and a rise is announced under a fresh key.
        Nothing is repeated while the count stays the same; /marketing and /approvals show what waits."""
        mk = self.ops.marketing_summary()
        if not mk.ok:
            return found
        n = analysis.marketing_state(mk.data)["counts"]["draft"]
        if n is None:
            return found
        last = last_draft_count(state)
        rest = [a for a in found if not a.key.startswith(MARKETING_DRAFTS)]
        if n == last:
            return rest
        stamped = f"{MARKETING_DRAFTS}{n}:{int(now.timestamp())}"
        if n > last:
            mine = [a for a in found if a.key == f"{MARKETING_DRAFTS}{n}"]
            return rest + [replace(a, key=stamped) for a in mine]
        self._record(Alert("marketing", stamped, "info", ""), False, now)      # fell: remember it, say nothing
        return rest

    def _language(self) -> str:
        """The owner's chosen language, else the configured default."""
        try:
            return self.store.load_language() or self.cfg.language
        except Exception:
            return self.cfg.language

    def _deduped(self, a: Alert, state: AlertState, now: datetime) -> bool:
        seen = state.last_seen(a.key)
        if seen is None:
            return False
        return a.cooldown_min <= 0 or now - seen < timedelta(minutes=a.cooldown_min)

    def _record(self, a: Alert, delivered: bool, now: datetime) -> None:
        """Write the alert's row; when the store refuses, remember it here."""
        if self.store.record_alert(a.key, a.kind, delivered, a.severity, a.channel_id) is False:
            self._unrecorded.append((now, a.key, a.kind, delivered, a.severity))
            del self._unrecorded[:-MAX_UNRECORDED]

    def _merge_unrecorded(self, state: AlertState, now: datetime) -> None:
        keep = []
        for at, key, kind, delivered, sev in self._unrecorded:
            if now - at > LOOKBACK_UNRECORDED:
                continue
            if any(a[1] == key and a[0] >= at - timedelta(minutes=1) for a in state.alerts):
                continue                  # the store has it now
            keep.append((at, key, kind, delivered, sev))
            state.alerts.append((at, key, kind, delivered, sev))
        self._unrecorded = keep
        if self._baseline_unrecorded:
            state.baseline_seen = True

    def _baseline(self, found: list[Alert], rep: TickReport, lang: str = DEFAULT_LANGUAGE,
                  now: Optional[datetime] = None) -> TickReport:
        """First run: announce once, then mark what exists as seen."""
        rep.baseline = True
        ok = self.control.send(
            self.control.chat_id,
            t(lang, "alert.armed", n=len(found)),
            parse_mode="HTML", reply_markup={"inline_keyboard": [[views.cb(t(lang, "btn.menu"), "c:menu")]]})
        # Nothing is recorded unless the announcement went out: the marker row
        # is what makes the next pass "armed", and a failed send must be retried
        # rather than silently skipped.
        if ok:
            now = now or self.ops.now()
            for a in found:
                self._record(a, False, now)
            if self.store.record_alert("baseline", "baseline", False) is False:
                self._baseline_unrecorded = True    # announced once; do not announce again
        else:
            rep.send_failed += 1
        return rep

    def _maybe_digest(self, state: AlertState, now: datetime, quiet: bool, rep: TickReport,
                      lang: str = DEFAULT_LANGUAGE) -> None:
        h = self.cfg.digest_hour
        if h is None or quiet:
            return
        local_hour, date = self.cfg.local_hour(now), self.cfg.local_date(now)
        # From the chosen hour on, once per local date, and never in quiet hours:
        # a digest hour inside the quiet window goes out when the window ends.
        if local_hour < h or date in state.digest_dates or date in self._digest_unrecorded:
            return
        reply = send_digest_reply(self.ops, self.held_fn, lang)
        if self.control.send(self.control.chat_id, reply.text, parse_mode=reply.parse_mode,
                             reply_markup=reply.markup()):
            if self.store.record_digest(date) is False:
                self._digest_unrecorded.add(date)
                if len(self._digest_unrecorded) > 7:
                    self._digest_unrecorded.discard(min(self._digest_unrecorded))
            rep.digest_sent = True


def send_digest_reply(ops: OperatorSources, held_fn: Optional[Callable[[], list]] = None,
                      lang: str = DEFAULT_LANGUAGE) -> views.Reply:
    ops.reset()
    held = None
    try:
        held = held_fn() if held_fn is not None else held_runs(ops)
    except Exception:
        held = None
    return views.view_digest(ops, held, lang)


def held_runs(ops: OperatorSources) -> Optional[list]:
    """Runs waiting for a person's decision, from Supabase; None when unknown."""
    sec = ops.held_videos()
    return analysis.review_queue(sec.data) if sec.ok else None


# -- mute (the one safe write the bot does) --------------------------------

def mute(store: AlertStore, kind: str, now: datetime) -> Optional[datetime]:
    """Silence ``kind`` (or ``all``) for 24 hours. Returns when it ends, or None
    when the mute could not be recorded."""
    if kind != "all" and kind not in views.ALERT_KINDS:
        return None
    until = now + MUTE_FOR
    return until if store.record_mute(kind, until) else None


def unmute(store: AlertStore, kind: str) -> bool:
    if kind != "all" and kind not in views.ALERT_KINDS:
        return False
    return store.record_unmute(kind)
