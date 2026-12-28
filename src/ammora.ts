import {
  giwaSepoliaAutoRouteDeployment,
  type AmmoraV4Config,
  type AmmoraV4ConfigSnapshot,
} from '@ammora-protocol/sdk';
import { createPublicClient, defineChain, http, type Address } from 'viem';

/** Project preferences supplied by the operator. */
export const PROJECT = {
  name: 'GIWA PUMP',
  preferredOwnerFeePercent: 1,
} as const;

/**
 * Pinned deployment catalog from @ammora-protocol/sdk@0.4.4.
 * Nothing here is copied by hand: every address below is read out of the
 * catalog object the SDK ships, and the app refuses to run on any other chain.
 */
export const deployment = giwaSepoliaAutoRouteDeployment;

if (deployment.chain.id !== 91342) throw new Error('GIWA Sepolia (91342) required');
if (deployment.contracts.launch.protocolVersion !== 4) {
  throw new Error('This launchpad requires the V4 Launch deployment');
}

export const CHAIN_ID = deployment.chain.id;
export const REGISTRY = deployment.contracts.launch.configRegistry;
export const FACTORY = deployment.contracts.launch.factory;
export const FEE_POLICY = deployment.contracts.launch.feePolicy;
export const GRADUATION_ADAPTER = deployment.contracts.launch.graduationAdapter;
export const WETH = deployment.contracts.tokens.wrappedNative;
export const RPC_URL =
  (import.meta.env.VITE_GIWA_RPC_URL as string | undefined) || deployment.chain.rpcUrls[0];
export const EXPLORER = deployment.chain.blockExplorerUrl;

export const giwaSepolia = defineChain({
  id: CHAIN_ID,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: EXPLORER } },
  testnet: true,
});

/** Read-only client. Paced + long timeout: the public GIWA RPC is rate-limited. */
export const publicClient = createPublicClient({
  chain: giwaSepolia,
  transport: http(RPC_URL, { retryCount: 5, retryDelay: 1_500, timeout: 30_000, batch: false }),
});

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry transient RPC failures (rate limit / flaky public endpoint) with backoff. */
export async function withRpcRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (!/RPC Request failed|rate|429|timeout|fetch/i.test(msg) || i === attempts - 1) throw e;
      await sleep(1_500 * (i + 1));
    }
  }
  throw last;
}

export interface FeePreset {
  /** Total bonding-curve trade fee, bps of the traded amount. */
  cliffFeeBps: number;
  /** Creator share of the non-protocol part, bps. Partner (owner) gets the rest. */
  creatorShareOfNonProtocolBps: number;
  /** Post-graduation pool fee, bps. */
  postMigrationFeeBps: number;
  /** How many enabled on-chain configs use this exact preset. */
  seenInConfigs: number;
  exampleConfigId: bigint;
}

/**
 * Ammora's protocol share of every launch trade fee, read live from the fee
 * policy contract (2000 bps = 20% at the time of writing). The remainder is
 * split Creator/Partner by the Config. That is why an "owner fee" can only
 * ever be a slice of the total fee, never the whole of it.
 */
export function ownerEffectiveBps(preset: FeePreset, protocolShareBps: number): number {
  const nonProtocol = preset.cliffFeeBps * (1 - protocolShareBps / 10_000);
  return nonProtocol * (1 - preset.creatorShareOfNonProtocolBps / 10_000);
}

export function creatorEffectiveBps(preset: FeePreset, protocolShareBps: number): number {
  const nonProtocol = preset.cliffFeeBps * (1 - protocolShareBps / 10_000);
  return nonProtocol * (preset.creatorShareOfNonProtocolBps / 10_000);
}

/** Derive the supported fee presets from enabled configs already on chain. */
export function deriveFeePresets(snapshots: AmmoraV4ConfigSnapshot[]): FeePreset[] {
  const byKey = new Map<string, FeePreset>();
  for (const s of snapshots) {
    if (!s.enabled) continue;
    const c = s.config;
    // Static schedules only: a scheduled/dynamic fee is not a single preset number.
    if (c.feeSchedulerMode !== 0 || c.dynamicFeeEnabled || c.rateLimiterEnabled) continue;
    const key = `${c.cliffFeeBps}/${c.creatorShareOfNonProtocolBps}/${c.postMigrationFeeBps}`;
    const existing = byKey.get(key);
    if (existing) existing.seenInConfigs += 1;
    else
      byKey.set(key, {
        cliffFeeBps: c.cliffFeeBps,
        creatorShareOfNonProtocolBps: c.creatorShareOfNonProtocolBps,
        postMigrationFeeBps: c.postMigrationFeeBps,
        seenInConfigs: 1,
        exampleConfigId: s.configId,
      });
  }
  return [...byKey.values()].sort((a, b) => b.seenInConfigs - a.seenInConfigs);
}

/**
 * A template is only offered when its economics are sane for a public
 * launchpad: WETH quote, concentrated graduation, a reachable quote
 * threshold, and no scheduled/dynamic fee machinery.
 */
export function isUsableTemplate(s: AmmoraV4ConfigSnapshot): boolean {
  const c = s.config;
  return (
    s.enabled &&
    c.quoteToken.toLowerCase() === WETH.toLowerCase() &&
    c.migrationMode === 0 &&
    c.feeSchedulerMode === 0 &&
    !c.dynamicFeeEnabled &&
    !c.rateLimiterEnabled &&
    c.migrationQuoteThreshold > 0n &&
    c.migrationQuoteThreshold <= 10n ** 19n && // <= 10 WETH to graduate
    c.tokenDecimals >= 6 &&
    c.tokenDecimals <= 18
  );
}

/**
 * Build the operator's own Config: clone a proven template's curve/supply/
 * graduation economics, point every recipient at the operator wallet, and
 * apply only a fee preset that already exists in an enabled on-chain config.
 */
export function buildOperatorConfig(
  template: AmmoraV4ConfigSnapshot,
  preset: FeePreset,
  operator: Address,
): AmmoraV4Config {
  const c = template.config;
  return {
    ...c,
    partnerRecipient: operator,
    leftoverReceiver: operator,
    cliffFeeBps: preset.cliffFeeBps,
    creatorShareOfNonProtocolBps: preset.creatorShareOfNonProtocolBps,
    postMigrationFeeBps: preset.postMigrationFeeBps,
    liquidityDistribution: { ...c.liquidityDistribution, partner: operator },
  };
}

export const bpsToPercent = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
export const shortAddr = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
export const explorerTx = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const explorerAddr = (addr: string) => `${EXPLORER}/address/${addr}`;
