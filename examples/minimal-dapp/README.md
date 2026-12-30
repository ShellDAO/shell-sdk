# Shell SDK — Minimal dApp Example

Demonstrates the core Shell SDK flow:
1. Generate a post-quantum key pair (ML-DSA-65)
2. Create a signer and derive address
3. Query balance from a Shell node
4. Build + sign a transaction (without broadcasting)

## Node.js (server / CLI)

```bash
# From the shell-sdk root:
npm install
npm run build

# Run the demo (points at localhost:8545 by default)
node examples/minimal-dapp/node-demo.mjs

# Point at a different RPC endpoint:
SHELL_RPC_URL=http://my-node:8545 node examples/minimal-dapp/node-demo.mjs
```

Expected output:
```
Address (0x + 64 hex): 0x…
Balance (wei): 0   ← 0 for a fresh account; fund it via the faucet
Signed tx type: 2
Signature length (bytes): 3309
Sender pubkey set: true

All done! Connect to a live node and call provider.sendTransaction(signed) to broadcast.
```

## Browser

From the SDK repository root, bundle the SDK and its dependencies for the
browser. Serve only the demo and the generated module from a temporary directory.

```bash
npm ci
npm run build
demo_dir=$(mktemp -d)
cp examples/minimal-dapp/browser-demo.html "$demo_dir/"
npx --yes esbuild@0.28.2 dist/index.js --bundle --platform=browser --format=esm --outfile="$demo_dir/shell-sdk.js"
python3 -m http.server 18080 --bind 127.0.0.1 --directory "$demo_dir"
```

Open [the demo](http://127.0.0.1:18080/browser-demo.html), click **Generate Key**,
then **Build & Sign Tx**. Expect a 3309-byte signature and an included public key.
The example never broadcasts the transaction. **Query Balance** is optional
and requires an RPC endpoint that allows requests from `http://127.0.0.1:18080`.

## Key sizes (ML-DSA-65 / FIPS 204)

| Field       | Bytes |
|-------------|-------|
| Public key  | 1952  |
| Secret key  | 4032  |
| Signature   | 3309  |

These match `pqcrypto-dilithium` v0.5 (used by shell-chain), confirming wire
compatibility. Both `"Dilithium3"` and `"MlDsa65"` keys use this algorithm.
