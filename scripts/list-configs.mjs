import { giwaSepoliaAutoRouteDeployment as d, getAmmoraV4NextConfigId, getAmmoraV4ConfigAtBlock, getAmmoraProtocolFeePolicyV1, planCreateAmmoraV4Config, assertAmmoraV4Config, AmmoraV4LaunchCurveClient, classifyAmmoraV4ExactInputFill, AmmoraDataApiClient } from '@ammora-protocol/sdk';
import { createPublicClient, http, formatEther } from 'viem';
const client = createPublicClient({ transport: http(d.chain.rpcUrls[0], { retryCount: 2, timeout: 30000, batch: false }) });
const head = await client.getBlockNumber();
const policy = await getAmmoraProtocolFeePolicyV1(client, d.contracts.launch.feePolicy, head);
console.log('block', head.toString(), 'protocolShareBps', policy.protocolTradingFeeShareBps);
const next = await getAmmoraV4NextConfigId(client, d.contracts.launch.configRegistry, head);
const snaps = [];
for (let id = next - 90n; id < next; id += 4n) {
  const batch = [0n,1n,2n,3n].map(o=>id+o).filter(x=>x<next);
  const rows = await Promise.allSettled(batch.map(x=>getAmmoraV4ConfigAtBlock(client, d.contracts.launch.configRegistry, x, head)));
  for (const r of rows) if (r.status==='fulfilled') snaps.push(r.value);
  await new Promise(r=>setTimeout(r,200));
}
console.log('snapshots', snaps.length, 'enabled', snaps.filter(s=>s.enabled).length);
const presets = new Map();
for (const s of snaps) { const c=s.config; if(!s.enabled||c.feeSchedulerMode!==0||c.dynamicFeeEnabled||c.rateLimiterEnabled) continue;
  const k=`${c.cliffFeeBps}/${c.creatorShareOfNonProtocolBps}/${c.postMigrationFeeBps}`;
  const owner=c.cliffFeeBps*(1-policy.protocolTradingFeeShareBps/10000)*(1-c.creatorShareOfNonProtocolBps/10000);
  const e=presets.get(k)||{k,ownerBps:owner,count:0,example:s.configId}; e.count++; presets.set(k,e); }
for (const p of [...presets.values()].sort((a,b)=>b.count-a.count).slice(0,12)) console.log('preset',p.k,'owner',p.ownerBps.toFixed(2),'bps count',p.count,'example',p.example.toString());
const exact=[...presets.values()].find(p=>Math.abs(p.ownerBps-100)<0.01);
console.log('exact 1% owner preset:', exact ?? 'NONE in scanned window');
// template + clone + simulate registration for a dummy operator (eth_call only)
const templates = snaps.filter(s=>{const c=s.config; return s.enabled && c.quoteToken.toLowerCase()===d.contracts.tokens.wrappedNative.toLowerCase() && c.migrationMode===0 && c.feeSchedulerMode===0 && !c.dynamicFeeEnabled && !c.rateLimiterEnabled && c.migrationQuoteThreshold>0n && c.migrationQuoteThreshold<=10n**19n;});
console.log('usable templates', templates.length, templates.slice(0,5).map(t=>t.configId.toString()));
const template = templates[Math.floor(templates.length/2)];
const [cliff, creator, post] = (exact?.k ?? [...presets.values()][0].k).split('/').map(Number);
const operator = '0x000000000000000000000000000000000000dEaD';
const config = { ...template.config, partnerRecipient: operator, leftoverReceiver: operator, cliffFeeBps: cliff, creatorShareOfNonProtocolBps: creator, postMigrationFeeBps: post, liquidityDistribution: { ...template.config.liquidityDistribution, partner: operator } };
assertAmmoraV4Config(config, template.segments);
try {
  const plan = await planCreateAmmoraV4Config(client, d.contracts.launch.configRegistry, config, template.segments, operator, operator);
  console.log('config plan SIMULATED ok. template', template.configId.toString(), 'expectedId', plan.expectedConfigId.toString(), 'hash', plan.simulatedConfigHash, 'to', plan.transaction.to);
} catch(e){ console.log('config plan simulation FAILED:', e.shortMessage||e.message); }
// find an active curve via Data API and quote it
try {
  const data = new AmmoraDataApiClient('https://ammora-giwa-sepolia-data.fly.dev');
  const launches = await data.getLaunches({ chainId: 91342n });
  const rows = launches.launches ?? launches.items ?? launches;
  console.log('data api launches shape:', Array.isArray(rows)?rows.length:Object.keys(launches));
  console.log(JSON.stringify(rows?.[0] ?? launches, (k,v)=>typeof v==='bigint'?v.toString():v, 2).slice(0,1500));
} catch(e){ console.log('data api failed:', e.message); }
