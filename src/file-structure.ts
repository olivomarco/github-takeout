import fs from "fs-extra";
import path from "path";
import type { Config } from "./common.js";

export const setupFileStructure = async (config: Config) => {
  console.log(`Using output directory: ${config.output}`);

  if (config.replaceOutput) {
    console.log(`Deleting ${config.output}...`);
    await fs.remove(config.output);
  }

  await fs.ensureDir(path.dirname(config.output));
  await fs.mkdir(config.output);
};
