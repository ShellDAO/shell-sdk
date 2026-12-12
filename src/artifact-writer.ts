import { constants } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import path from "node:path";

import type { ShellContractArtifact } from "./contracts.js";
import type { CompileSoliditySource } from "./contracts-compiler.js";

export async function writeArtifact(
  artifactPath: string,
  artifact: ShellContractArtifact,
  sources: CompileSoliditySource[],
  keystorePath?: string,
): Promise<void> {
  const json = `${JSON.stringify(artifact, null, 2)}\n`;
  const keystore = keystorePath === undefined ? undefined : await stat(keystorePath, { bigint: true });
  await mkdir(path.dirname(artifactPath), { recursive: true });
  // Check and write through the same handle, without truncating an input via a link.
  const file = await open(artifactPath, constants.O_WRONLY | constants.O_CREAT);
  try {
    const output = await file.stat({ bigint: true });
    if (keystore && keystore.dev === output.dev && keystore.ino === output.ino) {
      throw new Error("refusing to overwrite keystore with contract artifact");
    }
    for (const source of sources) {
      if (source.content != null) continue;
      const input = await stat(source.path, { bigint: true });
      if (input.dev === output.dev && input.ino === output.ino) {
        throw new Error(`refusing to overwrite Solidity source ${source.path}`);
      }
    }
    if (output.isFile()) await file.truncate(0);
    await file.writeFile(json, "utf8");
  } finally {
    await file.close();
  }
}
