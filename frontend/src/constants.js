// Fixed event_type values, mirroring backend/models.py's EventType. Defined once here —
// never hardcode these strings elsewhere.

export const EVENT_TYPES = {
  FACE_CENTERED: "FACE_CENTERED",
  LOOKING_LEFT: "LOOKING_LEFT",
  LOOKING_RIGHT: "LOOKING_RIGHT",
  LOOKING_UP: "LOOKING_UP",
  LOOKING_DOWN: "LOOKING_DOWN",
  EYES_CLOSED: "EYES_CLOSED",
  NO_FACE_DETECTED: "NO_FACE_DETECTED",
  MULTIPLE_FACES_DETECTED: "MULTIPLE_FACES_DETECTED",
};
