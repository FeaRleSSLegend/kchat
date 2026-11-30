import { api } from "../api";

let cachedServers: RTCIceServer[] | null = null;
let inFlight: Promise<RTCIceServer[]> | null = null;

/**
 * ICE servers from GET /api/ice, fetched once and shared by the 1:1 and
 * group call engines. Failures are not cached: two tabs on one machine can
 * still connect with host candidates alone.
 */
export function loadIceServers(token: string | null): Promise<RTCIceServer[]> {
  if (cachedServers) {
    return Promise.resolve(cachedServers);
  }
  if (!token) {
    return Promise.resolve([]);
  }
  if (!inFlight) {
    inFlight = api
      .ice(token)
      .then((config) => {
        const servers = Array.isArray(config?.iceServers) ? config.iceServers : [];
        cachedServers = servers;
        inFlight = null;
        return servers;
      })
      .catch(() => {
        inFlight = null;
        return [] as RTCIceServer[];
      });
  }
  return inFlight;
}
