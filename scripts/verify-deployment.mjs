// Read-only: pinned SDK catalog vs live GIWA Sepolia. No wallet, no sends.
import { giwaSepoliaAutoRouteDeployment as d, verifyAmmoraV4CoreAtBlock, getAmmoraProtocolFeePolicyV1, getAmmoraV4NextConfigId } from '@ammora-protocol/sdk';
import { createPublicClient, http } from 'viem';
const client = createPublicClient({ transport: http(d.chain.rpcUrls[0], { retryCount: 2, timeout: 30000, batch: false }) });
const chainId = await client.getChainId();
const block = await client.getBlockNumber();
console.log('catalog chain', d.chain.id, d.chain.name, '| rpc chainId', chainId, '| block', block.toString());
console.log('registry', d.contracts.launch.configRegistry);
console.log('factory ', d.contracts.launch.factory);
console.log('feePolicy', d.contracts.launch.feePolicy, '| WETH', d.contracts.tokens.wrappedNative);
await verifyAmmoraV4CoreAtBlock(client, { configRegistry: d.contracts.launch.configRegistry, launchFactory: d.contracts.launch.factory, graduationAdapter: d.contracts.launch.graduationAdapter, feePolicy: d.contracts.launch.feePolicy }, block);
console.log('V4 core verified at block', block.toString());
const policy = await getAmmoraProtocolFeePolicyV1(client, d.contracts.launch.feePolicy, block);
console.log('protocol trading-fee share bps', policy.protocolTradingFeeShareBps, '| pool-creation share bps', policy.protocolPoolCreationFeeShareBps, '| migration fee bps', policy.protocolLiquidityMigrationFeeBps);
console.log('nextConfigId', (await getAmmoraV4NextConfigId(client, d.contracts.launch.configRegistry, block)).toString());
