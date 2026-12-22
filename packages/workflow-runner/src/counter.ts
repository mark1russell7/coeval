/**
 * The counters of the runner. The meter comes from the global provider of `@opentelemetry/api`. With no provider, a counter does nothing.
 * This module registers nothing.
 */

import { metrics, type Attributes, type Counter, type MeterProvider } from "@opentelemetry/api";

/** The name of the meter of the runner. */
const SCOPE = "@mark1russell7/workflow-runner";

/** The facts of one counter. */
export interface CounterFacts {
  readonly name: string;
  readonly unit: string;
  readonly description: string;
}

/**
 * This function gives a function that adds 1 to a counter. The counter comes from the global meter provider at each call, because a host or a
 * test can replace that provider.
 */
export function countTo({ name, unit, description }: CounterFacts): (attributes: Attributes) => void {
  const counters = new WeakMap<MeterProvider, Counter>();
  return (attributes) => {
    const provider = metrics.getMeterProvider();
    let counter = counters.get(provider);
    if (counter === undefined) {
      counter = provider.getMeter(SCOPE).createCounter(name, { unit, description });
      counters.set(provider, counter);
    }
    counter.add(1, attributes);
  };
}
