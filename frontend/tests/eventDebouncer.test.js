import { describe, expect, it } from "vitest";

import { createEventDebouncer } from "../src/detection/eventDebouncer.js";
import { EVENT_TYPES } from "../src/constants.js";

const CENTERED = { event_type: EVENT_TYPES.FACE_CENTERED, confidence: 1 };
const LOOKING_LEFT = { event_type: EVENT_TYPES.LOOKING_LEFT, confidence: 0.5 };

describe("createEventDebouncer", () => {
  it("does not emit on the first frame — it starts the stability timer instead", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    expect(debouncer.process(CENTERED, 0)).toBeNull();
  });

  it("emits once a state has been stable for exactly minDurationMs", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    debouncer.process(CENTERED, 0);
    const result = debouncer.process(CENTERED, 800);
    expect(result).toEqual({ event_type: EVENT_TYPES.FACE_CENTERED, confidence: 1, timestamp: 800 });
  });

  it("suppresses a state change that reverts before minDurationMs elapses", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    debouncer.process(CENTERED, 0);
    debouncer.process(LOOKING_LEFT, 300);
    const result = debouncer.process(CENTERED, 500);
    expect(result).toBeNull();
  });

  it("never emits while flickering faster than minDurationMs", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    let lastResult;
    for (let t = 0; t < 5000; t += 300) {
      const state = (t / 300) % 2 === 0 ? CENTERED : LOOKING_LEFT;
      lastResult = debouncer.process(state, t);
      expect(lastResult).toBeNull();
    }
  });

  it("emits exactly twice for two consecutive different stable states", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    const emitted = [];

    emitted.push(debouncer.process(CENTERED, 0));
    emitted.push(debouncer.process(CENTERED, 800));
    emitted.push(debouncer.process(CENTERED, 1600));

    emitted.push(debouncer.process(LOOKING_LEFT, 1700));
    emitted.push(debouncer.process(LOOKING_LEFT, 2500));
    emitted.push(debouncer.process(LOOKING_LEFT, 3300));

    const nonNull = emitted.filter((event) => event !== null);
    expect(nonNull).toHaveLength(2);
    expect(nonNull[0].event_type).toBe(EVENT_TYPES.FACE_CENTERED);
    expect(nonNull[1].event_type).toBe(EVENT_TYPES.LOOKING_LEFT);
  });

  it("does not repeat emission for a long constant state", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    debouncer.process(CENTERED, 0);
    const firstEmit = debouncer.process(CENTERED, 800);
    const laterCalls = [1000, 5000, 10000, 600000].map((t) => debouncer.process(CENTERED, t));

    expect(firstEmit).not.toBeNull();
    expect(laterCalls.every((event) => event === null)).toBe(true);
  });

  it("treats a non-monotonic timestamp as a duration reset rather than crashing", () => {
    const debouncer = createEventDebouncer({ minDurationMs: 800 });
    debouncer.process(CENTERED, 1000);
    expect(() => debouncer.process(CENTERED, 500)).not.toThrow();
    expect(debouncer.process(CENTERED, 500)).toBeNull();
    expect(debouncer.process(CENTERED, 1300)).not.toBeNull();
  });
});
