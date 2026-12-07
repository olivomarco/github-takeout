#!/usr/bin/env node
import { setupFileStructure } from "./file-structure.js";
import { cloneCode } from "./code.js";
import { zipOutput } from "./zip.js";
import { downloadIssues } from "./issues.js";
import { downloadReleases } from "./releases.js";
import { interview } from "./interview.js";
import { all } from "./common.js";
import { downloadGeneralMetaData, downloadRepoMetaData } from "./meta.js";

(async () => {
  const { config, auth } = await interview();
  await setupFileStructure(config);
  await downloadGeneralMetaData(config);
  await all(
    config.repos.map(repo => async () => {
      await cloneCode(config, repo, auth);
      await downloadIssues(config, repo);
      await downloadReleases(config, repo);
      await downloadRepoMetaData(config, repo);
    }),
    5
  );
  await zipOutput(config);

  console.log("You are done!");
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
