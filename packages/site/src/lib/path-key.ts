/**
 * This function gives the one key of a path, for a map or an attribute. The key is the JSON of the keys as texts, thus
 * the paths `["a/b"]` and `["a", "b"]` have different keys. The root has the key `[]`.
 *
 * @param path - The keys from the root.
 * @returns The key.
 */
export function pathKey(path: readonly unknown[]): string {
  return JSON.stringify(path.map(String));
}
