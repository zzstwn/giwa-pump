import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AmmoraV4LaunchCurveClient,
  assertAmmoraV4Config,
  buildCreateAmmoraV4Launch,
  classifyAmmoraV4ExactInputFill,
  getAmmoraProtocolFeePolicyV1,
  getAmmoraV4ConfigAtBlock,
  getAmmoraV4NextConfigId,
  getAmmoraV4PredictedLaunchAtBlock,
  parseAmmoraV4ConfigCreatedReceipt,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4MigratedReceipt,
  parseAmmoraV4SwapReceipt,
  planCreateAmmoraV4Config,
  planERC20Approvals,
  previewAmmoraLaunchFeeDistribution,
  verifyAmmoraV4CoreAtBlock,
  type AmmoraTransaction,
  type AmmoraV4ConfigSnapshot,
  type AmmoraV4LaunchCurveState,
} from '@ammora-protocol/sdk';
import {
  createWalletClient,
  custom,
  erc20Abi,
  formatEther,
  formatUnits,
  isAddress,
  parseUnits,
  type Address,
  type Hash,
} from 'viem';
import {
  CHAIN_ID,
  EXPLORER,
  FACTORY,
  FEE_POLICY,
  GRADUATION_ADAPTER,
  PROJECT,
  REGISTRY,
  WETH,
  bpsToPercent,
  buildOperatorConfig,
  creatorEffectiveBps,
  deployment,
  deriveFeePresets,
  explorerAddr,
  explorerTx,
  giwaSepolia,
  isUsableTemplate,
  ownerEffectiveBps,
  publicClient,
  shortAddr,
  sleep,
  withRpcRetry,
  type FeePreset,
} from './ammora';

interface Plan {
  title: string;
  lines: string[];
  /** Unsigned transactions in signing order. Nothing is sent until Confirm. */
  txs: { label: string; tx: AmmoraTransaction }[];
  onConfirmed?: (hashes: Hash[]) => Promise<void>;
}

const errText = (e: unknown) =>
  e instanceof Error ? ((e as { shortMessage?: string }).shortMessage ?? e.message) : String(e);

export default function App() {
  const [account, setAccount] = useState<Address | null>(null);
  const [walletChain, setWalletChain] = useState<number | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);

  const [block, setBlock] = useState<bigint | null>(null);
  const [coreOk, setCoreOk] = useState(false);
  const [protocolShareBps, setProtocolShareBps] = useState(2000);

  const [snapshots, setSnapshots] = useState<AmmoraV4ConfigSnapshot[]>([]);
  const [scanNote, setScanNote] = useState('Not scanned yet.');
  const [presetKey, setPresetKey] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [myConfigId, setMyConfigId] = useState(localStorage.getItem('giwa-pump:configId') ?? '');

  const [tokenName, setTokenName] = useState('');
  const [tokenSymbol, setTokenSymbol] = useState('');
  const [metadataURI, setMetadataURI] = useState('');
  const [launchConfigId, setLaunchConfigId] = useState(myConfigId);
  const [launched, setLaunched] = useState<{ token: Address; curve: Address } | null>(null);

  const [curveInput, setCurveInput] = useState(localStorage.getItem('giwa-pump:curve') ?? '');
  const [curveState, setCurveState] = useState<AmmoraV4LaunchCurveState | null>(null);
  const [progress, setProgress] = useState<{ progressBps: number; current: bigint; target: bigint } | null>(null);
  const [baseMeta, setBaseMeta] = useState<{ symbol: string; decimals: number } | null>(null);
  const [quoteMeta, setQuoteMeta] = useState<{ symbol: string; decimals: number } | null>(null);
  const [balances, setBalances] = useState<{ eth: bigint; quote: bigint; base: bigint } | null>(null);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('0.001');
  const [slippageBps, setSlippageBps] = useState(100);
  const [wrapAmount, setWrapAmount] = useState('0.01');

  const say = useCallback((line: string) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${line}`, ...l].slice(0, 60)), []);
  const wallet = useCallback(() => {
    if (!window.ethereum || !account) throw new Error('Connect a wallet first.');
    return createWalletClient({ account, chain: giwaSepolia, transport: custom(window.ethereum) });
  }, [account]);

  const presets = useMemo(() => deriveFeePresets(snapshots), [snapshots]);
  const templates = useMemo(() => snapshots.filter(isUsableTemplate), [snapshots]);
  const preset: FeePreset | undefined = presets.find(
    (p) => `${p.cliffFeeBps}/${p.creatorShareOfNonProtocolBps}/${p.postMigrationFeeBps}` === presetKey,
  );
  const template = templates.find((t) => t.configId.toString() === templateId);
  const preferredBps = PROJECT.preferredOwnerFeePercent * 100;
  const exactPreset = presets.find((p) => Math.abs(ownerEffectiveBps(p, protocolShareBps) - preferredBps) < 0.01);

  /* ---------------- wallet ---------------- */
  async function connect() {
    if (!window.ethereum) return say('No injected wallet found. Install MetaMask (or similar) and reload.');
    try {
      const accounts = (await window.ethereum.request({ method: 'eth_requestAccounts' })) as Address[];
      setAccount(accounts[0]);
      await switchChain();
      say(`Connected ${accounts[0]}`);
    } catch (e) {
      say(`Connect failed: ${errText(e)}`);
    }
  }

  async function switchChain() {
    if (!window.ethereum) return;
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: `0x${CHAIN_ID.toString(16)}` }],
      });
    } catch (e) {
      if ((e as { code?: number }).code === 4902) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: `0x${CHAIN_ID.toString(16)}`,
              chainName: deployment.chain.name,
              nativeCurrency: deployment.chain.nativeCurrency,
              rpcUrls: [deployment.chain.rpcUrls[0]],
              blockExplorerUrls: [EXPLORER],
            },
          ],
        });
      } else throw e;
    }
    const id = (await window.ethereum.request({ method: 'eth_chainId' })) as string;
    setWalletChain(parseInt(id, 16));
  }

  useEffect(() => {
    if (!window.ethereum) return;
    const onChain = (...args: unknown[]) => setWalletChain(parseInt(args[0] as string, 16));
    const onAccounts = (...args: unknown[]) => {
      const a = args[0] as Address[];
      setAccount(a[0] ?? null);
      setPlan(null); // a preview made for one wallet must never be signed by another
    };
    window.ethereum.on?.('chainChanged', onChain);
    window.ethereum.on?.('accountsChanged', onAccounts);
    return () => {
      window.ethereum?.removeListener?.('chainChanged', onChain);
      window.ethereum?.removeListener?.('accountsChanged', onAccounts);
    };
  }, []);

  /* ---------------- deployment + config scan ---------------- */
  const scanned = useRef(false);
  useEffect(() => {
    if (scanned.current) return;
    scanned.current = true;
    (async () => {
      try {
        setBusy('Verifying pinned deployment…');
        const chainId = await publicClient.getChainId();
        if (chainId !== CHAIN_ID) throw new Error(`RPC reports chain ${chainId}, expected ${CHAIN_ID}`);
        const head = await publicClient.getBlockNumber();
        setBlock(head);
        await verifyAmmoraV4CoreAtBlock(
          publicClient,
          { configRegistry: REGISTRY, launchFactory: FACTORY, graduationAdapter: GRADUATION_ADAPTER, feePolicy: FEE_POLICY },
          head,
        );
        setCoreOk(true);
        const policy = await getAmmoraProtocolFeePolicyV1(publicClient, FEE_POLICY, head);
        setProtocolShareBps(policy.protocolTradingFeeShareBps);
        say(`Deployment verified at block ${head}. Protocol share of trade fees: ${bpsToPercent(policy.protocolTradingFeeShareBps)}.`);

        setBusy('Scanning enabled launch configs for supported fee presets…');
        const next = await getAmmoraV4NextConfigId(publicClient, REGISTRY, head);
        const from = next > 90n ? next - 90n : 1n;
        const found: AmmoraV4ConfigSnapshot[] = [];
        for (let id = from; id < next; id += 4n) {
          const batch = [0n, 1n, 2n, 3n].map((o) => id + o).filter((x) => x < next);
          const rows = await Promise.allSettled(batch.map((x) => getAmmoraV4ConfigAtBlock(publicClient, REGISTRY, x, head)));
          for (const r of rows) if (r.status === 'fulfilled') found.push(r.value);
          setScanNote(`Scanned configs ${from}–${id + BigInt(batch.length) - 1n} of ${next - 1n}…`);
          await sleep(200);
        }
        setSnapshots(found);
        setScanNote(
          `Read ${found.length} configs (${from}–${next - 1n}) at block ${head}; ${found.filter((s) => s.enabled).length} enabled. Presets below are the only fee schedules this app will use.`,
        );
      } catch (e) {
        say(`Deployment check failed: ${errText(e)}`);
        setScanNote(`Scan failed: ${errText(e)}`);
      } finally {
        setBusy('');
      }
    })();
  }, [say]);

  useEffect(() => {
    if (!presetKey && presets.length) {
      const pick = exactPreset ?? presets[0];
      setPresetKey(`${pick.cliffFeeBps}/${pick.creatorShareOfNonProtocolBps}/${pick.postMigrationFeeBps}`);
    }
    if (!templateId && templates.length) {
      const sane = [...templates].sort((a, b) =>
        a.config.migrationQuoteThreshold < b.config.migrationQuoteThreshold ? -1 : 1,
      )[Math.floor(templates.length / 2)];
      setTemplateId(sane.configId.toString());
    }
  }, [presets, templates, presetKey, templateId, exactPreset]);

  /* ---------------- generic preview -> confirm ---------------- */
  async function gasLine(tx: AmmoraTransaction): Promise<string> {
    if (!account) return 'gas: connect wallet to estimate';
    try {
      const [gas, price] = await Promise.all([
        publicClient.estimateGas({ account, to: tx.to, data: tx.data, value: tx.value ?? 0n }),
        publicClient.getGasPrice(),
      ]);
      return `estimated gas ${gas} units ≈ ${formatEther(gas * price)} ETH (testnet, at current gas price)`;
    } catch {
      return 'gas: estimate unavailable (simulation may need a prior approval); wallet will show the final figure';
    }
  }

  async function confirmPlan() {
    if (!plan || !account) return;
    if (walletChain !== CHAIN_ID) return say(`Wallet is on chain ${walletChain ?? '?'}. Switch to GIWA Sepolia (${CHAIN_ID}) first.`);
    const current = plan;
    setPlan(null);
    const hashes: Hash[] = [];
    try {
      for (const step of current.txs) {
        setBusy(`Waiting for wallet signature: ${step.label}…`);
        say(`Preview confirmed by operator. Requesting signature: ${step.label} -> ${step.tx.to} value ${formatEther(step.tx.value ?? 0n)} ETH`);
        const hash = await wallet().sendTransaction({
          account,
          chain: giwaSepolia,
          to: step.tx.to,
          data: step.tx.data,
          value: step.tx.value ?? 0n,
        });
        hashes.push(hash);
        say(`Submitted ${step.label}: ${hash}`);
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new Error(`${step.label} reverted in block ${receipt.blockNumber}. Hash kept: ${hash}`);
        say(`Confirmed ${step.label} in block ${receipt.blockNumber}.`);
      }
      await current.onConfirmed?.(hashes);
    } catch (e) {
      say(`Stopped: ${errText(e)}${hashes.length ? ` Submitted hashes (reconcile before retrying): ${hashes.join(', ')}` : ''}`);
    } finally {
      setBusy('');
    }
  }

  /* ---------------- 1. register operator config ---------------- */
  async function previewRegisterConfig() {
    if (!account || !preset || !template) return say('Connect wallet, then pick a fee preset and a template config.');
    try {
      setBusy('Simulating Config registration…');
      const config = buildOperatorConfig(template, preset, account);
      assertAmmoraV4Config(config, template.segments);
      const simulated = await planCreateAmmoraV4Config(publicClient, REGISTRY, config, template.segments, account, account);
      setPlan({
        title: 'Register GIWA PUMP launch Config',
        lines: [
          `Registry ${REGISTRY} · Config owner / partner recipient / leftover receiver: ${account}`,
          `Template economics cloned from enabled config #${template.configId} (supply ${formatUnits(template.config.totalSupply, template.config.tokenDecimals)} tokens, ${template.config.tokenDecimals} decimals, graduates at ${formatEther(template.config.migrationQuoteThreshold)} WETH reserve, concentrated pool)`,
          `Fee preset (seen in ${preset.seenInConfigs} enabled config(s), e.g. #${preset.exampleConfigId}): total trade fee ${bpsToPercent(preset.cliffFeeBps)}, Creator ${bpsToPercent(creatorEffectiveBps(preset, protocolShareBps))} of trade, owner/partner ${bpsToPercent(ownerEffectiveBps(preset, protocolShareBps))} of trade, Ammora protocol ${bpsToPercent((preset.cliffFeeBps * protocolShareBps) / 10_000)} of trade, post-graduation pool fee ${bpsToPercent(preset.postMigrationFeeBps)}`,
          `Pool creation fee per launch: ${formatEther(config.poolCreationFee)} ETH (paid by each token Creator)`,
          `Simulation OK at block ${simulated.asOfBlock}. Expected configId ${simulated.expectedConfigId} (final ID comes from the receipt), config hash ${simulated.simulatedConfigHash}`,
          await gasLine(simulated.transaction),
          'This registers an immutable policy. Changing fees later means registering a new Config.',
        ],
        txs: [{ label: 'createConfig', tx: simulated.transaction }],
        onConfirmed: async ([hash]) => {
          const receipt = await publicClient.getTransactionReceipt({ hash });
          const created = parseAmmoraV4ConfigCreatedReceipt(receipt, REGISTRY);
          setMyConfigId(created.configId.toString());
          setLaunchConfigId(created.configId.toString());
          localStorage.setItem('giwa-pump:configId', created.configId.toString());
          say(`Config registered: id ${created.configId}, hash ${created.configHash}, owner ${created.owner}.`);
        },
      });
    } catch (e) {
      say(`Config preview failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  /* ---------------- 2. create token ---------------- */
  async function previewCreateToken() {
    if (!account) return say('Connect wallet first.');
    if (!tokenName.trim() || !tokenSymbol.trim()) return say('Token name and symbol are required.');
    if (!/^\d+$/.test(launchConfigId)) return say('Enter a numeric configId (register one above, or paste an existing enabled config).');
    try {
      setBusy('Reading config and simulating launch…');
      const head = await publicClient.getBlockNumber();
      const snap = await getAmmoraV4ConfigAtBlock(publicClient, REGISTRY, BigInt(launchConfigId), head);
      if (!snap.enabled) throw new Error(`Config ${launchConfigId} is disabled.`);
      const launch = {
        name: tokenName.trim(),
        symbol: tokenSymbol.trim().toUpperCase(),
        metadataURI: metadataURI.trim(),
        creatorMetadataURI: metadataURI.trim(),
        tokenDecimals: snap.config.tokenDecimals,
      };
      const built = buildCreateAmmoraV4Launch(launch, BigInt(launchConfigId), snap.config.poolCreationFee);
      const predicted = await getAmmoraV4PredictedLaunchAtBlock(publicClient, FACTORY, account, BigInt(launchConfigId), launch.metadataURI, head).catch(() => null);
      const tx: AmmoraTransaction = { to: FACTORY, data: built.data, value: built.value };
      // Simulate exactly what the wallet would sign.
      await publicClient.call({ account, to: tx.to, data: tx.data, value: tx.value });
      setPlan({
        title: `Launch ${launch.name} (${launch.symbol})`,
        lines: [
          `Factory ${FACTORY} · Creator (signer) ${account} · config #${launchConfigId} owned by ${snap.identity.owner}`,
          `Supply ${formatUnits(snap.config.totalSupply, snap.config.tokenDecimals)} ${launch.symbol} (${snap.config.tokenDecimals} decimals), quote ${snap.config.quoteToken}, graduates at ${formatEther(snap.config.migrationQuoteThreshold)} WETH reserve`,
          `Trade fee ${bpsToPercent(snap.config.cliffFeeBps)} total; Creator share of non-protocol ${bpsToPercent(snap.config.creatorShareOfNonProtocolBps)}, partner recipient ${snap.config.partnerRecipient}`,
          `Creation fee paid now: ${formatEther(built.value)} ETH`,
          predicted ? `Predicted token ${predicted.token} · bonding curve ${predicted.curve} (receipt is final)` : 'Token/curve addresses come from the confirmed receipt.',
          `Metadata URI: ${launch.metadataURI || '(empty)'}`,
          await gasLine(tx),
        ],
        txs: [{ label: 'createLaunch', tx }],
        onConfirmed: async ([hash]) => {
          const receipt = await publicClient.getTransactionReceipt({ hash });
          const created = parseAmmoraV4LaunchCreatedReceipt(receipt, FACTORY);
          setLaunched({ token: created.token, curve: created.curve });
          setCurveInput(created.curve);
          localStorage.setItem('giwa-pump:curve', created.curve);
          say(`Token live: ${created.token} · curve ${created.curve} · config ${created.configId}. Load the market below to trade.`);
        },
      });
    } catch (e) {
      say(`Launch preview failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  /* ---------------- 3. market / trade / graduation ---------------- */
  const curveClient = useCallback(
    (curve: Address) => new AmmoraV4LaunchCurveClient(publicClient, curve, { launchFactory: FACTORY, feePolicy: FEE_POLICY }),
    [],
  );

  async function loadMarket() {
    if (!isAddress(curveInput)) return say('Paste a bonding-curve address first.');
    try {
      setBusy('Reading curve state…');
      const curve = curveInput as Address;
      const head = await withRpcRetry(() => publicClient.getBlockNumber());
      const client = curveClient(curve);
      const state = await withRpcRetry(() => client.getStateAtBlock(head));
      const prog = await withRpcRetry(() => client.getMigrationProgressAtBlock(head));
      setCurveState(state);
      setProgress(prog);
      setBlock(head);
      const meta = async (token: Address) => ({
        symbol: await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
        decimals: await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
      });
      const bm = await withRpcRetry(() => meta(state.baseToken));
      const qm = await withRpcRetry(() => meta(state.quoteToken));
      setBaseMeta(bm);
      setQuoteMeta(qm);
      if (account) {
        const [eth, quote, base] = await Promise.all([
          publicClient.getBalance({ address: account }),
          publicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
          publicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
        ]);
        setBalances({ eth, quote, base });
      }
      localStorage.setItem('giwa-pump:curve', curve);
      say(`Curve ${curve}: status ${state.status}, fee now ${bpsToPercent(state.currentFeeBps)}, quote reserve ${formatUnits(state.quoteReserve, qm.decimals)} ${qm.symbol} / threshold ${formatUnits(state.migrationQuoteThreshold, qm.decimals)}.`);
    } catch (e) {
      say(`Market load failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function previewTrade() {
    if (!account || !curveState || !baseMeta || !quoteMeta) return say('Connect wallet and load a market first.');
    if (curveState.status !== 1) return say(`Curve status is ${curveState.status}, not active (1). No bonding-curve trade will be prepared.`);
    try {
      setBusy('Quoting configured market…');
      const curve = curveInput as Address;
      const client = curveClient(curve);
      const baseForQuote = side === 'sell';
      const inMeta = baseForQuote ? baseMeta : quoteMeta;
      const outMeta = baseForQuote ? quoteMeta : baseMeta;
      const amountIn = parseUnits(amount, inMeta.decimals);
      if (amountIn <= 0n) throw new Error('Amount must be positive.');
      const head = await publicClient.getBlockNumber();
      const quote = await client.quoteExactInputAtBlock(amountIn, baseForQuote, head);
      const fill = classifyAmmoraV4ExactInputFill(quote, baseForQuote);
      if (fill.kind === 'terminal-dust' || quote.amountOut === 0n) {
        return say('Quote is terminal-dust (zero output). Signing blocked — share curve/block/amount with the operator.');
      }
      if (fill.kind === 'partial') return say('Partial sell quote. Signing blocked — try a smaller amount.');
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const planned = await client.planSwapExactInput({
        includedAmountIn: amountIn,
        baseForQuote,
        allowPartialFill: fill.allowPartialFill,
        slippageBps,
        recipient: account,
        deadline,
      });
      const approvals = await planERC20Approvals(publicClient, account, planned.approvalRequirements);
      const approvalTxs = approvals.flatMap((a) =>
        a.transactions.map((tx) => ({ label: `approve ${shortAddr(a.requirement.token)} exact ${formatUnits(a.requirement.amount, inMeta.decimals)}`, tx })),
      );
      const snap = await getAmmoraV4ConfigAtBlock(publicClient, REGISTRY, curveState.configId, head).catch(() => null);
      const split = snap
        ? previewAmmoraLaunchFeeDistribution(planned.quote.fee, snap.config.creatorShareOfNonProtocolBps, false)
        : null;
      setPlan({
        title: `${side === 'buy' ? 'Buy' : 'Sell'} on bonding curve ${shortAddr(curve)}`,
        lines: [
          `Quote at block ${quote.asOfBlock}: pay ${formatUnits(amountIn, inMeta.decimals)} ${inMeta.symbol} -> expected ${formatUnits(planned.quote.amountOut, outMeta.decimals)} ${outMeta.symbol}, minimum ${formatUnits(planned.quote.minimumAmountOut, outMeta.decimals)} (${bpsToPercent(slippageBps)} slippage), deadline ${new Date(Number(deadline) * 1000).toLocaleTimeString()}`,
          fill.kind === 'graduation-boundary'
            ? `Graduation boundary: curve consumes ${formatUnits(fill.consumedAmountIn, inMeta.decimals)} and leaves ${formatUnits(fill.refundableAmountIn, inMeta.decimals)} ${inMeta.symbol} unused in your wallet. Migration is a separate transaction afterwards.`
            : `Full fill. Consumed input ${formatUnits(fill.consumedAmountIn, inMeta.decimals)} ${inMeta.symbol}.`,
          `Expected trade fee ${formatUnits(planned.quote.fee, inMeta.decimals)} ${inMeta.symbol} (${bpsToPercent(curveState.currentFeeBps)} current curve fee)` +
            (split
              ? ` — protocol ${formatUnits(split.protocolFeeNet, inMeta.decimals)}, Creator ${formatUnits(split.creatorFee, inMeta.decimals)}, partner/owner ${formatUnits(split.partnerFee, inMeta.decimals)}`
              : ''),
          approvalTxs.length
            ? `Plan: ${approvalTxs.length} exact-amount approval(s) first (spender ${planned.approvalRequirement.spender}), then the swap. No unlimited approval.`
            : 'Allowance already covers this trade. Plan: swap only.',
          `Swap target ${planned.transaction.to}, value ${formatEther(planned.transaction.value ?? 0n)} ETH, recipient ${account}`,
          await gasLine(planned.transaction),
        ],
        txs: [...approvalTxs, { label: `${side} swap`, tx: planned.transaction }],
        onConfirmed: async (hashes) => {
          const receipt = await publicClient.getTransactionReceipt({ hash: hashes[hashes.length - 1] });
          const swap = parseAmmoraV4SwapReceipt(receipt, curve, { trader: account, recipient: account, baseForQuote });
          say(`Swap reconciled: consumed ${formatUnits(swap.consumedAmountIn, inMeta.decimals)} ${inMeta.symbol}, received ${formatUnits(swap.amountOut, outMeta.decimals)} ${outMeta.symbol}, fee ${formatUnits(swap.fee, inMeta.decimals)}, left ${formatUnits(swap.amountLeft, inMeta.decimals)}.`);
          await loadMarket();
        },
      });
    } catch (e) {
      say(`Trade preview failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function previewWrap() {
    if (!account) return say('Connect wallet first.');
    try {
      const value = parseUnits(wrapAmount, 18);
      if (value <= 0n) throw new Error('Wrap amount must be positive.');
      const data = '0xd0e30db0' as const; // WETH deposit()
      const tx: AmmoraTransaction = { to: WETH, data, value };
      await publicClient.call({ account, to: WETH, data, value });
      setPlan({
        title: 'Wrap ETH to WETH',
        lines: [
          `Buys on this curve spend WETH (ERC-20), not native ETH. Wrap ${wrapAmount} ETH -> ${wrapAmount} WETH at ${WETH}. Keep some ETH back for gas.`,
          await gasLine(tx),
        ],
        txs: [{ label: 'WETH deposit', tx }],
        onConfirmed: async () => loadMarket(),
      });
    } catch (e) {
      say(`Wrap preview failed: ${errText(e)}`);
    }
  }

  async function previewMigrate() {
    if (!account || !curveState) return say('Connect wallet and load a market first.');
    if (curveState.status !== 2) return say(`Curve status is ${curveState.status}; migration preview only opens at status 2 (ready to migrate).`);
    try {
      setBusy('Simulating migration…');
      const curve = curveInput as Address;
      const head = await publicClient.getBlockNumber();
      const planned = await curveClient(curve).planMigrateAtBlock(head);
      setPlan({
        title: 'Graduate: migrate curve to liquidity pool',
        lines: [
          `Curve ${curve} reached its threshold. This separate, permissionless transaction creates the canonical pool.`,
          `Quote reserve ${formatEther(curveState.quoteReserve)} WETH, base reserve ${baseMeta ? formatUnits(curveState.baseReserve, baseMeta.decimals) : curveState.baseReserve.toString()} ${baseMeta?.symbol ?? ''}, migration fee policy ${bpsToPercent(20)} of migrated quote to protocol.`,
          `Target ${planned.transaction.to}, value ${formatEther(planned.transaction.value ?? 0n)} ETH, simulated at block ${planned.asOfBlock}.`,
          await gasLine(planned.transaction),
        ],
        txs: [{ label: 'migrate', tx: planned.transaction }],
        onConfirmed: async ([hash]) => {
          const receipt = await publicClient.getTransactionReceipt({ hash });
          const migrated = parseAmmoraV4MigratedReceipt(receipt, curve);
          say(`Graduated. Canonical pool ${migrated.canonicalPool}, base ${migrated.baseAmount}, quote ${migrated.quoteAmount}, liquidity ${migrated.liquidity}.`);
          await loadMarket();
        },
      });
    } catch (e) {
      say(`Migration preview failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  const statusLabel = (s?: number) =>
    s === 1 ? '1 · Active (bonding curve)' : s === 2 ? '2 · Ready to migrate' : s === 3 ? '3 · Migrated (graduated)' : `${s ?? '—'} · Unknown/inactive`;

  return (
    <main>
      <header>
        <div>
          <h1>🚀 {PROJECT.name}</h1>
          <p>Token launchpad on GIWA Sepolia (chain {CHAIN_ID}) · Ammora SDK 0.4.4 · testnet only, no real funds</p>
        </div>
        <div className="wallet">
          {account ? (
            <>
              <span className={walletChain === CHAIN_ID ? 'ok' : 'warn'}>
                {shortAddr(account)} · chain {walletChain ?? '?'}
              </span>
              {walletChain !== CHAIN_ID && <button onClick={() => switchChain().catch((e) => say(errText(e)))}>Switch to GIWA Sepolia</button>}
            </>
          ) : (
            <button className="primary" onClick={connect}>Connect wallet</button>
          )}
        </div>
      </header>

      {busy && <p className="busy">{busy}</p>}

      <section>
        <h2>Deployment (pinned SDK catalog)</h2>
        <ul className="grid">
          <li>Chain<b>{deployment.chain.name} · {CHAIN_ID}</b></li>
          <li>Config registry<a href={explorerAddr(REGISTRY)} target="_blank" rel="noreferrer">{shortAddr(REGISTRY)}</a></li>
          <li>Launch factory<a href={explorerAddr(FACTORY)} target="_blank" rel="noreferrer">{shortAddr(FACTORY)}</a></li>
          <li>Fee policy<a href={explorerAddr(FEE_POLICY)} target="_blank" rel="noreferrer">{shortAddr(FEE_POLICY)}</a></li>
          <li>WETH<a href={explorerAddr(WETH)} target="_blank" rel="noreferrer">{shortAddr(WETH)}</a></li>
          <li>Core verified<b className={coreOk ? 'ok' : 'warn'}>{coreOk ? `yes @ block ${block}` : 'checking…'}</b></li>
        </ul>
        <p className="note">{scanNote} Get test ETH from the <a href="https://faucet.giwa.io" target="_blank" rel="noreferrer">GIWA faucet</a>.</p>
      </section>

      <section>
        <h2>1 · Operator fee preset &amp; launch Config</h2>
        <p>
          Preferred owner fee: <b>{PROJECT.preferredOwnerFeePercent}% of each trade</b>. Ammora keeps{' '}
          {bpsToPercent(protocolShareBps)} of every trade fee, so the owner/partner can only receive a slice of the
          total fee — a flat 1% to the owner is{' '}
          {exactPreset ? (
            <b className="ok">supported by an existing preset (below, pre-selected)</b>
          ) : (
            <b className="warn">not present in the scanned presets — choose a supported preset instead</b>
          )}
          . This app never invents a fee: only schedules already used by enabled on-chain configs are offered.
        </p>
        <div className="presets">
          {presets.slice(0, 12).map((p) => {
            const key = `${p.cliffFeeBps}/${p.creatorShareOfNonProtocolBps}/${p.postMigrationFeeBps}`;
            const owner = ownerEffectiveBps(p, protocolShareBps);
            return (
              <label key={key} className={presetKey === key ? 'preset selected' : 'preset'}>
                <input type="radio" name="preset" checked={presetKey === key} onChange={() => setPresetKey(key)} />
                <b>Owner {bpsToPercent(owner)}</b>
                <span>Total fee {bpsToPercent(p.cliffFeeBps)} · Creator {bpsToPercent(creatorEffectiveBps(p, protocolShareBps))} · pool fee {bpsToPercent(p.postMigrationFeeBps)}</span>
                <span className="note">in {p.seenInConfigs} enabled config(s), e.g. #{p.exampleConfigId.toString()}{Math.abs(owner - preferredBps) < 0.01 ? ' · matches preferred 1%' : ''}</span>
              </label>
            );
          })}
          {!presets.length && <p className="note">Scanning configs…</p>}
        </div>
        <label>
          Template economics (supply / curve / graduation threshold cloned from an enabled config; recipients become your wallet)
          <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            {templates.map((t) => (
              <option key={t.configId.toString()} value={t.configId.toString()}>
                #{t.configId.toString()} · supply {formatUnits(t.config.totalSupply, t.config.tokenDecimals)} · graduates at {formatEther(t.config.migrationQuoteThreshold)} WETH · creation fee {formatEther(t.config.poolCreationFee)} ETH
              </option>
            ))}
          </select>
        </label>
        <button className="primary" disabled={!account || !preset || !template} onClick={previewRegisterConfig}>
          Preview Config registration
        </button>
        {myConfigId && <p className="note">Your registered configId: <b>{myConfigId}</b> (saved locally)</p>}
      </section>

      <section>
        <h2>2 · Create token</h2>
        <div className="row">
          <label>Name<input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="My Token" /></label>
          <label>Symbol<input value={tokenSymbol} onChange={(e) => setTokenSymbol(e.target.value)} placeholder="MTK" /></label>
          <label>Config ID<input value={launchConfigId} onChange={(e) => setLaunchConfigId(e.target.value)} inputMode="numeric" /></label>
          <label className="grow">Metadata URI (optional)<input value={metadataURI} onChange={(e) => setMetadataURI(e.target.value)} placeholder="ipfs://…" /></label>
        </div>
        <button className="primary" disabled={!account} onClick={previewCreateToken}>Preview token launch</button>
        {launched && (
          <p className="note">
            Live token <a href={explorerAddr(launched.token)} target="_blank" rel="noreferrer">{launched.token}</a> · curve{' '}
            <a href={explorerAddr(launched.curve)} target="_blank" rel="noreferrer">{launched.curve}</a>
          </p>
        )}
      </section>

      <section>
        <h2>3 · Bonding-curve market, quote &amp; trade</h2>
        <div className="row">
          <label className="grow">Bonding curve address<input value={curveInput} onChange={(e) => setCurveInput(e.target.value)} placeholder="0x…" /></label>
          <button onClick={loadMarket}>Load market</button>
        </div>
        {curveState && baseMeta && quoteMeta && (
          <>
            <ul className="grid">
              <li>Token<b>{baseMeta.symbol} · {shortAddr(curveState.baseToken)}</b></li>
              <li>Quote<b>{quoteMeta.symbol} · {shortAddr(curveState.quoteToken)}</b></li>
              <li>Status<b>{statusLabel(curveState.status)}</b></li>
              <li>Current fee<b>{bpsToPercent(curveState.currentFeeBps)}</b></li>
              <li>Quote reserve<b>{formatUnits(curveState.quoteReserve, quoteMeta.decimals)} / {formatUnits(curveState.migrationQuoteThreshold, quoteMeta.decimals)} {quoteMeta.symbol}</b></li>
              <li>Creator<b>{shortAddr(curveState.creator)}</b></li>
              <li>Partner recipient<b>{shortAddr(curveState.partnerRecipient)}</b></li>
              <li>Canonical pool<b>{curveState.canonicalPool === '0x0000000000000000000000000000000000000000' ? 'not graduated' : shortAddr(curveState.canonicalPool)}</b></li>
            </ul>
            {balances && (
              <p className="note">
                Your balances: {formatEther(balances.eth)} ETH · {formatUnits(balances.quote, quoteMeta.decimals)} {quoteMeta.symbol} ·{' '}
                {formatUnits(balances.base, baseMeta.decimals)} {baseMeta.symbol}
              </p>
            )}
            <div className="row">
              <label>Wrap ETH → WETH<input value={wrapAmount} onChange={(e) => setWrapAmount(e.target.value)} inputMode="decimal" /></label>
              <button disabled={!account} onClick={previewWrap}>Preview wrap</button>
            </div>
            <div className="row">
              <div className="side-toggle" role="group" aria-label="Trade side">
                <button type="button" className={side === 'buy' ? 'primary' : ''} onClick={() => { setSide('buy'); setAmount('0.001'); }}>Buy with {quoteMeta.symbol}</button>
                <button type="button" className={side === 'sell' ? 'primary' : ''} onClick={() => { setSide('sell'); setAmount('10000'); }}>Sell {baseMeta.symbol}</button>
              </div>
              <label>Amount ({side === 'buy' ? quoteMeta.symbol : baseMeta.symbol})<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></label>
              <label>Slippage (bps)<input type="number" min={0} max={5000} value={slippageBps} onChange={(e) => setSlippageBps(Number(e.target.value))} /></label>
              <button className="primary" disabled={!account} onClick={previewTrade}>Quote &amp; preview {side}</button>
            </div>
          </>
        )}
      </section>

      <section>
        <h2>4 · Graduation</h2>
        {curveState && progress ? (
          <>
            <div className="bar"><div style={{ width: `${Math.min(100, progress.progressBps / 100)}%` }} /></div>
            <p>
              {statusLabel(curveState.status)} · progress {bpsToPercent(progress.progressBps)} (
              {quoteMeta ? formatUnits(progress.current, quoteMeta.decimals) : progress.current.toString()} /{' '}
              {quoteMeta ? formatUnits(progress.target, quoteMeta.decimals) : progress.target.toString()} {quoteMeta?.symbol})
            </p>
            <p className="note">
              The final buy reaching the threshold and the migration that creates the pool are two separate
              transactions. After migration, trading moves to the canonical pool and pre-graduation Creator/Partner
              splits no longer apply.
            </p>
            <button className="primary" disabled={!account || curveState.status !== 2} onClick={previewMigrate}>
              Preview migration
            </button>
            {curveState.status === 3 && (
              <p className="note">Graduated. Canonical pool: <a href={explorerAddr(curveState.canonicalPool)} target="_blank" rel="noreferrer">{curveState.canonicalPool}</a></p>
            )}
          </>
        ) : (
          <p className="note">Load a market above to see graduation progress.</p>
        )}
      </section>

      {plan && (
        <section className="plan" role="dialog" aria-label="Transaction preview">
          <h2>Transaction preview — nothing signed yet</h2>
          <h3>{plan.title}</h3>
          <ul>{plan.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <p className="note">Signing order: {plan.txs.map((t) => t.label).join(' → ')}. Each step waits for its receipt; a failure stops the plan and keeps submitted hashes for reconciliation.</p>
          <div className="row">
            <button className="primary" onClick={confirmPlan}>Confirm &amp; request wallet signature</button>
            <button onClick={() => setPlan(null)}>Cancel preview</button>
          </div>
        </section>
      )}

      <section>
        <h2>Activity</h2>
        <pre>{log.length ? log.join('\n') : 'No activity yet.'}</pre>
      </section>
    </main>
  );
}
