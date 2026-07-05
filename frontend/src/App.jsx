// Top-level composition: camera capture (Module 1) -> raw detection (Module 2) ->
// classification + debouncing (Modules 3-4) -> on-screen event log. Fully client-side —
// no backend/server dependency for detection (see RULES.md: detection is client-only).

import { useCallback, useEffect, useRef, useState } from "react";

import CandidateView from "./components/CandidateView.jsx";
import { initFaceLandmarker, startDetectionLoop } from "./detection/faceLandmarker.js";
import { classifyGaze, computeGazeScores, computeHeadAngles } from "./detection/gazeClassifier.js";
import { createEventDebouncer } from "./detection/eventDebouncer.js";
import { EVENT_TYPES } from "./constants.js";

// ?debug=1 logs raw eye-gaze scores to the console once a second — for re-tuning
// gazeClassifier.js's DEFAULT_THRESHOLDS against a real face (scores vary by eye
// shape/lighting/camera setup, so thresholds tuned for one person may not generalize).
const DEBUG_ENABLED = new URLSearchParams(window.location.search).get("debug") === "1";
const DEBUG_LOG_INTERVAL_MS = 1000;

const MAX_RENDERED_EVENTS = 200;

function eventKey(event, index) {
  return `${event.timestamp}-${event.event_type}-${index}`;
}

function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7h16M9.5 7V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v2M18 7l-.8 12.1a2 2 0 0 1-2 1.9H8.8a2 2 0 0 1-2-1.9L6 7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Display-only grouping — has no bearing on classification, just how an event reads
// to a human watching the log.
function severityClass(eventType) {
  if (eventType === EVENT_TYPES.FACE_CENTERED) return "severity-ok";
  if (eventType === EVENT_TYPES.NO_FACE_DETECTED || eventType === EVENT_TYPES.MULTIPLE_FACES_DETECTED) {
    return "severity-danger";
  }
  return "severity-warning";
}

export default function App() {
  const videoElementRef = useRef(null);
  const [cameraStatus, setCameraStatus] = useState("starting");
  const [detectionError, setDetectionError] = useState("");
  const [events, setEvents] = useState([]);

  const handleVideoReady = useCallback((videoElement) => {
    videoElementRef.current = videoElement;
  }, []);

  const clearEvents = useCallback(() => setEvents([]), []);

  useEffect(() => {
    if (cameraStatus !== "active") return undefined;

    let stopLoop = null;
    let landmarker = null;
    let cancelled = false;
    let lastDebugLogAt = 0;
    const debouncer = createEventDebouncer({ minDurationMs: 800 });

    async function startDetection() {
      try {
        landmarker = await initFaceLandmarker();
        if (cancelled) {
          landmarker.close();
          return;
        }
        stopLoop = startDetectionLoop(landmarker, videoElementRef.current, (result, error) => {
          if (error) {
            console.error("Detection frame failed:", error);
            return;
          }

          if (DEBUG_ENABLED) {
            const now = Date.now();
            if (now - lastDebugLogAt >= DEBUG_LOG_INTERVAL_MS) {
              const categories = result.faceBlendshapes?.[0]?.categories;
              const matrixData = result.facialTransformationMatrixes?.[0]?.data;
              if (categories || matrixData) {
                lastDebugLogAt = now;
                console.log("[gaze scores]", categories ? computeGazeScores(categories) : "(none)");
                console.log("[head angles]", matrixData ? computeHeadAngles(matrixData) : "(none)");
              }
            }
          }

          const classification = classifyGaze(result);
          const event = debouncer.process(classification, Date.now());
          if (event) {
            setEvents((previousEvents) => [event, ...previousEvents].slice(0, MAX_RENDERED_EVENTS));
          }
        });
      } catch (error) {
        setDetectionError("Failed to load the face detection model.");
        console.error("Failed to initialize face landmarker:", error);
      }
    }

    startDetection();

    return () => {
      cancelled = true;
      stopLoop?.();
      landmarker?.close();
    };
  }, [cameraStatus]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" />
          <div>
            <h1>Interview Proctoring</h1>
            <span className="subtitle">Live Session Monitor</span>
          </div>
        </div>
      </header>

      <main className="app-main">
        <section className="card video-panel">
          <div className="card-header">
            <h2>Live Camera</h2>
          </div>
          <CandidateView onVideoReady={handleVideoReady} onStatusChange={setCameraStatus} />
          {detectionError && <p className="error-banner">{detectionError}</p>}
        </section>

        <section className="card log-panel">
          <div className="card-header">
            <h2>Detected Events</h2>
            <div className="card-header-actions">
              <span className="log-count">{events.length}</span>
              <button
                type="button"
                className="icon-button"
                onClick={clearEvents}
                disabled={events.length === 0}
                aria-label="Clear event log"
                title="Clear event log"
              >
                <TrashIcon />
              </button>
            </div>
          </div>
          {events.length === 0 ? (
            <p className="log-empty">No events yet — detected activity will appear here.</p>
          ) : (
            <ul className="log-list">
              {events.map((event, index) => (
                <li key={eventKey(event, index)} className={`log-item ${severityClass(event.event_type)}`}>
                  <span className="log-dot" />
                  <span className="log-time">{new Date(event.timestamp).toLocaleTimeString()}</span>
                  <span className="log-label">{event.event_type}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
