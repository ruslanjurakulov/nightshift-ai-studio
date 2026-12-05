import Link from "next/link";
import { isSupabaseConfigured } from "@/lib/config";
import { getChannelPath } from "@/lib/channels-path-server";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import "../../../app-pages-g2.css";
import { AddChannelWizard } from "@/components/channels/AddChannelWizard";
import { secretNameOf } from "@/lib/providers";
import { CHANNEL_TOKEN_SECRET_PREFIX, YOUTUBE_SECRET_NAMES } from "@/lib/server/github-secrets";
import { getDictionary } from "@/lib/i18n/server";
import { configHints } from "@/lib/server/config-hints";
import { readChannelPrefill } from "@/lib/welcome";
import { isOperator } from "@/lib/auth/org-roles";
import { atLeast } from "@/lib/auth/roles";
import { StateBlock } from "@/components/states/StateBlock";
import { ErrorState } from "@/components/ReadError";
import { getChannelSetupAccess } from "@/lib/server/channel-setup-access";
import { ConnectStart } from "@/components/channels/ConnectStart";
import { isGoogleOAuthConfigured } from "@/lib/server/google-oauth";
import { socialConnectOpen } from "@/lib/server/social-oauth";
import { isConnectPlatform, parseConnectWord } from "@/lib/connect-picker";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function NewChannelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const sp = await searchParams;
  // What the person answered on /welcome, if they came from there.
  const prefill = readChannelPrefill(sp);
  // A connect that could not reach the pick screen comes back with one known word.
  const firstOf = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const word = parseConnectWord(firstOf(sp.connect));
  const platform = firstOf(sp.platform);
  const connectResult = word && isConnectPlatform(platform) ? { platform, word } : null;
  const [{ t, locale }, path, { workspace, canCreate, canYoutube, readFailed }] = await Promise.all([
    getDictionary(),
    getChannelPath(),
    getChannelSetupAccess(),
  ]);
  const canSetUp = canCreate || canYoutube;
  // Only the default workspace can confirm a manually created channel here.
  const canConfirm = Boolean(workspace?.is_default && atLeast(workspace.role, "admin"));
  const orgId = workspace?.id ?? null;
  const operator = await isOperator();

  return (
    <div className="rhythm ns-open mx-auto w-full max-w-3xl">
      <div className="flex flex-col gap-3">
        <Link href={path("/channels")} className="tap-link g2-link w-fit text-sm">
          ← {t.channels.title}
        </Link>
        <PageHeader
          icon="channels"
          title={t.channels.newTitle}
          subtitle={canSetUp ? <span className="[overflow-wrap:anywhere]">{t.channels.newSubtitle}</span> : undefined}
        />
      </div>
      {readFailed ? (
        <ErrorState retryFocusId="main" />
      ) : canSetUp ? (
        <ConnectStart
          canYoutube={canYoutube}
          canSocial={canCreate}
          configured={{
            youtube: isGoogleOAuthConfigured,
            instagram: socialConnectOpen("instagram", orgId),
            tiktok: socialConnectOpen("tiktok", orgId),
          }}
          result={connectResult}
          niche={prefill.niche}
          language={prefill.language}
        />
      ) : (
        <StateBlock title={workspace ? t.channels.setupRestricted : t.channels.setupWorkspaceRequired}>
          {workspace ? t.connectPicker.noPermission : t.channels.setupWorkspaceHint}
        </StateBlock>
      )}
      {canCreate && (
        <details className="g2-manual">
          <summary className="g2-manual-summary">{t.connectPicker.manualSummary}</summary>
          <p className="g2-note">{t.connectPicker.manualHint}</p>
          <AddChannelWizard
            orgId={orgId}
            canConfirm={canConfirm}
            initialNiche={prefill.niche}
            initialLanguage={prefill.language}
            // Secret names are server-only (lib/providers.ts): the vendor keys' names go to the platform operator alone, the only
            // one /api/setup/secrets lets write them (anyone else's wizard then draws no field for them).
            keyNames={operator ? { gemini: secretNameOf("gemini"), pexels: secretNameOf("pexels"), eleven: secretNameOf("elevenlabs") } : null}
            youtubeNames={{
              dataKey: YOUTUBE_SECRET_NAMES.dataKey,
              clientSecret: YOUTUBE_SECRET_NAMES.clientSecret,
              channelId: YOUTUBE_SECRET_NAMES.channelId,
              // The token secret's naming is the operator's: a customer connects YouTube on the Channels page (Vault).
              tokenPrefix: operator ? CHANNEL_TOKEN_SECRET_PREFIX : null,
            }}
            keysSetupHint={operator ? (configHints(locale)?.channels.keys ?? null) : null}
          />
        </details>
      )}
    </div>
  );
}
