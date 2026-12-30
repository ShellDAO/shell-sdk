import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// npm installs from a temporary consumer, so resolve archives relative to the caller.
export function resolvePackageSpec(spec) {
  if (!/\.(?:tgz|tar\.gz|tar)$/i.test(spec)) return spec;
  if (!spec.includes(':')) return path.resolve(spec);
  if (spec.startsWith('file:') && !spec.startsWith('file:~/')) {
    // npm can treat the encoded spaces in a file URL as literal %20 characters.
    return fileURLToPath(new URL(spec, pathToFileURL(process.cwd() + path.sep)));
  }
  return spec;
}
