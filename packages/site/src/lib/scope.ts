import { refsOf, type Json, type World } from "@mark1russell7/coeval";

/** A reference and the binding that it reads: two paths of one document. */
export interface Link {
  readonly from: readonly string[];
  readonly to: readonly string[];
  readonly name: string;
}

/**
 * This function lists each reference of a document with the document that binds its name. The scope rules of the kinds
 * give the binding, by `refsOf` of the static kit (STATIC.BINDING). Thus an arrow agrees with the names of a run for each
 * kind of the world. A name of the root context has no binding in the document, thus it has no link.
 *
 * @param world - The world of the kinds.
 * @param root - The root document.
 * @returns One link for each reference that reads a binding of the document.
 */
export function links(world: World, root: Json): readonly Link[] {
  return refsOf(world, root).flatMap((use) =>
    use.binding === undefined ? [] : [{ from: use.place.map(String), to: use.binding.map(String), name: String(use.path[1]) }],
  );
}
