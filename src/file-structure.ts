import fs from "fs-extra";
import path from "path";
import type { Config } from "./common.js";

export const setupFileStructure = async (config: Config) => {
  console.log(`Using output directory: ${config.output}`);
  await fs.ensureDir(path.dirname(config.output));
  await fs.mkdir(config.output);
};

export async function exportToOutput(config: Config, run: (config: Config) => Promise<number>) {
  if (!config.replaceOutput) {
    await setupFileStructure(config);
    return run(config);
  }

  const staging = await fs.mkdtemp(path.join(path.dirname(config.output), ".github-takeout-"));
  const next = path.join(staging, "export");
  const previous = path.join(staging, "previous");
  let canCleanUp = true;
  try {
    console.log(`Preparing a replacement for ${config.output}`);
    await fs.mkdir(next);
    const failed = await run({ ...config, output: next });
    if (failed > 0) {
      console.error(`Kept the previous backup at ${config.output}.`);
      return failed;
    }

    await fs.rename(config.output, previous);
    try {
      await fs.rename(next, config.output);
    } catch (error) {
      try {
        await fs.rename(previous, config.output);
      } catch {
        canCleanUp = false;
        throw new Error(`Could not restore the previous backup to ${config.output}. It is at ${previous}.`, { cause: error });
      }
      throw error;
    }
    return 0;
  } finally {
    if (canCleanUp) {
      await fs.remove(staging).catch(() => console.warn(`Could not remove temporary backup at ${staging}`));
    }
  }
}
