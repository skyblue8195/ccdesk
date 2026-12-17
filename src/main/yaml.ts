/**
 * Minimal YAML loader.
 *
 * We only ever read two of the user's own files (the dsh provider patch and its
 * credential store). `js-yaml` is declared as a production dependency so it is
 * packaged with the app; this module exists purely to keep the untyped require
 * in one place.
 */

/* eslint-disable @typescript-eslint/no-var-requires */
const yaml = require('js-yaml') as { load: (src: string) => unknown }

export function loadYaml(src: string): unknown {
  try {
    return yaml.load(src)
  } catch {
    return null
  }
}
