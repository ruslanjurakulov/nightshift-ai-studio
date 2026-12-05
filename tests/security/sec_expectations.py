"""What every table and every callable function is supposed to allow.

This file is the contract a migration signs. The catalog tests enumerate the
database (every RLS table in ``public``, every function the API roles could
reach) and fail on anything that is not declared here, so a new table or
function cannot ship without someone deciding — in review, in this file — who
may read it, who may write it, and whose rows it holds.

Table kinds
-----------
``Org(col)``      the row belongs to the organization in ``col``.
``Channel(col)``  the row belongs to the organization that owns the channel in
                  ``col``. ``null_is_platform``: a row with no channel is the
                  operator's global infrastructure.
``Video(col)``    the row belongs to the organization that owns the video's channel.
``Platform()``    operator-only data (the operator's providers, spend, roster).
``Public()``      readable by any signed-in user (and by anon if ``anon``):
                  price lists, region-wide public YouTube data. Nobody writes.
``Service()``     no API role reads or writes it; only the service key does.

``own_read``   the tenant can read its own rows (the positive control that
               keeps the isolation tests from passing vacuously).
``own_insert`` the tenant may insert a row into its own scope directly
               (an INSERT policy exists for the table).
``operator_reads``  False for a person's private inbox: the platform admin does
               not read it either (test_sec_notifications.py proves that).
``own_insert_setup``  SQL the tenant runs first, in the same transaction, for
               a table whose own-row insert needs something only the tenant
               can create (a render job needs its own fresh credit hold,
               migration 0041). Returns a jsonb of column values for the row;
               ``%(org)s`` is the tenant's organization.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional, Tuple


@dataclass(frozen=True)
class Kind:
    kind: str
    col: Optional[str] = None
    null_is_platform: bool = False
    own_read: bool = True
    own_insert: bool = False
    anon: bool = False
    # Columns to give fresh values when cloning a row for an insert attack,
    # beyond the primary key and unique constraints (expression indexes).
    mutate: Tuple[str, ...] = ()
    # Key columns to copy as they are when cloning (a fresh value would only break a foreign key, and the attack would be
    # refused for the wrong reason): agent_workflow_draft_versions keeps its draft, and gets a fresh version number.
    keep: Tuple[str, ...] = ()
    own_insert_setup: Optional[str] = None
    # False for a table that is one person's own inbox (notifications, 0064):
    # not even a platform admin reads another person's rows, so the "operator
    # still reads every tenant" check does not apply to it.
    operator_reads: bool = True


def Org(col="org_id", **kw) -> Kind:
    return Kind("org", col, **kw)


def Channel(col="channel_id", **kw) -> Kind:
    return Kind("channel", col, **kw)


def Video(col="video_id", **kw) -> Kind:
    return Kind("video", col, **kw)


def Person(col="owner_id", **kw) -> Kind:
    """One person's own rows (`col` is their auth uid), not their organization's and not the operator's: the owner reads
    them (sec_agent_drafts_0130 seeds a row for Alice and for Bob), nobody else does, and no API role writes them."""
    return Kind("person", col, operator_reads=False, **kw)


def Platform(**kw) -> Kind:
    return Kind("platform", own_read=False, **kw)


def Public(**kw) -> Kind:
    return Kind("public", own_read=False, **kw)


def Service(**kw) -> Kind:
    return Kind("service", own_read=False, **kw)


TABLES: Dict[str, Kind] = {
    # tenancy
    "organizations": Org("id"),
    # 0130: one person's Agent Builder plans and their saved versions; written only by save/delete_agent_workflow_draft().
    "agent_workflow_drafts": Person(),
    "agent_workflow_draft_versions": Person(keep=("draft_id",)),
    # No direct write for any API role since 0091: a workspace has one person (create_organization() adds it).
    "org_members": Org(mutate=("email",)),
    "app_members": Platform(),
    # channels and everything the pipeline writes about them
    # No direct INSERT for any API role since 0086: create_channel() is the way in
    # (so own_insert is False: the lab then proves the refusal).
    "channels": Org(),
    "channel_credentials": Channel(),
    "channel_token_refs": Service(),
    "channel_topic_performance": Channel(),
    "competitor_snapshots": Channel("chronos_channel_id"),
    "content_queue": Channel(),
    "content_series": Channel(own_insert=True),
    "demand_signals": Channel(),
    "feedback_signals": Channel(),
    "learnings": Channel(),
    "pipeline_runs": Channel(),
    "publish_approvals": Channel(own_insert=True),
    "review_intents": Channel(own_insert=True),
    "video_costs": Channel(),
    "videos": Channel(),
    "metrics_snapshots": Video(),
    "retention_points": Video(),
    # A customer's run carries a fresh, open queue hold of its own org (0041).
    "render_jobs": Channel(own_insert=True, own_insert_setup=(
        "select jsonb_build_object('credit_ref', r ->> 'job_id') "
        "from public.reserve_credits(%(org)s, 'rj-' || gen_random_uuid()::text, 60) r")),
    # mixed streams: channel rows are the tenant's, channel-less rows the operator's
    "system_events": Channel(null_is_platform=True),
    "alert_events": Channel(null_is_platform=True, own_insert=True),
    "app_audit_log": Channel(null_is_platform=True, own_insert=True),
    # credits
    "credit_accounts": Org(),
    "credit_transactions": Org(),
    "credit_reservations": Org(),
    "credit_refunds": Service(),
    # 0167 (BR-0034-01): the held part of a refund's shortfall, collected when the hold is released; the service key reads it.
    "credit_refund_recoveries": Service(),
    # 0172 (BR-0107-01): the held part of an owner's grant reversal shortfall, collected when the hold is released; the service key reads it.
    "credit_grant_reversal_recoveries": Service(),
    # 0084 (BR-G-001): the base rates, margins and notes are the operator's;
    # members read the rates as charged through credit_rates().
    "credit_prices": Platform(),
    "payment_events": Service(),
    # downloads and publishing
    "download_masters": Org(),
    "download_requests": Org(),
    "publish_requests": Org(own_insert=True),
    "social_accounts": Org(),
    "social_account_secrets": Service(),
    # public API
    "api_accounts": Org(),
    "api_settings": Org(),
    "api_keys": Org(),
    "api_creative_jobs": Org(),
    "api_ledger": Org(),
    "api_requests": Org(),
    "api_holds": Org(),
    "api_idempotency": Service(),
    "api_rate_counters": Service(),
    # 0168 (BR-0031-01): the held part of an API top-up refund's shortfall, collected when the hold is released; the service key reads it.
    "api_refund_recoveries": Service(),
    "api_prices": Public(anon=True),
    # web/API hardening (0042): written only by their security-definer functions
    "welcome_credit_claims": Service(),
    "web_rate_counters": Service(),
    "telegram_updates": Service(),
    # the operator's own providers and legacy global scores
    "provider_balances": Platform(),
    "provider_billing_settings": Platform(),
    "provider_topups": Platform(),
    "topic_performance": Platform(),
    # region-wide public YouTube data, owned by no channel (0018: deliberately global)
    "trending_snapshots": Public(),
    # media library (0038): rows appear only through its functions
    "media_assets": Org(),
    "media_uploads": Org(),
    "org_storage_quota": Org(),
    "media_storage_settings": Public(),
    # model registry (0035): signed-in users read sellable rows' public columns;
    # probe runs are the operator's evidence
    "model_registry": Public(),
    "model_probe_runs": Platform(),
    "model_terms_acceptance": Service(),
    # creative generations (0036) and their provider cost (0037: operator economics)
    "creative_jobs": Org(),
    "creative_job_events": Org(),
    "creative_job_costs": Platform(),
    # Model Router (0075, BR-L-022): a routed job's ranked candidates and tried
    # models. No API role at all (not even the service key): only the definer
    # functions create_creative_job / reroute_creative_job touch it.
    "creative_job_routes": Service(),
    # worker status (0045): the operator's view of the workers; written only by report_worker_status()
    "worker_status": Platform(),
}


# ── views ────────────────────────────────────────────────────────────────────
# A view must be declared here AND run with the caller's rights
# (security_invoker), or it reads past every policy of the tables under it.
# Only Platform views exist so far: nobody but the operator reads a row.

VIEWS: Dict[str, Kind] = {
    "creative_economics": Platform(),
}


# ── functions ────────────────────────────────────────────────────────────────
# name -> (anon may execute, authenticated may execute). Trigger functions and
# functions owned by an extension are not listed (nobody calls them directly).
#
# SERVICE: the workers' and webhooks' functions. Neither API role may call them.
# USER:    a signed-in user may call it; the function checks org membership or
#          platform admin itself (tests in test_sec_attacks.py prove the check).
# HELPER:  a read-only helper the RLS policies are built from; signed-in only
#          (0033: anon may not probe tenancy, e.g. channel_org of any id).
# HELPER_ANON: pure functions with nothing to reveal.
# API:     the public REST API's entry points: anon calls them with a key hash.

SERVICE = (False, False)
USER = (False, True)
API = (True, False)
HELPER_ANON = (True, True)
HELPER = (False, True)
# PRICE_LIST: a price list anyone may read, signed in or not (it names what a
#          member is already charged, never the margin): 0089.
PRICE_LIST = (True, True)

FUNCTIONS: Dict[str, Tuple[bool, bool]] = {
    # tenancy and roles (0007, 0018)
    # 0130: the only writers of the two draft tables; each binds to auth.uid() (test_sec_agent_workflow_drafts.py).
    "save_agent_workflow_draft": USER,
    "delete_agent_workflow_draft": USER,
    "accessible_channel_ids": HELPER,
    "accessible_org_ids": HELPER,
    "accessible_video_ids": HELPER,
    "app_members_empty": HELPER,
    "app_role_rank": HELPER_ANON,
    "bind_current_member": HELPER,
    "accept_org_invite": SERVICE,  # closed by 0091: no invitations
    "bind_org_memberships": USER,
    "decline_org_invite": SERVICE,  # closed by 0091: no invitations
    "my_confirmed_email": HELPER,
    "my_invites": SERVICE,  # closed by 0091: no invitations
    "channel_org": HELPER,
    "create_organization": USER,
    "current_app_role": HELPER,
    "default_org_id": HELPER_ANON,
    "in_default_org_roster": HELPER,
    "invite_org_member": SERVICE,  # closed by 0091: no invitations
    "is_org_member": HELPER,
    "is_platform_admin": HELPER,
    "my_organizations": HELPER,
    "org_role": HELPER,
    "platform_role": HELPER,
    "render_job_params_valid": HELPER_ANON,
    # credits (0020, 0021, 0027)
    "add_purchased_credits": SERVICE,
    "capture_credits": SERVICE,
    "credit_account_lock": SERVICE,
    "credit_log": SERVICE,
    "credit_release_locked": SERVICE,
    "credits_exempt": HELPER,
    "credits_round_up": HELPER,
    "credits_trusted_caller": SERVICE,
    "expire_credit_reservations": SERVICE,
    "grant_credits": USER,
    "record_payment_event": SERVICE,
    "refund_purchased_credits": SERVICE,
    "release_credits": SERVICE,
    "reserve_credits": USER,
    "start_credit_reservation": SERVICE,
    # render queue (0017)
    "claim_render_job": SERVICE,
    # channel tokens (0022)
    "channel_token_allowed_scopes": SERVICE,
    "channel_token_status": USER,
    "channel_token_trusted_caller": SERVICE,
    "read_channel_token": SERVICE,
    "revoke_channel_token": USER,
    "store_channel_token": USER,
    # social accounts and publishing (0028, 0029)
    "claim_publish_request": SERVICE,
    "publish_channel_connected": SERVICE,
    "publish_request_refusal": SERVICE,
    "read_social_token": SERVICE,
    "revoke_social_account": USER,
    "rotate_social_token": SERVICE,
    "set_social_account_status": SERVICE,
    "social_allowed_scopes": SERVICE,
    "social_destroy_secret": SERVICE,
    "social_put_secret": SERVICE,
    "social_token_ok": SERVICE,
    "social_trusted_caller": SERVICE,
    "store_social_account": USER,
    # paid downloads (0030)
    "claim_download_request": SERVICE,
    "download_credits_price": SERVICE,
    "download_fail_locked": SERVICE,
    "download_quality_side": SERVICE,
    "download_refund_locked": SERVICE,
    "finish_download_request": SERVICE,
    "forget_download_master": SERVICE,
    "record_download_master": SERVICE,
    "request_download": USER,
    # public API (0031)
    "api_account_lock": SERVICE,
    "api_act_as": SERVICE,
    "api_activate": USER,
    "api_add_topup": SERVICE,
    "api_adjust_balance": USER,
    "api_audit": SERVICE,
    "api_auth": API,
    "api_balance": API,
    "api_begin": SERVICE,
    "api_console": USER,
    "api_create_video": API,
    "api_creative_create": API,
    "api_creative_get": API,
    # 0162: the MCP Studio tools' model list and a generation's result files; anon with a key hash, behind api_begin.
    "api_creative_job_files": API,
    "api_creative_job_json": SERVICE,
    "api_creative_model_ok": SERVICE,
    "api_creative_models": API,
    "api_creative_month_credits": SERVICE,
    "api_creative_quote": API,
    "api_creative_refusal": SERVICE,
    "api_endpoint_scope": SERVICE,
    "api_err": SERVICE,
    "api_expire_holds_locked": SERVICE,
    "api_finish": SERVICE,
    "api_get_download": API,
    "api_get_job": API,
    "api_get_video": API,
    "api_hold_start": SERVICE,
    "api_idem_begin": SERVICE,
    "api_idem_end": SERVICE,
    "api_legacy_scopes": SERVICE,
    "api_list_channels": API,
    "api_list_connected_accounts": API,
    "api_list_videos": API,
    "api_log": SERVICE,
    "api_month_spend": SERVICE,
    "api_ok": SERVICE,
    "api_org_eligible": SERVICE,
    "api_refund_topup": SERVICE,
    "api_request_download": API,
    "api_request_publish": API,
    "api_scopes_valid": SERVICE,
    "api_set_monthly_limit": USER,
    "api_settle_locked": SERVICE,
    "api_tier_for": SERVICE,
    "api_tier_limits": SERVICE,
    "api_usage": USER,
    "api_video_json": SERVICE,
    "api_video_price": SERVICE,
    "create_api_key": USER,
    "create_scoped_api_key": USER,
    "revoke_api_key": USER,
    "set_api_key_access": USER,
    "set_api_key_limit": USER,
    # web/API hardening (0042)
    "take_web_rate": USER,
    "welcome_email_key": SERVICE,
    # media library (0038)
    "request_upload": USER,
    "begin_upload_receive": USER,
    "finish_upload_receive": USER,
    "soft_delete_asset": USER,
    "claim_media_upload": SERVICE,
    "reject_media_upload": SERVICE,
    "register_asset": SERVICE,
    "claim_media_purge": SERVICE,
    "mark_asset_purged": SERVICE,
    "media_mime_kind": SERVICE,
    "media_ext_mime": SERVICE,
    "media_clean_name": SERVICE,
    "media_normalize_mime": SERVICE,
    "media_quota_lock": SERVICE,
    "media_quota_limit": SERVICE,
    "media_pending_bytes": SERVICE,
    "media_uploads_sweep": SERVICE,
    # model registry (0035)
    "sellable_models": USER,
    # a vendor-announced shutdown date that has come ends the sale (0125); read inside sellable_models and creative_price only
    "model_past_shutdown": SERVICE,
    # the operator may try a hidden model marked operator_preview in the exempt organization (0139): the rule is read inside creative_price
    # and operator_preview_models only; the list answers no rows to everyone the rule refuses
    "creative_operator_preview": SERVICE,
    "operator_preview_models": USER,
    # the price list as charged, never the margin (0084)
    "credit_rates": USER,
    # what a video costs in credits, for the public price pages (0089)
    "public_video_rates": PRICE_LIST,
    "model_registry_admin": USER,
    "model_terms_acceptance_admin": USER,
    "owner_accept_model_terms": USER,
    "owner_revoke_model_terms": USER,
    "record_model_probe": SERVICE,
    "sync_model_registry": SERVICE,
    # creative jobs (0036): members quote / create / cancel; the worker runs them
    "quote_creative_job": USER,
    "create_creative_job": USER,
    "cancel_creative_job": USER,
    "claim_creative_job": SERVICE,
    "heartbeat_creative_job": SERVICE,
    "advance_creative_job": SERVICE,
    "finish_creative_job": SERVICE,
    "expire_creative_jobs": SERVICE,
    "creative_capability_supported": SERVICE,
    "creative_end_locked": SERVICE,
    "creative_expire_locked": SERVICE,
    "creative_job_json": SERVICE,
    "creative_job_log": SERVICE,
    "creative_json_int": SERVICE,
    "creative_params_problem": SERVICE,
    "creative_platform_release": SERVICE,
    "creative_platform_reserve": SERVICE,
    "creative_price": SERVICE,
    "creative_quantity": SERVICE,
    "creative_region_outcomes": SERVICE,
    "creative_regions_problem": SERVICE,
    "creative_refuse": SERVICE,
    # media inputs (0046): the source check is internal; the worker re-reads
    # the source of a job it holds and attaches the job's library outputs
    "creative_source_problem": SERVICE,
    "creative_job_source": SERVICE,
    "creative_job_source_checked": SERVICE,
    "creative_job_segment_source": SERVICE,
    "video_edit_valid_range": SERVICE,
    "attach_creative_job_assets": SERVICE,
    # voice tools (0050): a recording's length prices the job; read inside
    # creative_price only, never through the API
    "creative_source_seconds": SERVICE,
    # video tools (0052): the picture rules for a first or an end frame,
    # read inside creative_source_problem only
    "creative_picture_problem": SERVICE,
    # style inputs (0048): the kit check is internal; the worker reads the
    # style of a job it holds (its kit and @characters, in the job's org)
    "creative_style_problem": SERVICE,
    "creative_job_style": SERVICE,
    # provider costs (0037)
    "record_creative_job_cost": SERVICE,
    # worker status (0045): workers report; a signed-in user may ask only whether media checking runs
    "report_worker_status": SERVICE,
    "media_pipeline_state": USER,
}


# Migration 0034 (plans, entitlements, credit lots): tests/security/sec_plans_0034.py
import sec_plans_0034  # noqa: E402

sec_plans_0034.extend(TABLES, FUNCTIONS)

# Migration 0047 (style kits, characters): tests/security/sec_style_0047.py
import sec_style_0047  # noqa: E402

sec_style_0047.extend(TABLES, FUNCTIONS)

# Migration 0049 (media library folders): tests/security/sec_folders_0049.py
import sec_folders_0049  # noqa: E402

sec_folders_0049.extend(TABLES, FUNCTIONS)

# Migration 0054 (video editor projects and exports): tests/security/sec_editor_0054.py
import sec_editor_0054  # noqa: E402

sec_editor_0054.extend(TABLES, FUNCTIONS)

# Migration 0056 (Channel DNA): tests/security/sec_dna_0056.py
import sec_dna_0056  # noqa: E402

sec_dna_0056.extend(TABLES, FUNCTIONS)

# Migration 0057 (storyboard review): tests/security/sec_storyboard_0057.py
import sec_storyboard_0057  # noqa: E402

sec_storyboard_0057.extend(TABLES, FUNCTIONS)

# Migration 0058 (storyboard editing, re-open after a failed render): tests/security/sec_storyboard_0058.py
import sec_storyboard_0058  # noqa: E402

sec_storyboard_0058.extend(TABLES, FUNCTIONS)

# Migration 0072 (auto-captions): tests/security/sec_captions_0072.py
import sec_captions_0072  # noqa: E402

sec_captions_0072.extend(TABLES, FUNCTIONS)

# Migration 0064 (in-app notifications): tests/security/sec_notify_0064.py
import sec_notify_0064  # noqa: E402

sec_notify_0064.extend(TABLES, FUNCTIONS)

# Migration 0063 (operator margin report): tests/security/sec_margin_0063.py
import sec_margin_0063  # noqa: E402

sec_margin_0063.extend(TABLES, FUNCTIONS)

# Migration 0065 (the Style Library's add function): tests/security/sec_style_0065.py
import sec_style_0065  # noqa: E402

sec_style_0065.extend(TABLES, FUNCTIONS)

# Migration 0073 (workflow apps): tests/security/sec_workflows_0073.py
import sec_workflows_0073  # noqa: E402

sec_workflows_0073.extend(TABLES, FUNCTIONS)

# Migration 0075 (Model Router v1): tests/security/sec_router_0075.py
import sec_router_0075  # noqa: E402

sec_router_0075.extend(TABLES, FUNCTIONS)

# Migration 0076 (scene regeneration v2): tests/security/sec_scene_regen_0076.py
import sec_scene_regen_0076  # noqa: E402

sec_scene_regen_0076.extend(TABLES, FUNCTIONS)

# Migrations 0086-0088 (channel configuration lock, audit and rate hardening,
# failover reason): tests/security/sec_channel_lock_0086.py
import sec_channel_lock_0086  # noqa: E402

sec_channel_lock_0086.extend(TABLES, FUNCTIONS)

# Migration 0080 (multi-clip repurposing): tests/security/sec_repurpose_0080.py
import sec_repurpose_0080  # noqa: E402

sec_repurpose_0080.extend(TABLES, FUNCTIONS)

# Migration 0081 (the comment inbox): tests/security/sec_inbox_0081.py
import sec_inbox_0081  # noqa: E402

sec_inbox_0081.extend(TABLES, FUNCTIONS)

# Migration 0093 (MCP over OAuth): tests/security/sec_mcp_oauth_0093.py
import sec_mcp_oauth_0093  # noqa: E402

sec_mcp_oauth_0093.extend(TABLES, FUNCTIONS)

# Migration 0094 (extra credits switch, the Usage page): tests/security/sec_extra_credits_0094.py
import sec_extra_credits_0094  # noqa: E402

sec_extra_credits_0094.extend(TABLES, FUNCTIONS)

# Migration 0092 (Invite friends): tests/security/sec_friend_invites_0092.py
import sec_friend_invites_0092  # noqa: E402

sec_friend_invites_0092.extend(TABLES, FUNCTIONS)

# Migration 0096 (the unique @username): tests/security/sec_user_handles_0096.py
import sec_user_handles_0096  # noqa: E402

sec_user_handles_0096.extend(TABLES, FUNCTIONS)

# Migration 0103 (the retention e-mails, "video ready"): tests/security/sec_retention_0103.py
import sec_retention_0103  # noqa: E402

sec_retention_0103.extend(TABLES, FUNCTIONS)
# Telegram notification channels (0102): tests/security/sec_notify_channels_0102.py
import sec_notify_channels_0102  # noqa: E402

sec_notify_channels_0102.extend(TABLES, FUNCTIONS)

# Migration 0104 (first-party page counts): tests/security/sec_page_views_0104.py
import sec_page_views_0104  # noqa: E402

sec_page_views_0104.extend(TABLES, FUNCTIONS)

# Migration 0101 (private review links): tests/security/sec_review_links_0101.py
import sec_review_links_0101  # noqa: E402

sec_review_links_0101.extend(TABLES, FUNCTIONS)

# Migration 0105 (a chosen language for the customer notifications): tests/security/sec_notify_language_0105.py
import sec_notify_language_0105  # noqa: E402

sec_notify_language_0105.extend(TABLES, FUNCTIONS)

# Migration 0106 (idempotent video_costs mirror, owner provider spend): tests/security/sec_provider_spend_0106.py
import sec_provider_spend_0106  # noqa: E402

sec_provider_spend_0106.extend(TABLES, FUNCTIONS)

# Migration 0107 (owner safety: the second-factor gate, audited owner actions, security trail): tests/security/sec_owner_safety_0107.py
import sec_owner_safety_0107  # noqa: E402

sec_owner_safety_0107.extend(TABLES, FUNCTIONS)

# Migration 0108 (the brand-channel poster: posts, settings, showcase assets): tests/security/sec_marketing_0108.py
import sec_marketing_0108  # noqa: E402

sec_marketing_0108.extend(TABLES, FUNCTIONS)

# Migration 0109 (the operator bot's read of the brand-channel poster): tests/security/sec_marketing_summary_0109.py
import sec_marketing_summary_0109  # noqa: E402

sec_marketing_summary_0109.extend(TABLES, FUNCTIONS)

# Migration 0110 (promo and custom brand-channel posts, Telegram only): tests/security/sec_marketing_0110.py
import sec_marketing_0110  # noqa: E402

sec_marketing_0110.extend(TABLES, FUNCTIONS)

# Migration 0111 (video safety: provider choice, coded job errors, the hold sweep): tests/security/sec_video_safety_0111.py
import sec_video_safety_0111  # noqa: E402

sec_video_safety_0111.extend(TABLES, FUNCTIONS)

# Migration 0112 (Approve is a decision bound to the cut): tests/security/sec_approve_video_0112.py
import sec_approve_video_0112  # noqa: E402

sec_approve_video_0112.extend(TABLES, FUNCTIONS)

# Migration 0114 (the AI-disclosure settings that lower the platform label are a platform administrator's): tests/security/sec_ai_disclosure_lock_0114.py
import sec_ai_disclosure_lock_0114  # noqa: E402

sec_ai_disclosure_lock_0114.extend(TABLES, FUNCTIONS)

# Migration 0115 (the operator's own channels connect to YouTube from the Command Center): tests/security/sec_operator_channel_token_0115.py
import sec_operator_channel_token_0115  # noqa: E402

sec_operator_channel_token_0115.extend(TABLES, FUNCTIONS)

# Migration 0116 (publish when approved: the switch, the queue, the quota ledger): tests/security/sec_visibility_0116.py
import sec_visibility_0116  # noqa: E402

sec_visibility_0116.extend(TABLES, FUNCTIONS)

# Migration 0117 (Custom Voice: voice_profiles, consents, the voice-samples bucket, ownership): tests/security/sec_voice_profiles_0117.py
import sec_voice_profiles_0117  # noqa: E402

sec_voice_profiles_0117.extend(TABLES, FUNCTIONS)

# Migration 0119 (a spend limit an editor cannot raise or remove; the card's settings in one atomic merge): tests/security/sec_channel_settings_0119.py
import sec_channel_settings_0119  # noqa: E402

sec_channel_settings_0119.extend(TABLES, FUNCTIONS)

# Migration 0120 (Series Factory S2: series_plans, series_episodes, the series_plan queue kind): tests/security/sec_series_tables_0120.py
import sec_series_tables_0120  # noqa: E402

sec_series_tables_0120.extend(TABLES, FUNCTIONS)

# Migration 0121 (Custom Voice: the queue gates G2 and G3, the oracle on channel_voice_config_problem): tests/security/sec_voice_job_gates_0121.py
import sec_voice_job_gates_0121  # noqa: E402

sec_voice_job_gates_0121.extend(TABLES, FUNCTIONS)

# Migration 0124 (the owner's per-model and per-provider ON/OFF switch): tests/security/sec_model_switch_0124.py
import sec_model_switch_0124  # noqa: E402

sec_model_switch_0124.extend(TABLES, FUNCTIONS)

# Migration 0127 (the per-person and platform-wide plan caps on request_series_plan): tests/security/sec_series_plan_caps_0127.py
import sec_series_plan_caps_0127  # noqa: E402

sec_series_plan_caps_0127.extend(TABLES, FUNCTIONS)

# Migration 0131 (Ads Factory, Phase 1: brand kits, products, campaigns, concepts and their caps): tests/security/sec_ads_factory_0131.py
import sec_ads_factory_0131  # noqa: E402

sec_ads_factory_0131.extend(TABLES, FUNCTIONS)

# Migration 0132 (1440p and 4K editor exports, sold by the started minute; the owner's price row): tests/security/sec_editor_hires_0132.py
import sec_editor_hires_0132  # noqa: E402

sec_editor_hires_0132.extend(TABLES, FUNCTIONS)

# Migration 0133 (Ads Factory, Phase 2: the brand scan, domains proven by DNS TXT, priced scans): tests/security/sec_brand_scan_0133.py
import sec_brand_scan_0133  # noqa: E402

sec_brand_scan_0133.extend(TABLES, FUNCTIONS)

# Migration 0136 (exports up to 1080p sold by the started minute, the 1080p price on 0132's row): tests/security/sec_editor_export_paid_0136.py
import sec_editor_export_paid_0136  # noqa: E402

sec_editor_export_paid_0136.extend(TABLES, FUNCTIONS)

# Migration 0137 (Character Studio: priced character swaps, the consent trail, the gallery's cards and samples): tests/security/sec_character_swap_0137.py
import sec_character_swap_0137  # noqa: E402

sec_character_swap_0137.extend(TABLES, FUNCTIONS)

# Migration 0138 (the operator's Customers page: people, workspaces, credits spent and bought, read-only): tests/security/sec_operator_customers_0138.py
import sec_operator_customers_0138  # noqa: E402

sec_operator_customers_0138.extend(TABLES, FUNCTIONS)

# Migration 0145 (YouTube's "made for kids" declaration per video; a run's made_for_kids): tests/security/sec_made_for_kids_0145.py
import sec_made_for_kids_0145  # noqa: E402

sec_made_for_kids_0145.extend(TABLES, FUNCTIONS)

# Migration 0146 (Dodo Payments next to Paddle: the provider checks and the two provider-aware subscription functions): tests/security/sec_dodo_0146.py
import sec_dodo_0146  # noqa: E402

sec_dodo_0146.extend(TABLES, FUNCTIONS)

# Migration 0147 (MCP over OAuth on every plan; oauth_check_credits, one rate unit per OAuth tool call): tests/security/sec_mcp_free_tier_0147.py
import sec_mcp_free_tier_0147  # noqa: E402

sec_mcp_free_tier_0147.extend(TABLES, FUNCTIONS)

# Migration 0151 (the Studio's progress seed: the newest successful probe's seconds per model, signed-in only): tests/security/sec_model_probe_seconds_0151.py
import sec_model_probe_seconds_0151  # noqa: E402

sec_model_probe_seconds_0151.extend(TABLES, FUNCTIONS)

# Migration 0157 (the Credits page's Dodo purchase history: an owner/admin reads their own organization's credited payments): tests/security/sec_dodo_history_0157.py
import sec_dodo_history_0157  # noqa: E402

sec_dodo_history_0157.extend(TABLES, FUNCTIONS)

# Migration 0161 (ChatGPT keeps the client it registered: the collector spares a ChatGPT-only client 30 days, 3 a person): tests/security/sec_mcp_chatgpt_client_0161.py
import sec_mcp_chatgpt_client_0161  # noqa: E402

sec_mcp_chatgpt_client_0161.extend(TABLES, FUNCTIONS)

# Migration 0164 (the marketing site's live public counters, hidden behind an admin's switch): tests/security/sec_public_stats_0164.py
import sec_public_stats_0164  # noqa: E402

sec_public_stats_0164.extend(TABLES, FUNCTIONS)

# Migration 0165 (the referral programme: credits for a friend's first payment after a hold, capped, voided or taken back on a refund): tests/security/sec_referral_0165.py
import sec_referral_0165  # noqa: E402

sec_referral_0165.extend(TABLES, FUNCTIONS)

# Migration 0166 (Film Studio P1: films, their storyboard, references, takes and the append-only film_events; drafts only, no spend): tests/security/sec_films_0166.py
import sec_films_0166  # noqa: E402

sec_films_0166.extend(TABLES, FUNCTIONS)

# Migration 0171 (Film Studio P2: quote_film / start_film, one credit hold per film segment, the worker's settle functions): tests/security/sec_films_0171.py
import sec_films_0171  # noqa: E402

sec_films_0171.extend(TABLES, FUNCTIONS)

# Migration 0191 (the Studio's generations for a connected assistant: quotes, jobs and rate buckets of a connection's own, five
# token-only doors, every model off): tests/security/sec_mcp_oauth_creative_0191.py
import sec_mcp_oauth_creative_0191  # noqa: E402

sec_mcp_oauth_creative_0191.extend(TABLES, FUNCTIONS)
# Migration 0174 (rights acknowledgement: an append-only record of who took responsibility for which input, and the job start path
# refusing a model that requires one without it): tests/security/sec_rights_acknowledgement_0174.py
import sec_rights_acknowledgement_0174  # noqa: E402

sec_rights_acknowledgement_0174.extend(TABLES, FUNCTIONS)

# Migration 0182 (the owner analytics hub: owner-only reads of money, people, activity and jobs, and the export log):
# tests/security/sec_owner_analytics_0182.py
import sec_owner_analytics_0182  # noqa: E402

sec_owner_analytics_0182.extend(TABLES, FUNCTIONS)

# Migration 0192 (the adult attestation: one append-only answer per person, and the quote / route / job gate on it):
# tests/security/sec_adult_attestation_0192.py
import sec_adult_attestation_0192  # noqa: E402

sec_adult_attestation_0192.extend(TABLES, FUNCTIONS)

# Migration 0196 (a video run on Google needs an adult answer): one internal rule, read by the run gate and the video doors only.
FUNCTIONS.update({"render_run_google_stages": SERVICE})

# Migration 0198 (Film Studio P3: the switch per organization, the take's creative job): tests/security/sec_film_worker_0198.py
import sec_film_worker_0198  # noqa: E402

sec_film_worker_0198.extend(TABLES, FUNCTIONS)

# Migration 0183 (trend templates: anyone reads a published row, only the service key writes):
# tests/security/sec_creative_templates_0183.py
import sec_creative_templates_0183  # noqa: E402

sec_creative_templates_0183.extend(TABLES, FUNCTIONS)

# Migration 0184 (the owner analytics hub's costs: provider spend, balances, the owner's monthly cost entries):
# tests/security/sec_owner_costs_0184.py
import sec_owner_costs_0184  # noqa: E402

sec_owner_costs_0184.extend(TABLES, FUNCTIONS)

# Migration 0185 (frozen exchange rates for the owner's income register): tests/security/sec_owner_fx_0185.py
import sec_owner_fx_0185  # noqa: E402

sec_owner_fx_0185.extend(TABLES, FUNCTIONS)

# Migration 0187 (the rights acknowledgement asks about every file a job sends: failover, style kits, @characters, films):
# internal helpers only, called inside create_creative_job, reroute_creative_job and start_film (test_sec_breach_rights_ack_*.py).
FUNCTIONS.update({
    "rights_acknowledgement_subjects": SERVICE,
    "rights_acknowledgement_missing_among": SERVICE,
    "film_acknowledgement_missing": SERVICE,
    # 0200 (Film Studio P4b): the assembly worker's orphan discard, service role only (docs/studio/NIGHTSHIFT_AI.md).
    "film_discard_unrecorded_assembly": SERVICE,
})

# Migration 0189 (get_job_status names the video, list_videos newest first): internal helpers, called inside the API functions.
FUNCTIONS.update({
    "video_listed_at": SERVICE,
    "render_job_video_id": SERVICE,
})

# Migration 0193 (the names of the models on sale, read signed out by the landing page): tests/security/sec_public_models_0193.py
import sec_public_models_0193  # noqa: E402

sec_public_models_0193.extend(TABLES, FUNCTIONS)

# Migration 0197 (the owner's facts for Nightshift Brain: people and plans, system health): tests/security/sec_owner_brain_0197.py
import sec_owner_brain_0197  # noqa: E402

sec_owner_brain_0197.extend(TABLES, FUNCTIONS)

# Migration 0199 (Nightshift AI, the Studio's planning chat): tests/security/sec_ai_chat_0199.py
import sec_ai_chat_0199  # noqa: E402

sec_ai_chat_0199.extend(TABLES, FUNCTIONS)
# Migration 0261 returns only the author’s request state through the public invoker wrapper.
FUNCTIONS["ai_chat_research_attempt"] = USER

# Migration 0201 (the customer's Nightshift Brain dashboard facts): tests/security/sec_brain_org_facts_0201.py
import sec_brain_org_facts_0201  # noqa: E402

sec_brain_org_facts_0201.extend(TABLES, FUNCTIONS)

# Migration 0202 (channel research: closed caches and queue, member readers/writers, worker functions):
# tests/security/sec_research_0202.py
import sec_research_0202  # noqa: E402

sec_research_0202.extend(TABLES, FUNCTIONS)

# Migration 0203 (the owner's Nightshift AI: turn log and daily cap): tests/security/sec_owner_ai_0203.py
import sec_owner_ai_0203  # noqa: E402

sec_owner_ai_0203.extend(TABLES, FUNCTIONS)

# Migration 0208 (the database's country gate for Google models): geo_claim_country reads the web server's signed claim from the
# request headers for the gate trigger. No API role may call it, service_role included: a caller who could ask it directly could
# probe which claims the database accepts (tests/test_geo_gate_image_size_migration.py pins the revoke).
FUNCTIONS.update({"geo_claim_country": SERVICE})

# Migration 0209 (the owner's Nightshift AI conversation history): tests/security/sec_owner_ai_history_0209.py
import sec_owner_ai_history_0209  # noqa: E402

sec_owner_ai_history_0209.extend(TABLES, FUNCTIONS)

# Migration 0214 (does a film's voice model speak the film's language): tests/security/sec_voice_language_0214.py
import sec_voice_language_0214  # noqa: E402

sec_voice_language_0214.extend(TABLES, FUNCTIONS)

# Migration 0211 (one storyboard plan at a time per Nightshift AI conversation): tests/security/sec_ai_chat_plan_0211.py
import sec_ai_chat_plan_0211  # noqa: E402

sec_ai_chat_plan_0211.extend(TABLES, FUNCTIONS)

# Migration 0219 (the operator route for connected assistants, the ByteDance refusal, the recorded exposure): three internal
# helpers; tests/security/sec_operator_models_0219.py
import sec_operator_models_0219  # noqa: E402

sec_operator_models_0219.extend(TABLES, FUNCTIONS)

# Migration 0212 (the recorded film sweep: one row per runner, film_sweep and film_sweep_status for the service role only):
# tests/security/sec_film_sweep_0212.py
import sec_film_sweep_0212  # noqa: E402

sec_film_sweep_0212.extend(TABLES, FUNCTIONS)

# Migration 0215 (Film Studio: archive a paused or cancelled film, resume a paused one; the worker's id kept out of members' reads):
# tests/security/sec_film_resume_0215.py
import sec_film_resume_0215  # noqa: E402

sec_film_resume_0215.extend(TABLES, FUNCTIONS)

# Migration 0224 (dated credit prices, owner decision D7): credit_price_schedule is the owner's, written in the SQL editor; RLS on, no
# policy and no privilege for any API role, service_role included (tests/security/test_sec_dated_price_0224.py). credits_per_unit_now
# is creative_price's internal reader: no API role may call it (the schedule's future rows are the owner's plans).
TABLES.update({"credit_price_schedule": Service()})
FUNCTIONS.update({"credits_per_unit_now": SERVICE})

# Migration 0226 (only a member spends an organization's credits, on every path): tests/security/sec_org_spender_0226.py. No table and
# no function of its own (twenty-eight bodies replaced, each keeping its entry above); the hook keeps the pattern every migration follows.
import sec_org_spender_0226  # noqa: E402

sec_org_spender_0226.extend(TABLES, FUNCTIONS)

# Migration 0232 (one storyboard plan per film, its turns reserved at begin): tests/security/sec_film_lease_0232.py
import sec_film_lease_0232  # noqa: E402

sec_film_lease_0232.extend(TABLES, FUNCTIONS)

# Migration 0230 (the country gate reads an allow-list vendor's own list, BR-S6-04): no table, no new function; 0208's trigger
# function is replaced in place. tests/security/sec_geo_allowlist_0230.py
import sec_geo_allowlist_0230  # noqa: E402

sec_geo_allowlist_0230.extend(TABLES, FUNCTIONS)

# Migration 0231 (cancel audit: a workflow step's job asks the run's rule, every cancel recorded, no browser-written cancel row):
# tests/security/sec_cancel_audit_0231.py. No table and no function of its own.
import sec_cancel_audit_0231  # noqa: E402

sec_cancel_audit_0231.extend(TABLES, FUNCTIONS)

# Migration 0228 (music per request, S6): no new table or function; creative_price and creative_params_problem stay internal.
# tests/security/sec_music_per_request_0228.py
import sec_music_per_request_0228  # noqa: E402

sec_music_per_request_0228.extend(TABLES, FUNCTIONS)

# Migration 0233 (nobody adds, re-roles or removes a person on the platform roster from a browser, BR-L-213): no table, no new
# function; 0107's three roster functions become SERVICE. tests/security/sec_platform_roster_0233.py
import sec_platform_roster_0233  # noqa: E402

sec_platform_roster_0233.extend(TABLES, FUNCTIONS)

# Migration 0238 (0142's CHECK narrowed: a country-listed row may go on sale with its vendor's allow-list, behind 0230's gate): no
# table, no function. tests/security/sec_country_sale_0238.py
import sec_country_sale_0238  # noqa: E402

sec_country_sale_0238.extend(TABLES, FUNCTIONS)

# Migration 0235 (Film Studio: the operator's preview models, in the operator's own organization only): two internal four-argument
# overloads of 0166's film_check_model and 0171's film_model_problem, revoked from every API role. tests/security/sec_film_operator_preview_0235.py
import sec_film_operator_preview_0235  # noqa: E402

sec_film_operator_preview_0235.extend(TABLES, FUNCTIONS)

# Migrations 0246 (film_takes / film_segments progress columns, two service-role writers) and 0248 (a members' median read of take
# timings): tests/security/sec_take_progress_0246_0248.py
import sec_take_progress_0246_0248  # noqa: E402

sec_take_progress_0246_0248.extend(TABLES, FUNCTIONS)

# 0247 advertises the private topic to an allowed Film Studio viewer.
FUNCTIONS.update({"film_realtime_topic": USER})

# 0258's rollout setter is for the SQL Editor only.
FUNCTIONS.update({"set_film_studio_new_orgs_enabled": SERVICE})

# 0257's source and request records are private even to the worker's table API.
TABLES.update({"film_editor_cuts": Service(), "film_editor_import_requests": Service()})
FUNCTIONS.update({
    "film_editor_media_ready": SERVICE,  # internal only
    "film_editor_cut_for": SERVICE,  # internal only
    "film_record_editor_assembly": SERVICE,  # only service_role
    "get_film_editor_cut": USER,
    "import_film_editor_cut": USER,
    "get_editor_film_source": USER,
})

# 0273 (the vendor balance guard): the floors are the operator's (a platform admin reads them, no API role writes them); the state
# reader is the service key's (a worker-side follow-up); everything else is internal to the definer functions. Its three trigger
# functions are not callable and the catalog does not list them. tests/security/test_sec_vendor_balance_guard_0273.py attacks it.
TABLES.update({"provider_balance_floors": Platform()})
FUNCTIONS.update({
    "provider_balance_state": SERVICE,
    "model_vendor_balance_state": SERVICE,
    "provider_balance_alert": SERVICE,
    "vendor_balance_stop_unsent": SERVICE,
})
# Migration 0267 (sellable_models knows music; S6): no new table or function; sellable_models keeps 0192's grants.
# tests/security/sec_music_job_path_0267.py
import sec_music_job_path_0267  # noqa: E402

sec_music_job_path_0267.extend(TABLES, FUNCTIONS)

# Migration 0264 (draft number 0241; a film scene's own sound role and its spoken lines): four internal helpers, called only inside
# film_save_scenes and film_price; no API role may call them (tests/security/test_sec_film_dialogue_0264.py). The two columns are on 0166's film_scenes,
# whose table contract (members read 0166's column list, nobody writes) is unchanged.
FUNCTIONS.update({
    "film_dialogue": SERVICE,
    "film_dialogue_prompt": SERVICE,
    "film_clip_prompt": SERVICE,
    "film_sound_problem": SERVICE,
    # The review of live 0239, finding (a): the prompt a take sends with its style guide, counted inside film_price.
    "film_prompt_problem": SERVICE,
    # Finding (b): the pictures a film is queued with, read by the films_ref_snapshot trigger (trigger functions are not listed).
    "film_ref_snapshot": SERVICE,
})

# Migration 0275 (a failure never costs a Nightshift AI turn, and says why): tests/security/sec_brain_m1_0275.py
import sec_brain_m1_0275  # noqa: E402

sec_brain_m1_0275.extend(TABLES, FUNCTIONS)

# Migration 0266 (a film take and a workflow step carry the country their start verified): one closed table, two internal functions.
# tests/security/sec_geo_claim_carry_0266.py
import sec_geo_claim_carry_0266  # noqa: E402

sec_geo_claim_carry_0266.extend(TABLES, FUNCTIONS)

# Migration 0279 (a channel id may not be a reserved root URL segment): tests/security/sec_reserved_channel_ids_0279.py
import sec_reserved_channel_ids_0279  # noqa: E402

sec_reserved_channel_ids_0279.extend(TABLES, FUNCTIONS)
# Migration 0276 (the one writer of a Nightshift AI conversation's character sheets and film link, under its row lock; a trigger
# keeps them from every other BRIEF writer): tests/security/sec_sheets_writer_0276.py
import sec_sheets_writer_0276  # noqa: E402

sec_sheets_writer_0276.extend(TABLES, FUNCTIONS)
