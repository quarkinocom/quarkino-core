/**
 * The commands that write media give up root first (B5 of #1467).
 *
 * The image's processes run as `QUARKINO_RUN_AS` through `docker/entrypoint.sh`.
 * A command started around it (the bundle's `install` names its own entrypoint,
 * `docker exec` has none) is root, and a directory it made in the media volume
 * would be one the running API cannot write in. The other commands stay what
 * they were started as: `upgrade` reads a backup only root may read, and
 * `secrets:bootstrap` writes the host's own `.env`.
 */
const writesMedia = ([command, verb]: readonly string[]): boolean =>
  command === "install" || (command === "recipe" && verb === "apply");

export interface Privileges {
  getuid?(): number;
  initgroups?(user: string, group: string): void;
  setgid?(group: string): void;
  setuid?(user: string): void;
}

export function dropRoot(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  privileges: Privileges = process,
): void {
  const user = env.QUARKINO_RUN_AS;
  if (!user || !writesMedia(argv) || privileges.getuid?.() !== 0) return;
  privileges.initgroups?.(user, user);
  privileges.setgid?.(user);
  privileges.setuid?.(user);
}
