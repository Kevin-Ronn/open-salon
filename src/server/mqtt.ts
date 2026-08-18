// Outbound hardware commands to the on-site MQTT bridge.
//
// Local dev: the bridge listens on 127.0.0.1:8790 (scripts/mqtt-bridge.mjs).
// Production: the bridge dials out to the Worker and registers its
// reachable URL (see /api/bridge/register); the Worker then uses that
// URL. Both directions authenticate with the shared BRIDGE_TOKEN.

let registeredBridgeUrl: string | null = null;
let registeredBridgeToken: string | null = null;
let registeredAt = 0;

// The bridge re-registers every 60s; consider the registration stale
// after 3 minutes (bridge down or unreachable).
const REGISTRATION_TTL_MS = 3 * 60 * 1000;

export function setBridgeConnection(url: string, token: string): void {
  registeredBridgeUrl = url;
  registeredBridgeToken = token;
  registeredAt = Date.now();
}

export function clearBridgeConnection(): void {
  registeredBridgeUrl = null;
  registeredBridgeToken = null;
  registeredAt = 0;
}

export function getBridgeStatus(): {
  connected: boolean;
  url: string | null;
  age_seconds: number | null;
} {
  if (
    registeredBridgeUrl &&
    Date.now() - registeredAt < REGISTRATION_TTL_MS
  ) {
    return {
      connected: true,
      url: registeredBridgeUrl,
      age_seconds: Math.round((Date.now() - registeredAt) / 1000),
    };
  }
  return { connected: false, url: null, age_seconds: null };
}

function getBridgeConfig(): { url: string; token: string | null } {
  if (
    registeredBridgeUrl &&
    Date.now() - registeredAt < REGISTRATION_TTL_MS
  ) {
    return { url: registeredBridgeUrl, token: registeredBridgeToken };
  }
  return {
    url: process.env.MQTT_BRIDGE_URL || "http://127.0.0.1:8790",
    token: process.env.BRIDGE_TOKEN || null,
  };
}

async function publishBridgeCommand(
  path: "/door" | "/machine",
  topic: string,
  command: string,
): Promise<void> {
  const { url, token } = getBridgeConfig();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ topic, command }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    // Network-level failure (bridge unreachable / timeout). If this was
    // a dial-out registered URL, drop it so the next command falls back
    // to the local bridge instead of retrying a dead bridge until the
    // registration TTL expires.
    if (registeredBridgeUrl === url) {
      clearBridgeConnection();
    }
    throw error;
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `MQTT bridge rejected ${command} → ${topic}: HTTP ${response.status} ${body}`,
    );
  }

  console.log(`[MQTT] ${command} → ${topic}`);
}

export async function publishDoorCommand(
  topic: string,
  command: "lock" | "unlock",
): Promise<void> {
  await publishBridgeCommand("/door", topic, command);
}

export async function publishMachineCommand(
  topic: string,
  command: "start" | "stop",
): Promise<void> {
  await publishBridgeCommand("/machine", topic, command);
}
