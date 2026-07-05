# RULES.md — Interview Proctoring POC
### Reference file for Claude Code. Read this fully before writing any code.

---

## 0. What we are building (one paragraph)
A proof-of-concept that watches a candidate's webcam during a video interview, detects
face/eye/head gestures **in the browser**, and streams simple activity events
(e.g. "LOOKING_LEFT", "NO_FACE_DETECTED") over a WebSocket to a Python backend, which
relays them (via Redis pub/sub) to an interviewer dashboard as a live log. No raw video
ever leaves the browser. No database — Redis is used only as a short-lived
pub/sub + rolling log store.

---

## 1. Core Philosophy (non-negotiable)

1. **Simplicity beats cleverness.** If a reviewer needs more than 2 minutes to understand
   a file, it's too complex — simplify it.
2. **Boring, proven, open-source libraries only.** Do not write custom face/eye detection
   math from scratch. Use MediaPipe's pretrained models.
3. **No database.** Redis is allowed only as: (a) a pub/sub message bus, (b) a
   short-TTL rolling list of recent events per session. It is NOT a source of truth and
   nothing is persisted forever.
4. **Detection happens on the client (browser).** The backend never receives video
   frames — only small JSON event messages. This keeps the backend trivially simple and
   avoids bandwidth/privacy problems.
5. **One feature = one small, obvious unit of code.** No god-classes, no god-files.

---

## 2. Fixed Tech Stack (do not deviate without strong reason)

| Layer | Choice | Why |
|---|---|---|
| Face/eye detection | `@mediapipe/tasks-vision` (Face Landmarker, WASM, runs in-browser) | Open source (Apache-2.0), pretrained, accurate, no server GPU needed |
| Frontend | React (Vite), functional components + hooks only | Minimal boilerplate |
| Realtime transport | Native browser `WebSocket` API | No extra client library needed |
| Backend | Python 3.11+, FastAPI (`fastapi`, `uvicorn[standard]`) | Native async WebSocket support, tiny |
| Pub/Sub + rolling log | Redis (`redis-py`, asyncio client) | Matches your requested stack, no DB |
| Backend tests | `pytest`, `pytest-asyncio` | Standard, simple |
| Frontend tests | `vitest` (pure functions only, not UI) | Keep testing scope small and honest |

Do **not** introduce: Docker orchestration beyond a single `docker-compose.yml` for Redis,
authentication/JWT, a database (Postgres/Mongo/etc.), state-management libraries
(Redux/Zustand) — `useState`/`useContext` is enough for this POC's scope.

---

## 3. SOLID — applied at POC scale (don't over-engineer this either)

- **S – Single Responsibility**: A detector only detects. A classifier only classifies
  landmarks into a gesture label. A publisher only sends events. A socket handler only
  moves bytes. Never merge these.
- **O – Open/Closed**: Adding a new gesture type (e.g. "MOUTH_COVERED") should mean adding
  a new small classifier function + registering it in a list/config — not editing a giant
  if/else chain in existing code.
- **L – Liskov Substitution**: Every "detector" or "classifier" function must return the
  same shape of result (see `EventPayload` shape in PLAN.md) regardless of which gesture
  it detects, so callers never need to special-case it.
- **I – Interface Segregation**: Keep small, focused interfaces/protocols — e.g. a
  `SessionStore` protocol and an `EventPublisher` protocol should be separate, not one
  fat "RedisManager" class doing everything.
- **D – Dependency Inversion**: The WebSocket handler depends on an `EventPublisher`
  abstraction (a small Python `Protocol`), not directly on `redis.Redis`. This lets tests
  use a fake in-memory publisher instead of a real Redis connection.

---

## 4. Folder Structure (target)

```
project-root/
├── RULES.md
├── PLAN.md
├── docker-compose.yml          # redis only
├── backend/
│   ├── main.py                 # FastAPI app, websocket routes
│   ├── session_manager.py      # Module 6
│   ├── event_publisher.py      # Module 7 (Redis pub/sub + rolling log)
│   ├── models.py               # Pydantic event schema (shared shape)
│   ├── config.py                # env vars, thresholds
│   └── tests/
│       ├── test_session_manager.py
│       └── test_event_publisher.py
└── frontend/
    ├── src/
    │   ├── components/
    │   │   ├── CandidateView.jsx    # Module 1
    │   │   └── InterviewerDashboard.jsx  # Module 8
    │   ├── detection/
    │   │   ├── faceLandmarker.js    # Module 2 (loads MediaPipe model)
    │   │   ├── gazeClassifier.js    # Module 3 (pure function, testable)
    │   │   └── eventDebouncer.js    # Module 4 (pure function, testable)
    │   ├── socket/
    │   │   └── useProctorSocket.js  # Module 5 (custom hook)
    │   └── App.jsx
    └── tests/
        ├── gazeClassifier.test.js
        └── eventDebouncer.test.js
```

---

## 5. Code Style Rules

**Python**
- Type hints on every function signature.
- Functions under ~40 lines. If longer, split it.
- One-to-two line docstring per function: what it does, not how.
- No global mutable state except the explicit in-memory session registry (documented,
  single dict, one place).
- Use `Protocol` classes for anything that needs to be swapped in tests (Redis client,
  session store).

**JavaScript / React**
- Functional components + hooks only. No class components.
- Detection/classification logic lives in **plain, pure functions** outside of React
  components, so they're unit-testable without rendering anything.
- No abbreviations in names: `gazeDirection`, not `gd`.
- Components only orchestrate (call hooks, render UI) — they must not contain
  landmark-math logic inline.

**General**
- No dead code. No commented-out blocks. No unexplained `TODO`.
- Every file starts with a 1–2 line comment: "what this file is responsible for."
- Every gesture/event type is defined **once**, in a shared constants file
  (`backend/models.py` mirrored by a `frontend/src/constants.js`) — never hardcode
  event-name strings in multiple places.

---

## 6. Error Handling Rules

- Never fail silently. Every caught exception logs: `session_id`, `event_type` (if any),
  timestamp, and a short message.
- WebSocket disconnects (candidate refreshes page, network drop) must be handled
  gracefully — the server must keep running for other sessions.
- Frontend must surface camera/permission errors as a visible UI message, not just a
  `console.error`.
- If Redis is unreachable, the backend should degrade gracefully (log a clear error,
  keep the WebSocket alive) rather than crash the whole process.

---

## 7. Testing Rules

- Backend: every module gets at least 1 happy-path test + 2 edge-case tests (see
  PLAN.md's per-module "Edge Cases" sections — the tests should map directly to those).
- Use simple hand-written fakes instead of heavy mocking frameworks
  (e.g. `class FakeEventPublisher` implementing the `EventPublisher` protocol).
- Frontend: only pure functions (`gazeClassifier.js`, `eventDebouncer.js`) require unit
  tests. UI components are not required to be tested in this POC — keep scope honest.
- A module is not "done" until its tests from PLAN.md pass.

---

## 8. Explicitly Out of Scope for this POC

- No database of any kind.
- No authentication / user accounts / roles.
- No video/audio recording or storage.
- No cloud-provider-specific SDKs.
- No server-side video processing — all detection is client-side.
- No ML model training/fine-tuning — pretrained MediaPipe models only.
- No microservices — one backend process, one frontend app, one Redis instance.

---

## 9. Working Agreement for Claude Code

- Build **one module at a time**, in the order listed in PLAN.md.
- Before writing code for a module, restate its Analysis section in your own words to
  confirm scope.
- After implementing a module, write its tests from PLAN.md before moving to the next
  module.
- Each commit/PR should reference the module number and name from PLAN.md, and state
  which edge cases were handled.
- If a requirement is ambiguous, pick the simplest interpretation consistent with
  Section 1 (Core Philosophy) and note the assumption in a code comment — do not stop
  and over-ask.
