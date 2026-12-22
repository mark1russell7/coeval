/** The name of the tracer, the meter and the logger of the package. */
export const SCOPE = "@mark1russell7/coeval";

/** This function gives the time in milliseconds from the clock of the host. */
export const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

/** This function gives the class of a thrown value, as `error.type` of the semantic conventions of OpenTelemetry names it. */
export const errorType = (error: unknown): string => (error instanceof Error ? error.name : "_OTHER");
