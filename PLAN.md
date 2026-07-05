# PLAN.md — Interview Proctoring POC

### Companion file to RULES.md. This defines *what* to build, module by module.
### Each module follows: Analysis → Implementation → Edge Cases → Tests.

---

## 0. Goal

During a live video interview, detect in real time (client-side, in the browser):
- Candidate looking away from screen (left / right / up / down)
- No face in frame (candidate left / camera blocked)
- Multiple faces in frame (someone else present)

...and stream these as small structured events to a backend, which relays them live to
an interviewer dashboard and keeps a short rolling log in Redis (no database).

---

## 1. High-Level Architecture

```
┌─────────────────────────────┐
│  Candidate Browser (React)  │
│                              │
│  Webcam ──▶ MediaPipe Face  │
│  Landmarker (WASM, local)   │
│      │                      │
│      ▼                      │
│  Gaze/Head-Pose Classifier  │  (pure JS function)
│      │                      │
│      ▼                      │
│  Event Debouncer            │  (avoids event spam/flicker)
│      │                      │
│      ▼                      │
│  WebSocket Client ──────────┼────────┐
└─────────────────────────────┘        │  JSON events only
                                        ▼
                          ┌───────────────────────────┐
                          │  Backend (FastAPI)         │
                          │  WebSocket Server           │
                          │      │                       │
                          │      ▼                       │
                          │  Session Manager             │
                          │      │                       │
                          │      ▼                       │
                          │  Event Publisher              │
                          │  (Redis Pub/Sub + rolling      │
                          │   list, TTL e.g. 2 hours)      │
                          └───────────────────────────┘
                                        │
                                        ▼
                          ┌───────────────────────────┐
                          │ Interviewer Dashboard (React)│
                          │ WebSocket client, subscribed  │
                          │ to a session's live feed      │
                          └───────────────────────────┘
```

**Why client-side detection instead of sending video to the backend?**
Sending video frames to the backend for a "very simple" POC adds a lot of complexity
(video encoding, frame-rate throttling, server-side CV pipeline, GPU concerns) and a
privacy cost. MediaPipe's Face Landmarker runs efficiently in-browser via WASM and is
accurate out of the box. The backend's whole job becomes: accept small JSON events,
fan them out. This is what keeps the backend "very very simple."

## 2. Shared Event Shape (define once, use everywhere)

```json
{
  "session_id": "abc123",
  "event_type": "LOOKING_LEFT",
  "confidence": 0.91,
  "timestamp": 1730700000.123
}
```

Fixed `event_type` values for this POC:
`FACE_CENTERED`, `LOOKING_LEFT`, `LOOKING_RIGHT`, `LOOKING_UP`, `LOOKING_DOWN`,
`NO_FACE_DETECTED`, `MULTIPLE_FACES_DETECTED`

---

## MODULE 1 — Video Capture (Frontend)

**Analysis**
Get webcam access and render it to a hidden/visible `<video>` element that MediaPipe can
read frames from. This is the only module that touches `getUserMedia`.

**Implementation**
- `CandidateView.jsx` requests camera via `navigator.mediaDevices.getUserMedia({video: true})`.
- Attach stream to a `<video>` ref, `autoPlay`, `muted`, `playsInline`.
- Expose the video element ref upward (or via context) so Module 2 can read frames from it.
- Show a simple status line: "Camera starting…" / "Camera active" / "Camera error".

**Edge Cases**
- User denies camera permission → show a clear message, do not retry in a loop.
- No camera device found → show a clear message.
- Camera already in use by another app/tab → catch the error, show a message.
- Component unmounts mid-interview → stop all media tracks (`track.stop()`) to release
  the camera.
- Tab loses focus / user switches tabs → keep capturing (this is actually a signal worth
  logging later, but out of scope for this POC's fixed event list — note as a comment,
  don't implement).

**Tests**
- Manual/browser test only (getUserMedia isn't unit-testable without a browser). Document
  a manual test checklist: permission allow, permission deny, no camera, unmount cleanup.
- No automated unit tests for this module (documented exception — nothing here is a pure
  function).

---

## MODULE 2 — Face & Landmark Detection (Frontend)

**Analysis**
Load MediaPipe's Face Landmarker model once, then run detection on each video frame to
get: number of faces detected, 478 face landmarks (including iris points), and a facial
transformation matrix (for head pose/yaw/pitch/roll).

**Implementation**
- `detection/faceLandmarker.js`:
  - `initFaceLandmarker()` — loads the WASM runtime + model file once (from MediaPipe's
    CDN or bundled locally), returns a landmarker instance.
  - `detectFrame(landmarker, videoElement, timestampMs)` — runs `detectForVideo`, returns
    the raw MediaPipe result (`faceLandmarks`, `facialTransformationMatrixes`).
- Run detection on a `requestAnimationFrame` loop, throttled to ~5–10 fps (plenty for
  gesture logging, keeps CPU usage low).
- This module does NOT decide what a gesture means — it only returns raw landmark data.
  (Single Responsibility — classification is Module 3's job.)

**Edge Cases**
- Model fails to load (network issue / blocked CDN) → surface a clear error state, do not
  crash the render loop.
- Zero faces detected → return an explicit "no face" result, not an exception.
- More than one face detected → return the count; let Module 3/4 decide what to do with it.
- Very low light / blurry frame → MediaPipe may return low-confidence or no landmarks;
  treat that the same as "no face" rather than guessing.
- Detection loop must stop cleanly when the component unmounts (cancel
  `requestAnimationFrame`).

**Tests**
- This module wraps a third-party WASM model — not practically unit-testable in isolation.
  Instead, write a thin fake (`fakeDetectFrame`) that returns canned landmark data, used
  by Module 3/4's tests.
- One manual smoke test: confirm the model loads and returns landmarks for a live camera
  feed.

---

## MODULE 3 — Gaze & Head-Pose Classification (Frontend, pure function — fully testable)

**Analysis**
Turn raw landmark/matrix data into one of the fixed event types. Use the facial
transformation matrix's rotation (yaw/pitch) as the primary signal for
looking left/right/up/down — this is robust and simple. Use face count for
no-face / multiple-faces.

**Implementation**
- `detection/gazeClassifier.js`, pure function:
  ```
  classifyGaze(mediapipeResult, thresholds) -> { event_type, confidence }
  ```
- Logic (simple thresholds, tunable via `config`):
  1. `faceCount === 0` → `NO_FACE_DETECTED`
  2. `faceCount > 1` → `MULTIPLE_FACES_DETECTED`
  3. Extract yaw & pitch (degrees) from the transformation matrix.
     - `yaw > YAW_THRESHOLD` → `LOOKING_RIGHT` (or left, depending on sign convention)
     - `yaw < -YAW_THRESHOLD` → `LOOKING_LEFT`
     - `pitch > PITCH_THRESHOLD` → `LOOKING_DOWN`
     - `pitch < -PITCH_THRESHOLD` → `LOOKING_UP`
     - otherwise → `FACE_CENTERED`
  4. `confidence` = a simple normalized measure of how far past the threshold the angle is
     (capped at 1.0) — keeps it simple, no need for a fancy probability model.
- Thresholds live in one small config object, not scattered magic numbers.

**Edge Cases**
- Exactly at threshold boundary → define as inclusive on one side only, add a test for it.
- Landmarks present but transformation matrix missing (older MediaPipe config) → treat as
  `NO_FACE_DETECTED` rather than throwing.
- Rapid extreme angle from a bad frame (e.g. motion blur) → this module does not smooth
  data; smoothing/debouncing is explicitly Module 4's job (Single Responsibility).
- Multiple faces AND one of them looking away → priority order is fixed: multiple-face
  check happens before gaze check (see Implementation order above).

**Tests**
- `classifyGaze` with centered synthetic data → `FACE_CENTERED`.
- `classifyGaze` with yaw past threshold each direction → correct LEFT/RIGHT.
- `classifyGaze` with pitch past threshold each direction → correct UP/DOWN.
- `classifyGaze` with 0 faces → `NO_FACE_DETECTED`.
- `classifyGaze` with 2+ faces → `MULTIPLE_FACES_DETECTED`, even if angles are centered.
- Boundary value test exactly at threshold.

---

## MODULE 4 — Event Debouncer & Aggregator (Frontend, pure function — fully testable)

**Analysis**
Raw per-frame classification is noisy (a candidate blinking or briefly turning for a
half-second shouldn't spam 10 events). We need to only emit an event when the state
*changes* and *persists* for a minimum duration.

**Implementation**
- `detection/eventDebouncer.js`, a small stateful class or closure (still simple, single
  responsibility: debouncing only):
  ```
  const debouncer = createEventDebouncer({ minDurationMs: 800 });
  debouncer.process(classificationResult, now) -> EventPayload | null
  ```
- Logic: track `currentState` and `stateStartedAt`. Only return a new event (and update
  `currentState`) once the new classification has been stable for `minDurationMs`.
  Returns `null` most frames (nothing to send).

**Edge Cases**
- Flickering between two states faster than `minDurationMs` → never emits, correctly
  suppresses noise (this is the exact case this module exists to solve).
- First-ever frame → should be able to establish an initial state without needing a
  "previous" state to compare to.
- Long constant state (candidate centered for 10 minutes) → should emit only once, not
  repeatedly. (Optional heartbeat/keepalive is out of scope for POC.)
- Clock/timestamp not monotonic (shouldn't happen in browser, but guard against negative
  durations) → treat as duration reset rather than crashing.

**Tests**
- Stable state for exactly `minDurationMs` → emits event.
- State change that reverts before `minDurationMs` → emits nothing.
- Two consecutive different stable states → emits exactly twice, once per transition.
- First frame → does not throw, either emits `FACE_CENTERED` immediately or waits
  minDurationMs (pick one, document it, and test that exact behavior).

---

## MODULE 5 — WebSocket Client (Frontend)

**Analysis**
Send debounced events to the backend over a WebSocket, and handle connect/reconnect
without crashing the UI.

**Implementation**
- `socket/useProctorSocket.js`, a custom hook:
  ```
  const { sendEvent, connectionStatus } = useProctorSocket(sessionId, wsUrl);
  ```
- On mount: open WebSocket to `wsUrl?session_id=...`.
- `sendEvent(payload)` — JSON.stringify and send if socket is open; otherwise queue up to
  a small bounded buffer (e.g. last 20) and flush on reconnect.
- Basic auto-reconnect with a fixed backoff (e.g. retry every 2s, no exponential
  complexity needed for a POC).
- Expose `connectionStatus` (`connecting` | `connected` | `disconnected`) for the UI.

**Edge Cases**
- Backend not yet running when candidate loads page → shows `disconnected`, retries,
  recovers automatically once backend is up.
- WebSocket drops mid-interview (network blip) → auto-reconnect, do not lose in-flight
  events beyond the small buffer.
- Sending while socket is `CONNECTING` (not yet `OPEN`) → must queue, not throw.
- Component unmount → close the socket cleanly (`socket.close()`), clear any retry timers.

**Tests**
- Unit test the queueing/flush logic with a fake WebSocket object (readyState controlled
  manually) — no real network needed.
- Test: send while `CONNECTING` → buffered → flushed once `OPEN`.
- Test: buffer caps at its max size (oldest dropped) to avoid unbounded memory growth.

---

## MODULE 6 — WebSocket Server & Session Manager (Backend)

**Analysis**
Accept WebSocket connections from candidates (one per interview session) and from
interviewer dashboards (subscribing to a session). Track which sockets belong to which
session, in memory only.

**Implementation**
- `main.py`: FastAPI app with two WebSocket routes:
  - `/ws/candidate/{session_id}` — candidate sends events.
  - `/ws/interviewer/{session_id}` — interviewer receives relayed events.
- `session_manager.py`: a small in-memory registry:
  ```python
  class SessionManager:
      def register_candidate(session_id, websocket): ...
      def register_interviewer(session_id, websocket): ...
      def remove(session_id, websocket): ...
      def get_interviewers(session_id) -> list[WebSocket]: ...
  ```
- On candidate message: validate against the Pydantic `EventPayload` schema, forward to
  `EventPublisher` (Module 7), and relay directly to any connected interviewer sockets
  for that session.

**Edge Cases**
- Candidate connects before any interviewer, or vice versa → both must work independently;
  registry must not assume order.
- Malformed/invalid JSON from a candidate socket → log and drop the message, do not crash
  the connection.
- A session with multiple candidate connections (e.g. page refresh opened two tabs) →
  document the decision: last connection wins, older one is closed — keep it simple.
- WebSocket disconnects (either side) → must remove itself from the registry so it isn't
  sent to a dead socket.
- Unknown/empty `session_id` → reject the connection with a clear close code.

**Tests**
- `SessionManager` register/remove candidate and interviewer — verify lookup correctness.
- Simulate disconnect → verify the socket is removed from the registry.
- Simulate malformed payload → verify it's dropped without raising, and a valid payload
  right after still works (server didn't get into a bad state).
- Simulate two candidate connections for the same session → verify the documented
  "last wins" behavior.

---

## MODULE 7 — Event Publisher / Redis Layer (Backend)

**Analysis**
Given a valid event, publish it on a Redis pub/sub channel (for any other backend
instance / future dashboard) and append it to a short rolling list capturing session
history, with a TTL so nothing lives forever (this satisfies "no database" while still
giving a short-lived audit trail during the interview).

**Implementation**
- `event_publisher.py`, behind a small `Protocol`:
  ```python
  class EventPublisher(Protocol):
      async def publish(self, session_id: str, event: EventPayload) -> None: ...
      async def get_recent_events(self, session_id: str) -> list[EventPayload]: ...
  ```
- `RedisEventPublisher` implementation:
  - `PUBLISH session:{id} <json>` for live fan-out.
  - `RPUSH session:{id}:log <json>` + `EXPIRE session:{id}:log 7200` (2h) for the rolling
    log — this is the closest thing to "storage" and it's explicitly temporary.
- `InMemoryEventPublisher` fake implementation (for tests / local dev without Redis).

**Edge Cases**
- Redis connection unavailable at startup → log a clear error, backend should still start
  and accept WebSocket connections (Redis is for fan-out/logging, not a hard dependency
  for the live relay path, which already happens directly via Module 6's registry).
- Redis goes down mid-session → `publish` failures must be caught and logged, must not
  crash the WebSocket handler.
- Rolling log growing unbounded if TTL somehow isn't set → always set TTL together with
  the push (use a Redis pipeline/transaction so they happen together).
- Very high event rate (shouldn't happen given Module 4's debouncing, but defensively) →
  document that this module does not itself rate-limit; it trusts upstream debouncing.

**Tests**
- `InMemoryEventPublisher`: publish then `get_recent_events` returns what was published,
  in order.
- `RedisEventPublisher` (using a test Redis instance or `fakeredis`): verify TTL is set
  after push.
- Simulate a publish failure (mock Redis raising) → verify it's caught/logged and doesn't
  propagate as an unhandled exception.

---

## MODULE 8 — Interviewer Dashboard (Frontend)

**Analysis**
A simple read-only view for the interviewer: connect to a session, show a live,
timestamped list of events as they arrive.

**Implementation**
- `InterviewerDashboard.jsx`: opens a WebSocket to `/ws/interviewer/{session_id}`,
  appends incoming events to a list in state, renders newest-first.
- Simple visual distinction: neutral color for `FACE_CENTERED`, warning color for
  everything else.
- On load, optionally fetch `get_recent_events` history via a simple REST endpoint
  (`GET /session/{id}/history`) backed by Module 7, so a late-joining interviewer isn't
  starting from a blank screen.

**Edge Cases**
- Interviewer joins mid-interview → history fetch should backfill the list.
- No events yet (candidate not connected) → show a clear "waiting for candidate" state.
- Very long list over a long interview → cap the rendered list to the most recent N
  (e.g. 200) client-side to avoid unbounded DOM growth.
- WebSocket disconnects → show reconnecting state, same auto-reconnect pattern as
  Module 5 (reuse `useProctorSocket`).

**Tests**
- Manual/browser test checklist (this is a thin UI module): join before candidate, join
  after candidate with existing history, disconnect/reconnect.
- If any list-capping or sorting logic is extracted as a pure function, it should have
  the same unit-test treatment as Module 3/4.

---

## 3. Suggested Build Order

1. Module 6 (server skeleton) + Module 7 (in-memory fake publisher) — get a working
   WebSocket relay with zero frontend, verify with a simple script/Postman.
2. Module 1 + 2 (camera + raw detection) — confirm you can see landmarks in the console.
3. Module 3 + 4 (classification + debouncing) — fully unit-testable, no browser needed
   once you have canned landmark fixtures.
4. Module 5 — wire the frontend to the backend, confirm events arrive server-side.
5. Swap Module 7's fake for real `RedisEventPublisher`.
6. Module 8 — interviewer dashboard.

## 4. Definition of Done for the POC

- Candidate opens a page, grants camera, sees their own feed.
- Looking left/right/up/down for ~1 second produces exactly one event each way (no spam).
- Removing your face from frame produces `NO_FACE_DETECTED`; a second person entering
  frame produces `MULTIPLE_FACES_DETECTED`.
- A second browser tab, opened as "interviewer" with the same session id, sees these
  events live, and sees recent history if opened after the candidate.
- Killing and restarting the backend does not crash the frontend (it reconnects).
- All pure functions (Modules 3, 4) and backend modules (6, 7) have passing tests per
  the Tests sections above.
