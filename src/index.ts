#!/usr/bin/env node
import { setupFileStructure } from "./file-structure.js";
import { exportRepositories } from "./export-repositories.js";
import { interview } from "./interview.js";
import { downloadGeneralMetaData } from "./meta.js";

(async () => {
  const { config, auth } = await interview();
  await setupFileStructure(config);
  await downloadGeneralMetaData(config);
  const failed = await exportRepositories(config, auth);
  console.log(`Exported ${config.repos.length - failed} of ${config.repos.length} repositories.`);
  if (failed > 0) {
    console.error(`${failed} repositories failed to export. See the errors above.`);
    process.exitCode = 1;
  }
  const {
    data: { rate: finalRateLimit },
  } = await config.octokit.rest.rateLimit.get();
  console.log(
    `\n\nRate Limit details\nYou currently have ${finalRateLimit.remaining} of ${finalRateLimit.limit} requests remaining.`
  );
  console.log(`This used up ${config.initialRatelimit.remaining - finalRateLimit.remaining} requests.`);
})().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
