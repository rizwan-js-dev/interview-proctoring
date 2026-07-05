import { describe, expect, it } from "vitest";

import { classifyGaze, DEFAULT_THRESHOLDS } from "../src/detection/gazeClassifier.js";
import { EVENT_TYPES } from "../src/constants.js";

const RELEVANT_CATEGORY_NAMES = [
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "eyeLookOutLeft",
  "eyeLookInRight",
  "eyeLookInLeft",
  "eyeLookOutRight",
  "eyeLookUpLeft",
  "eyeLookUpRight",
  "eyeLookDownLeft",
  "eyeLookDownRight",
];

function buildCategories(scoreOverrides = {}) {
  return RELEVANT_CATEGORY_NAMES.map((categoryName) => ({
    categoryName,
    score: scoreOverrides[categoryName] ?? 0,
  }));
}

// Builds a column-major 4x4 facial transformation matrix that decodes back to the given
// yaw/pitch under gazeClassifier's computeHeadAngles.
function buildMatrixData({ yawDegrees = 0, pitchDegrees = 0 } = {}) {
  const yaw = (yawDegrees * Math.PI) / 180;
  const pitch = (pitchDegrees * Math.PI) / 180;
  const data = new Array(16).fill(0);
  const set = (row, col, value) => {
    data[col * 4 + row] = value;
  };
  set(0, 0, Math.cos(yaw));
  set(1, 0, 0);
  set(2, 0, -Math.sin(yaw));
  set(2, 1, Math.sin(pitch));
  set(2, 2, Math.cos(pitch));
  set(3, 3, 1);
  return data;
}

function buildDetectionResult({
  faceCount = 1,
  scoreOverrides = null,
  yawDegrees = null,
  pitchDegrees = null,
} = {}) {
  return {
    faceCount,
    faceLandmarks: Array.from({ length: faceCount }, () => []),
    faceBlendshapes: scoreOverrides !== null ? [{ categories: buildCategories(scoreOverrides) }] : [],
    facialTransformationMatrixes:
      yawDegrees !== null || pitchDegrees !== null
        ? [{ data: buildMatrixData({ yawDegrees: yawDegrees ?? 0, pitchDegrees: pitchDegrees ?? 0 }) }]
        : [],
  };
}

describe("classifyGaze", () => {
  it("classifies centered synthetic data as FACE_CENTERED", () => {
    const result = classifyGaze(buildDetectionResult({ scoreOverrides: {}, yawDegrees: 0, pitchDegrees: 0 }));
    expect(result.event_type).toBe(EVENT_TYPES.FACE_CENTERED);
  });

  it("classifies eye-gaze alone past the threshold as LOOKING_LEFT / LOOKING_RIGHT", () => {
    const left = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeLookOutLeft: 0.8, eyeLookInRight: 0.8 } })
    );
    expect(left.event_type).toBe(EVENT_TYPES.LOOKING_LEFT);

    const right = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeLookInLeft: 0.8, eyeLookOutRight: 0.8 } })
    );
    expect(right.event_type).toBe(EVENT_TYPES.LOOKING_RIGHT);
  });

  it("classifies eye-gaze alone past the threshold as LOOKING_UP / LOOKING_DOWN", () => {
    const up = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeLookUpLeft: 0.8, eyeLookUpRight: 0.8 } })
    );
    expect(up.event_type).toBe(EVENT_TYPES.LOOKING_UP);

    const down = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeLookDownLeft: 0.8, eyeLookDownRight: 0.8 } })
    );
    expect(down.event_type).toBe(EVENT_TYPES.LOOKING_DOWN);
  });

  it("classifies head pose alone past the threshold as LOOKING_LEFT / LOOKING_RIGHT", () => {
    // Negative yawDegrees maps to LOOKING_LEFT — empirically confirmed against a real
    // face (see gaze_direction_convention memory / the comment in gazeClassifier.js).
    const left = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, yawDegrees: -(DEFAULT_THRESHOLDS.yawDegrees + 5) })
    );
    expect(left.event_type).toBe(EVENT_TYPES.LOOKING_LEFT);

    const right = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, yawDegrees: DEFAULT_THRESHOLDS.yawDegrees + 5 })
    );
    expect(right.event_type).toBe(EVENT_TYPES.LOOKING_RIGHT);
  });

  it("classifies head pose alone past the threshold as LOOKING_UP / LOOKING_DOWN", () => {
    const up = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, pitchDegrees: -(DEFAULT_THRESHOLDS.pitchDegrees + 5) })
    );
    expect(up.event_type).toBe(EVENT_TYPES.LOOKING_UP);

    const down = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, pitchDegrees: DEFAULT_THRESHOLDS.pitchDegrees + 5 })
    );
    expect(down.event_type).toBe(EVENT_TYPES.LOOKING_DOWN);
  });

  it("fires LOOKING_RIGHT when only the head turns, even if eye scores stay centered", () => {
    const result = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, yawDegrees: DEFAULT_THRESHOLDS.yawDegrees + 5 })
    );
    expect(result.event_type).toBe(EVENT_TYPES.LOOKING_RIGHT);
  });

  it("fires LOOKING_RIGHT when only the eyes move, even if head pose stays centered", () => {
    const result = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeLookInLeft: 0.8, eyeLookOutRight: 0.8 }, yawDegrees: 0 })
    );
    expect(result.event_type).toBe(EVENT_TYPES.LOOKING_RIGHT);
  });

  it("classifies a high blink score as EYES_CLOSED", () => {
    const result = classifyGaze(
      buildDetectionResult({ scoreOverrides: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } })
    );
    expect(result.event_type).toBe(EVENT_TYPES.EYES_CLOSED);
  });

  it("prioritizes EYES_CLOSED over gaze direction from either signal", () => {
    const result = classifyGaze(
      buildDetectionResult({
        scoreOverrides: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9, eyeLookOutLeft: 0.8, eyeLookInRight: 0.8 },
        yawDegrees: DEFAULT_THRESHOLDS.yawDegrees + 5,
      })
    );
    expect(result.event_type).toBe(EVENT_TYPES.EYES_CLOSED);
  });

  it("classifies zero faces as NO_FACE_DETECTED", () => {
    const result = classifyGaze(buildDetectionResult({ faceCount: 0 }));
    expect(result.event_type).toBe(EVENT_TYPES.NO_FACE_DETECTED);
  });

  it("classifies two or more faces as MULTIPLE_FACES_DETECTED even when centered", () => {
    const result = classifyGaze(buildDetectionResult({ faceCount: 2, scoreOverrides: {} }));
    expect(result.event_type).toBe(EVENT_TYPES.MULTIPLE_FACES_DETECTED);
  });

  it("prioritizes MULTIPLE_FACES_DETECTED over gaze direction", () => {
    const result = classifyGaze(
      buildDetectionResult({ faceCount: 2, yawDegrees: DEFAULT_THRESHOLDS.yawDegrees + 20 })
    );
    expect(result.event_type).toBe(EVENT_TYPES.MULTIPLE_FACES_DETECTED);
  });

  it("treats a value exactly at the threshold boundary as FACE_CENTERED (inclusive)", () => {
    const result = classifyGaze(
      buildDetectionResult({ scoreOverrides: {}, yawDegrees: DEFAULT_THRESHOLDS.yawDegrees })
    );
    expect(result.event_type).toBe(EVENT_TYPES.FACE_CENTERED);
  });

  it("treats missing blendshapes and missing transformation matrix as NO_FACE_DETECTED", () => {
    const result = classifyGaze(buildDetectionResult({ faceCount: 1 }));
    expect(result.event_type).toBe(EVENT_TYPES.NO_FACE_DETECTED);
  });
});
