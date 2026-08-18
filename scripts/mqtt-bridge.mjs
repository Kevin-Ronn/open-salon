import mqtt from "mqtt";
import http from "node:http";

const MQTT_URL =
  process.env.MQTT_URL || "mqtt://127.0.0.1:1883";

const API_URL =
  process.env.OPEN_SALON_API || "http://127.0.0.1:8787";

const BRIDGE_PORT =
  Number(process.env.MQTT_BRIDGE_PORT || 8790);

// Shared secret with the Worker (BRIDGE_TOKEN in .dev.vars / wrangler
// secrets). Required for both directions: the Worker sends it when
// publishing commands to this bridge, and this bridge sends it when
// reporting occupancy to the Worker.
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || "";

const MAX_BODY_BYTES = 16 * 1024;

const client = mqtt.connect(MQTT_URL);

// One occupancy topic per physical tanning bed.
const occupancyTopics = {
  "solarium/enkoping1/occupancy": 1,
  "solarium/enkoping2/occupancy": 2,
};

const doorTopics = new Set([
  "solarium/frontdoor",
  "solarium/enkoping2/frontdoor",
]);

const machineTopics = new Set([
  "solarium/machine",
  "solarium/enkoping2/machine",
]);

const server = http.createServer((request, response) => {
  if (
    request.method !== "POST" ||
    (request.url !== "/door" && request.url !== "/machine")
  ) {
    response.writeHead(404, {
      "Content-Type": "application/json",
    });

    response.end(
      JSON.stringify({
        error: "Not found",
      }),
    );

    return;
  }

  // Require the shared token when one is configured.
  if (BRIDGE_TOKEN) {
    const provided = (request.headers.authorization || "").replace(
      /^Bearer\s+/i,
      "",
    );
    if (provided !== BRIDGE_TOKEN) {
      response.writeHead(401, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
  }

  let body = "";
  let bodyBytes = 0;

  request.on("data", (chunk) => {
    bodyBytes += chunk.length;
    if (bodyBytes > MAX_BODY_BYTES) {
      response.writeHead(413, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify({ error: "Body too large" }));
      request.destroy();
      return;
    }
    body += chunk;
  });

  request.on("end", () => {
    try {
      const data = JSON.parse(body);

      const topic = String(data.topic || "");
      const command = String(data.command || "");

      const isDoorCommand = request.url === "/door";

      const validTopic = isDoorCommand
        ? doorTopics.has(topic)
        : machineTopics.has(topic);

      if (!validTopic) {
        response.writeHead(400, {
          "Content-Type": "application/json",
        });

        response.end(
          JSON.stringify({
            error: isDoorCommand
              ? "Invalid door topic"
              : "Invalid machine topic",
          }),
        );

        return;
      }

      const validCommand = isDoorCommand
        ? command === "lock" || command === "unlock"
        : command === "start" || command === "stop";

      if (!validCommand) {
        response.writeHead(400, {
          "Content-Type": "application/json",
        });

        response.end(
          JSON.stringify({
            error: "Invalid command",
          }),
        );

        return;
      }

      client.publish(
        topic,
        command,
        { qos: 1 },
        (error) => {
          if (error) {
            console.error(
              `[MQTT] Failed to publish ${command} → ${topic}:`,
              error,
            );

            response.writeHead(500, {
              "Content-Type": "application/json",
            });

            response.end(
              JSON.stringify({
                error: "MQTT publish failed",
              }),
            );

            return;
          }

          console.log(
            `[MQTT] ${command} → ${topic}`,
          );

          response.writeHead(200, {
            "Content-Type": "application/json",
          });

          response.end(
            JSON.stringify({
              ok: true,
            }),
          );
        },
      );
    } catch {
      response.writeHead(400, {
        "Content-Type": "application/json",
      });

      response.end(
        JSON.stringify({
          error: "Invalid JSON",
        }),
      );
    }
  });
});

server.listen(
  BRIDGE_PORT,
  "127.0.0.1",
  () => {
    console.log(
      `[MQTT] HTTP bridge listening on http://127.0.0.1:${BRIDGE_PORT}`,
    );
  },
);

// Dial-out registration: tell the Worker where this bridge can be
// reached. Set BRIDGE_PUBLIC_URL to the URL the Worker can call back
// on (e.g. a Cloudflare Tunnel or Tailscale URL). When unset (local
// dev), the Worker falls back to http://127.0.0.1:8790.
const BRIDGE_PUBLIC_URL = process.env.BRIDGE_PUBLIC_URL || "";

if (BRIDGE_PUBLIC_URL) {
  const register = async () => {
    try {
      const headers = {
        "Content-Type": "application/json",
      };
      if (BRIDGE_TOKEN) {
        headers.Authorization = `Bearer ${BRIDGE_TOKEN}`;
      }

      const response = await fetch(`${API_URL}/api/bridge/register`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: BRIDGE_PUBLIC_URL }),
      });

      if (!response.ok) {
        console.error(
          `[MQTT] Registration failed: HTTP ${response.status}`,
        );
      }
    } catch (error) {
      console.error("[MQTT] Registration failed:", error.message);
    }
  };

  register();
  setInterval(register, 60_000);
}

client.on("connect", () => {
  console.log(
    `[MQTT] Connected to ${MQTT_URL}`,
  );

  for (const topic of Object.keys(occupancyTopics)) {
    client.subscribe(
      topic,
      (error) => {
        if (error) {
          console.error(
            `[MQTT] Failed to subscribe to ${topic}:`,
            error,
          );
        } else {
          console.log(
            `[MQTT] Subscribed: ${topic}`,
          );
        }
      },
    );
  }
});

client.on(
  "message",
  async (topic, payload) => {
    const bedId = occupancyTopics[topic];

    if (!bedId) {
      return;
    }

    const raw = payload
      .toString()
      .trim()
      .toLowerCase();

    const occupied =
      raw === "1" ||
      raw === "true" ||
      raw === "occupied" ||
      raw === "on";

    try {
      const headers = {
        "Content-Type": "application/json",
      };
      if (BRIDGE_TOKEN) {
        headers.Authorization = `Bearer ${BRIDGE_TOKEN}`;
      }

      const response = await fetch(
        `${API_URL}/api/solarium/beds/${bedId}/occupancy`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            occupied,
          }),
        },
      );

      const body = await response.text();

      if (!response.ok) {
        console.error(
          `[MQTT] API rejected occupancy for bed ${bedId}:`,
          response.status,
          body,
        );

        return;
      }

      console.log(
        `[MQTT] Bed ${bedId} occupancy=${occupied} → API OK`,
      );
    } catch (error) {
      console.error(
        `[MQTT] Failed to send occupancy for bed ${bedId}:`,
        error,
      );
    }
  },
);

client.on("error", (error) => {
  console.error(
    "[MQTT] Client error:",
    error,
  );
});

client.on("reconnect", () => {
  console.log(
    "[MQTT] Reconnecting...",
  );
});
