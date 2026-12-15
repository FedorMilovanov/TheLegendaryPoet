/** Exact PR/run identity and actual required jobs; a green workflow alone is insufficient. */
export function readCertificationIdentity(payload, headSha) {
  const pr = payload?.pull_request;
  if (!Number.isSafeInteger(pr?.number) || pr.number <= 0 ||
      pr.head?.sha !== headSha || !pr.head?.ref ||
      !Number.isSafeInteger(pr.head?.repo?.id) ||
      !/^[0-9a-f]{40}$/.test(pr.base?.sha ?? '') || pr.base?.ref !== 'main' ||
      !Number.isSafeInteger(pr.base?.repo?.id)) {
    throw new Error('Missing or inconsistent exact pull_request event identity');
  }
  return { number: pr.number, headSha, headRef: pr.head.ref, headRepoId: pr.head.repo.id,
    baseSha: pr.base.sha, baseRef: pr.base.ref, baseRepoId: pr.base.repo.id };
}

export function latestMatchingRun(payload, identity, event) {
  return (payload.workflow_runs ?? []).filter(run =>
    run.head_sha === identity.headSha && run.event === event &&
    run.head_branch === identity.headRef && run.head_repository?.id === identity.headRepoId &&
    (run.pull_requests ?? []).some(pr => pr.number === identity.number &&
      pr.head?.sha === identity.headSha && pr.head?.ref === identity.headRef &&
      pr.head?.repo?.id === identity.headRepoId && pr.base?.sha === identity.baseSha &&
      pr.base?.ref === identity.baseRef && pr.base?.repo?.id === identity.baseRepoId))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0] ?? null;
}

export function assertRequiredJobs(payload, run, requiredJobs) {
  if (!Array.isArray(requiredJobs) || !requiredJobs.length ||
      new Set(requiredJobs).size !== requiredJobs.length ||
      requiredJobs.some(name => typeof name !== 'string' || !name)) {
    throw new Error('Invalid canonical required-job inventory');
  }
  if (!Array.isArray(payload.jobs) || payload.total_count !== payload.jobs.length) {
    throw new Error('Incomplete canonical workflow job inventory');
  }
  for (const name of requiredJobs) {
    const matches = payload.jobs.filter(job => job.name === name);
    if (matches.length !== 1) throw new Error(`Required job ${name} has ${matches.length} latest records`);
    const job = matches[0];
    if (job.run_id !== run.id || job.head_sha !== run.head_sha ||
        job.status !== 'completed' || job.conclusion !== 'success') {
      throw new Error(`Required job ${name} is not successful for exact run ${run.id}, head ${run.head_sha}`);
    }
  }
}
