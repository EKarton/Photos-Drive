export const DEFAULT_NUM_FORKS = 1;

/**
 * Resolves the number of cluster worker processes to fork from `NUM_FORKS`.
 * Defaults to 1 so containerized deployments do not over-fork based on host
 * `os.cpus().length`.
 */
export function parseNumForks(rawValue?: string): number {
  if (!rawValue) {
    return DEFAULT_NUM_FORKS;
  }

  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_NUM_FORKS;
  }

  return parsed;
}
