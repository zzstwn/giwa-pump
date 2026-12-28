import { giwaSepoliaAutoRouteDeployment as d, AmmoraV4LaunchCurveClient } from '@ammora-protocol/sdk';
import { createPublicClient, http, formatEther, formatUnits, parseEther, erc20Abi } from 'viem';
const client = createPublicClient({ transport: http(d.chain.rpcUrls[0], { retryCount: 2, timeout: 30000, batch: false }) });
const curve = '0x0F0Db4851Aa286765EC870f2DcDfA7A11FC82fA7';
const token = '0x1a553103C32f02B0129e55f2c0B04AA999404ECf';
const wallet = '0xb78EfD01C82F6f7D10C1D1403cb7a552D38639D7';
const c = new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: d.contracts.launch.factory, feePolicy: d.contracts.launch.feePolicy });
const head = await client.getBlockNumber();
try {
  const state = await c.getStateAtBlock(head);
  console.log('state', JSON.stringify(state, (k, v) => typeof v === 'bigint' ? v.toString() : v));
} catch (e) { console.log('state error', e.shortMessage || e.message); }
try {
  const prog = await c.getMigrationProgressAtBlock(head);
  console.log('progress', JSON.stringify(prog, (k, v) => typeof v === 'bigint' ? v.toString() : v));
} catch (e) { console.log('progress error', e.shortMessage || e.message); }
const [name, symbol, supply, eth, weth] = await Promise.all([
  client.readContract({ address: token, abi: erc20Abi, functionName: 'name' }),
  client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
  client.readContract({ address: token, abi: erc20Abi, functionName: 'totalSupply' }),
  client.getBalance({ address: wallet }),
  client.readContract({ address: d.contracts.tokens.wrappedNative, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }),
]);
console.log(name, symbol, 'supply', formatUnits(supply, 9), 'wallet ETH', formatEther(eth), 'WETH', formatEther(weth));
for (const dir of [true, false]) {
  try {
    const q = await c.quoteExactInputAtBlock(10000n*10n**9n, dir, head);
    console.log('quote dir', dir, JSON.stringify(q, (k, v) => typeof v === 'bigint' ? v.toString() : v));
  } catch (e) { console.log('quote dir', dir, 'error', e.shortMessage || e.message); }
}
const rc = await client.getTransactionReceipt({ hash: '0x3ccd49bcb926726519303661643acb58813fa4fe41978ee04c0bd1b37f2d7249' });
console.log('tx', rc.status, 'gas', rc.gasUsed.toString(), 'block', rc.blockNumber.toString());
