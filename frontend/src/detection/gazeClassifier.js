// Pure function: turns a raw faceLandmarker.js detection result into one fixed event
// type. Does not smooth/debounce noisy frames — that is eventDebouncer.js's job.
//
// Direction (left/right/up/down) is triggered by EITHER head pose (the transformation
// matrix's yaw/pitch) OR eye-gaze (MediaPipe's per-eye blendshapes), whichever is
// stronger — a candidate looking away may turn their head, move just their eyes, or
// both, and only checking one signal misses the other. Eyes-closed uses the blink
// blendshapes only.

import { EVENT_TYPES } from "../constants.js";

export const DEFAULT_THRESHOLDS = {
  eyeClosedScore: 0.5,
  gazeScore: 0.3,
  yawDegrees: 15,
  pitchDegrees: 12,
};

function blendshapeScore(categories, categoryName) {
  return categories.find((category) => category.categoryName === categoryName)?.score ?? 0;
}

// Exported so callers (e.g. a debug overlay) can inspect the raw 0-1 scores driving
// classification — useful for re-tuning DEFAULT_THRESHOLDS against a real face instead
// of guessing, since blendshape magnitudes vary by eye shape, lighting, and camera setup.
export function computeGazeScores(categories) {
  const score = (categoryName) => blendshapeScore(categories, categoryName);
  return {
    blink: (score("eyeBlinkLeft") + score("eyeBlinkRight")) / 2,
    // NOTE: swapped from the initial guess after real-face testing showed it was
    // backwards — eyeLookOutLeft/eyeLookInRight (the person's anatomical left eye
    // looking away from the nose) actually reads as the person looking to their right
    // on this camera setup, not their left.
    left: (score("eyeLookInLeft") + score("eyeLookOutRight")) / 2,
    right: (score("eyeLookOutLeft") + score("eyeLookInRight")) / 2,
    up: (score("eyeLookUpLeft") + score("eyeLookUpRight")) / 2,
    down: (score("eyeLookDownLeft") + score("eyeLookDownRight")) / 2,
  };
}

// The facial transformation matrix is column-major (MediaPipe's Matrix type), 4x4,
// so element (row, col) sits at data[col * 4 + row].
function matrixElement(data, row, col) {
  return data[col * 4 + row];
}

// Standard rotation-matrix -> Euler-angle decomposition (assumes R = Rz * Ry * Rx).
// Exported alongside computeGazeScores for the same debug/re-tuning purpose.
export function computeHeadAngles(matrixData) {
  const r11 = matrixElement(matrixData, 0, 0);
  const r21 = matrixElement(matrixData, 1, 0);
  const r31 = matrixElement(matrixData, 2, 0);
  const r32 = matrixElement(matrixData, 2, 1);
  const r33 = matrixElement(matrixData, 2, 2);

  const sy = Math.sqrt(r11 * r11 + r21 * r21);
  const radiansToDegrees = 180 / Math.PI;
  return {
    // Raw sign as decoded from the matrix: positive = face rotated toward increasing
    // X in the matrix's own (camera/image-space) axis. This is NOT the same frame as
    // the anatomical left/right used by blendshapes below — see the comment where
    // yawDegrees is consumed in classifyGaze for why the two need opposite mapping.
    yawDegrees: Math.atan2(-r31, sy) * radiansToDegrees,
    pitchDegrees: Math.atan2(r32, r33) * radiansToDegrees,
  };
}

// How far past the threshold the value is, normalized to [0, 1] over [threshold, max].
function confidenceForExcess(value, threshold, max) {
  if (threshold >= max) return 1;
  return Math.min(1, (value - threshold) / (max - threshold));
}

// Confidence from whichever signal (eye score in [0,1], or head angle in degrees)
// exceeds its threshold more strongly; 0 if neither exceeds its threshold.
function directionConfidence(eyeScore, eyeThreshold, headMagnitudeDegrees, headThresholdDegrees) {
  const eyeConfidence =
    eyeScore != null && eyeScore > eyeThreshold ? confidenceForExcess(eyeScore, eyeThreshold, 1) : 0;
  const headConfidence =
    headMagnitudeDegrees != null && headMagnitudeDegrees > headThresholdDegrees
      ? confidenceForExcess(headMagnitudeDegrees, headThresholdDegrees, headThresholdDegrees * 2)
      : 0;
  return Math.max(eyeConfidence, headConfidence);
}

export function classifyGaze(detectionResult, thresholds = DEFAULT_THRESHOLDS) {
  const faceCount = detectionResult?.faceCount ?? 0;

  // Multiple-face check happens before every other check, even if one of the faces is
  // looking away — priority order is fixed per PLAN.md.
  if (faceCount > 1) {
    return { event_type: EVENT_TYPES.MULTIPLE_FACES_DETECTED, confidence: 1 };
  }
  if (faceCount === 0) {
    return { event_type: EVENT_TYPES.NO_FACE_DETECTED, confidence: 1 };
  }

  const categories = detectionResult.faceBlendshapes?.[0]?.categories ?? null;
  const matrixData = detectionResult.facialTransformationMatrixes?.[0]?.data ?? null;
  if (!categories && !matrixData) {
    // Neither signal available (older MediaPipe config) — treat as NO_FACE_DETECTED
    // rather than guessing at gaze/blink state.
    return { event_type: EVENT_TYPES.NO_FACE_DETECTED, confidence: 1 };
  }

  const eyeScores = categories ? computeGazeScores(categories) : null;

  // Eyes-closed takes priority over gaze direction: a gaze reading is meaningless once
  // the eyes are shut. Blink has no head-pose equivalent, so it's eye-blendshape only.
  if (eyeScores && eyeScores.blink > thresholds.eyeClosedScore) {
    return {
      event_type: EVENT_TYPES.EYES_CLOSED,
      confidence: confidenceForExcess(eyeScores.blink, thresholds.eyeClosedScore, 1),
    };
  }

  const headAngles = matrixData ? computeHeadAngles(matrixData) : null;

  // Head and eye signals are now confirmed (via real-face testing) to agree with each
  // other on relative direction — but the combined result read backwards against the
  // real world, so LOOKING_LEFT/RIGHT are swapped here at the point of consumption
  // (eyeScores.left/right and headAngles.yawDegrees themselves are left as computed —
  // only which physical direction they're labeled as is flipped).
  const leftConfidence = directionConfidence(
    eyeScores?.right,
    thresholds.gazeScore,
    headAngles ? -headAngles.yawDegrees : null,
    thresholds.yawDegrees
  );
  const rightConfidence = directionConfidence(
    eyeScores?.left,
    thresholds.gazeScore,
    headAngles ? headAngles.yawDegrees : null,
    thresholds.yawDegrees
  );
  const upConfidence = directionConfidence(
    eyeScores?.up,
    thresholds.gazeScore,
    headAngles ? -headAngles.pitchDegrees : null,
    thresholds.pitchDegrees
  );
  const downConfidence = directionConfidence(
    eyeScores?.down,
    thresholds.gazeScore,
    headAngles ? headAngles.pitchDegrees : null,
    thresholds.pitchDegrees
  );

  // Fixed priority (left > right > up > down) if more than one direction crosses its
  // threshold in the same frame, mirroring the fixed priority already used above.
  if (leftConfidence > 0) return { event_type: EVENT_TYPES.LOOKING_LEFT, confidence: leftConfidence };
  if (rightConfidence > 0) return { event_type: EVENT_TYPES.LOOKING_RIGHT, confidence: rightConfidence };
  if (upConfidence > 0) return { event_type: EVENT_TYPES.LOOKING_UP, confidence: upConfidence };
  if (downConfidence > 0) return { event_type: EVENT_TYPES.LOOKING_DOWN, confidence: downConfidence };

  return { event_type: EVENT_TYPES.FACE_CENTERED, confidence: 1 };
}
