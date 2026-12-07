import fs from "fs-extra";
import path from "path";
import type { Config } from "./common.js";

export const setupFileStructure = async (config: Config) => {
  console.log(`Using output directory: ${config.output}`);
  await fs.ensureDir(path.dirname(config.output));
  await fs.mkdir(config.output);
};

export async function exportToOutput(config: Config, run: (config: Config, existing?: boolean) => Promise<number>) {
  if (config.incremental && await fs.pathExists(config.output)) {
    return run(config, true);
  }
  if (!config.replaceOutput) {
    await setupFileStructure(config);
    return run(config);
  }

  let failed = 0;
  await replaceDirectory(config.output, async next => {
    console.log(`Preparing a replacement for ${config.output}`);
    await fs.mkdir(next);
    failed = await run({ ...config, output: next });
    if (failed > 0) console.error(`Kept the previous backup at ${config.output}.`);
    return failed === 0;
  });
  return failed;
}

export async function replaceDirectory(destination: string, prepare: (next: string) => Promise<boolean>) {
  const staging = await fs.mkdtemp(path.join(path.dirname(destination), ".github-takeout-"));
  const next = path.join(staging, "export");
  const previous = path.join(staging, "previous");
  let canCleanUp = true;
  try {
    if (!await prepare(next)) return;
    await fs.rename(destination, previous);
    try {
      await fs.rename(next, destination);
    } catch (error) {
      try {
        await fs.rename(previous, destination);
      } catch {
        canCleanUp = false;
        throw new Error(`Could not restore the previous backup to ${destination}. It is at ${previous}.`, { cause: error });
      }
      throw error;
    }
  } finally {
    if (canCleanUp) {
      await fs.remove(staging).catch(() => console.warn(`Could not remove temporary backup at ${staging}`));
    }
  }
}
