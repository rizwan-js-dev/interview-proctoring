// Requests webcam access and renders it. The only component that touches getUserMedia.

import { useEffect, useRef, useState } from "react";

function describeCameraError(error) {
  if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
    return "Camera permission was denied. Allow camera access and reload the page.";
  }
  if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
    return "No camera device was found.";
  }
  if (error.name === "NotReadableError" || error.name === "TrackStartError") {
    return "The camera is already in use by another application or browser tab.";
  }
  return "Unable to access the camera.";
}

function statusLabel(status) {
  if (status === "starting") return "Starting…";
  if (status === "active") return "Camera active";
  return "Camera error";
}

export default function CandidateView({ onVideoReady, onStatusChange }) {
  const videoRef = useRef(null);
  const [status, setStatus] = useState("starting");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const videoElement = videoRef.current;
    onVideoReady?.(videoElement);
  }, [onVideoReady]);

  useEffect(() => {
    let stream = null;
    let cancelled = false;

    async function startCamera() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        setStatus("active");
      } catch (error) {
        setStatus("error");
        setErrorMessage(describeCameraError(error));
      }
    }

    startCamera();

    // Tab losing focus is a potential signal worth logging later, but it is not one of
    // this POC's fixed event types (see PLAN.md Module 1 edge cases) — not implemented here.

    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  return (
    <>
      <div className="video-frame">
        <video ref={videoRef} autoPlay muted playsInline />
        <span className={`status-badge video-status-badge status-${status}`}>{statusLabel(status)}</span>
      </div>
      {status === "error" && <p className="error-banner">{errorMessage}</p>}
    </>
  );
}
