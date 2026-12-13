// Real data must not sit in a folder that is copied to a cloud service. OneDrive is the one this
// project is known to be in; other sync services are not detected.

import fs from "node:fs";
import path from "node:path";

/** The path with links followed as far as it exists. */
function resolved(target: string): string {
  const full = path.resolve(target);
  if (fs.existsSync(full)) return fs.realpathSync(full);
  const parent = path.dirname(full);
  return parent === full ? full : path.join(resolved(parent), path.basename(full));
}

/** A folder named OneDrive, "OneDrive - ..." or one Windows names as the OneDrive folder. */
export function insideOneDrive(target: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const full = resolved(target).toLowerCase();
  if (full.split(/[\\/]/).some((part) => part === "onedrive" || part.startsWith("onedrive - "))) return true;
  return [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].some((root) => {
    if (!root) return false;
    const inside = path.relative(resolved(root).toLowerCase(), full);
    return !inside.startsWith("..") && !path.isAbsolute(inside);
  });
}
