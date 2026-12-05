/**
 * Helpers shared by the 1:1 and group call engines.
 *
 * Every connection negotiates a video slot up front, even on a voice call, so
 * the camera can be switched on and off later with replaceTrack() and no new
 * offer. Who is muted or on camera travels peer to peer over a data channel.
 */

export type MediaState = { muted: boolean; camera: boolean };

export function openStateChannel(
  pc: RTCPeerConnection,
  current: () => MediaState,
  onRemote: (state: MediaState) => void,
): () => void {
  // Negotiated with a fixed id: both sides create it, neither waits for it.
  const channel = pc.createDataChannel("media-state", { negotiated: true, id: 0 });
  const send = () => {
    if (channel.readyState === "open") {
      channel.send(JSON.stringify(current()));
    }
  };
  channel.onopen = send;
  channel.onmessage = (event) => {
    try {
      const data = JSON.parse(String(event.data)) as Partial<MediaState>;
      onRemote({ muted: data.muted === true, camera: data.camera === true });
    } catch {
      // Ignore anything that is not our small JSON object.
    }
  };
  return send;
}

/** Offering side: add the microphone and reserve the video slot. */
export function addOfferTracks(pc: RTCPeerConnection, stream: MediaStream): RTCRtpSender {
  for (const track of stream.getAudioTracks()) {
    pc.addTrack(track, stream);
  }
  const video = stream.getVideoTracks()[0];
  return pc.addTransceiver(video ?? "video", { direction: "sendrecv", streams: [stream] })
    .sender;
}

/** Answering side: call after setRemoteDescription(offer), before createAnswer. */
export async function claimVideoSender(
  pc: RTCPeerConnection,
  camera: () => MediaStreamTrack | null,
): Promise<RTCRtpSender | null> {
  const slot = pc.getTransceivers().find((item) => item.receiver.track.kind === "video");
  if (!slot) {
    return null;
  }
  slot.direction = "sendrecv";
  await slot.sender.replaceTrack(camera());
  return slot.sender;
}

/** A new MediaStream object each time, so React re-attaches the elements. */
export function withTrack(stream: MediaStream | null, track: MediaStreamTrack): MediaStream {
  const others = (stream?.getTracks() ?? []).filter((item) => item.kind !== track.kind);
  return new MediaStream([...others, track]);
}

export async function openCamera(): Promise<MediaStreamTrack> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException("getUserMedia is unavailable", "NotSupportedError");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ video: true });
  return stream.getVideoTracks()[0];
}
