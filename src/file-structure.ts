import fs from "fs-extra";
import path from "path";
import { all, Config } from "./common.js";

export const setupFileStructure = async (config: Config) => {
  console.log(`Using output directory: ${config.output}`);

  if (config.replaceOutput) {
    console.log(`Deleting ${config.output}...`);
    await fs.remove(config.output);
  }

  await fs.ensureDir(path.dirname(config.output));
  await fs.mkdir(config.output);
  await all(
    config.repos.map(repo => async () => {
      await fs.outputJSON(path.join(config.output, repo.name, "repo.json"), repo);
    })
  );

  console.log("Filestructure initialized.");
};
