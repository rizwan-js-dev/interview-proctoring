// Loads MediaPipe's Face Landmarker and runs per-frame detection. Returns raw landmark
// data only — deciding what a gesture means is Module 3's (gazeClassifier.js) job.

import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

const WASM_BASE_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm";
const MODEL_ASSET_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

// Cap at 3: enough to tell "none" / "one" / "multiple" apart without wasting compute
// tracking arbitrarily many faces.
const MAX_FACES = 3;

export async function initFaceLandmarker() {
  const filesetResolver = await FilesetResolver.forVisionTasks(WASM_BASE_URL);
  return FaceLandmarker.createFromOptions(filesetResolver, {
    baseOptions: {
      modelAssetPath: MODEL_ASSET_URL,
      delegate: "GPU",
    },
    runningMode: "VIDEO",
    numFaces: MAX_FACES,
    // Blendshapes give per-eye scores (blink, look up/down/in/out) straight from
    // MediaPipe's pretrained model, for eye-gaze/closed detection. The transformation
    // matrix gives head-pose (yaw/pitch): Module 3 combines both signals, since a
    // candidate looking away may turn their head, move just their eyes, or both.
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
}

export function detectFrame(landmarker, videoElement, timestampMs) {
  const result = landmarker.detectForVideo(videoElement, timestampMs);
  return {
    faceCount: result.faceLandmarks?.length ?? 0,
    faceLandmarks: result.faceLandmarks ?? [],
    faceBlendshapes: result.faceBlendshapes ?? [],
    facialTransformationMatrixes: result.facialTransformationMatrixes ?? [],
  };
}

// Runs detectFrame on a requestAnimationFrame loop, throttled to `fps`. Calls
// onResult(result, null) on success or onResult(null, error) if a frame throws, so a
// single bad frame can't crash the loop. Returns a function that cancels the loop —
// callers must invoke it on unmount.
export function startDetectionLoop(landmarker, videoElement, onResult, { fps = 8 } = {}) {
  const frameIntervalMs = 1000 / fps;
  let lastFrameTime = 0;
  let animationFrameId = null;
  let stopped = false;

  function tick(nowMs) {
    if (stopped) return;
    if (nowMs - lastFrameTime >= frameIntervalMs) {
      lastFrameTime = nowMs;
      try {
        onResult(detectFrame(landmarker, videoElement, nowMs), null);
      } catch (error) {
        onResult(null, error);
      }
    }
    animationFrameId = requestAnimationFrame(tick);
  }

  animationFrameId = requestAnimationFrame(tick);

  return function stopDetectionLoop() {
    stopped = true;
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
    }
  };
}
