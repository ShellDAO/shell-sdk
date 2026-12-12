export function findContractSource(
  contracts: Record<string, object> | undefined,
  contractName: string,
): string {
  const paths = Object.entries(contracts ?? {})
    .filter(([, byName]) => Object.hasOwn(byName, contractName))
    .map(([path]) => path);
  if (paths.length === 0) {
    throw new Error(`missing compiled contract ${contractName}`);
  }
  if (paths.length > 1) {
    throw new Error(`ambiguous contract ${contractName} found in ${paths.join(", ")}`);
  }
  return paths[0];
}
