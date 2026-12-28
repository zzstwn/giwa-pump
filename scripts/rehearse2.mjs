import { giwaSepoliaAutoRouteDeployment as d, getAmmoraV4ConfigAtBlock, buildCreateAmmoraV4Launch, getAmmoraV4PredictedLaunchAtBlock, AmmoraV4LaunchCurveClient } from '@ammora-protocol/sdk';
import { createPublicClient, http } from 'viem';
const client = createPublicClient({ transport: http(d.chain.rpcUrls[0], { retryCount: 2, timeout: 30000, batch: false }) });
const head = await client.getBlockNumber();
const snap = await getAmmoraV4ConfigAtBlock(client, d.contracts.launch.configRegistry, 195n, head);
const dummy = '0x000000000000000000000000000000000000dEaD';
const built = buildCreateAmmoraV4Launch({ name:'Rehearsal', symbol:'RHR', metadataURI:'', creatorMetadataURI:'', tokenDecimals: snap.config.tokenDecimals }, 195n, snap.config.poolCreationFee);
try { await client.call({ account: dummy, to: d.contracts.launch.factory, data: built.data, value: built.value }); console.log('createLaunch eth_call SIMULATED ok, value', built.value.toString()); }
catch(e){ console.log('createLaunch simulation FAILED:', e.shortMessage||e.message); }
try { const p = await getAmmoraV4PredictedLaunchAtBlock(client, d.contracts.launch.factory, dummy, 195n, '', head); console.log('predicted', p); }
catch(e){ console.log('predict failed:', e.shortMessage||e.message); }
const curve = new AmmoraV4LaunchCurveClient(client, '0xCc803Eb81b7Cf3a71dBF17d25E342e45F17be209', { launchFactory: d.contracts.launch.factory, feePolicy: d.contracts.launch.feePolicy });
try { const s = await curve.getStateAtBlock(head); console.log('sample curve state: status', s.status, 'config', s.configId.toString(), 'canonicalPool', s.canonicalPool, 'feeBps', s.currentFeeBps);
  const prog = await curve.getMigrationProgressAtBlock(head); console.log('progress', prog.progressBps, 'ready', prog.ready, 'migrated', prog.migrated); }
catch(e){ console.log('curve read FAILED:', e.shortMessage||e.message); }
