import type { CallType } from "../types";

export function mediaErrorMessage(error: unknown): string | null {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Microphone or camera access was denied. Allow access to start a call.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone or camera was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "Your microphone or camera is already in use by another app.";
    case "NotSupportedError":
      return "This browser cannot start a call here. Use localhost or open the app over HTTPS.";
    default:
      return null;
  }
}

export function failureMessage(error: unknown): string {
  return mediaErrorMessage(error) ?? "The call could not be started.";
}

export function requestMedia(callType: CallType): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  if (!media || typeof media.getUserMedia !== "function") {
    return Promise.reject(
      new DOMException("getUserMedia is unavailable", "NotSupportedError"),
    );
  }
  const constraints: MediaStreamConstraints =
    callType === "video" ? { audio: true, video: true } : { audio: true, video: false };
  return media.getUserMedia(constraints);
}
