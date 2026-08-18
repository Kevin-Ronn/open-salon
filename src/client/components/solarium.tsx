import { useEffect, useState } from "preact/hooks";
import {
  Sun,
  Clock,
  Wrench,
  Lock,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-preact";

type Bed = {
  id: number;
  room_id: number;
  location_id: number;
  location_name: string;
  room_name: string;
  name: string;
  status: string;
  lamp_hours: number;
  last_service: string;
  created_at: string;
};

type Session = {
  id: number;
  bed_id: number;
  client_name?: string;
  status: string;
  duration: number;
  started_at: string;
  remaining_seconds?: number;
};

type BridgeStatus = {
  connected: boolean;
  url: string | null;
  age_seconds: number | null;
};

const statusConfig: Record<
  string,
  { label: string; className: string }
> = {
  available: {
    label: "Available",
    className: "bg-green-100 text-green-700",
  },
  in_use: {
    label: "In Use",
    className: "bg-yellow-100 text-yellow-700",
  },
  maintenance: {
    label: "Maintenance",
    className: "bg-red-100 text-red-700",
  },
  offline: {
    label: "Offline",
    className: "bg-gray-100 text-gray-700",
  },
};

export function Solarium() {
  const [beds, setBeds] = useState<Bed[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  const loadBeds = async (showLoading = false) => {
    try {
      if (showLoading) setLoading(true);
      setError("");

      const response = await fetch("/api/solarium/beds");

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      const nextBeds = data.beds || [];

      setBeds((current) => {
        if (JSON.stringify(current) === JSON.stringify(nextBeds)) {
          return current;
        }
        return nextBeds;
      });
    } catch (err) {
      console.error("Failed to load solarium beds:", err);
      setError("Failed to load solarium beds.");
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  const loadSessions = async () => {
    try {
      const response = await fetch("/api/solarium/sessions");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const nextSessions = data.sessions || [];

      setSessions((current) => {
        if (JSON.stringify(current) === JSON.stringify(nextSessions)) {
          return current;
        }
        return nextSessions;
      });
    } catch (err) {
      console.error("Failed to load solarium sessions:", err);
    }
  };

  const loadBridgeStatus = async () => {
    try {
      const response = await fetch("/api/bridge/status");
      if (!response.ok) {
        setBridgeStatus(null);
        return;
      }
      const data = await response.json();
      setBridgeStatus(data);
    } catch (err) {
      console.error("Failed to load bridge status:", err);
      setBridgeStatus(null);
    }
  };

  useEffect(() => {
    loadBeds(true);
    loadSessions();
    loadBridgeStatus();

    const clock = window.setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);

    const interval = window.setInterval(() => {
      loadBeds(false);
      loadSessions();
      loadBridgeStatus();
    }, 2000);

    return () => {
      window.clearInterval(interval);
      window.clearInterval(clock);
    };
  }, []);

  const updateStatus = async (
    bed: Bed,
    status: string,
  ) => {
    try {
      setUpdating(bed.id);
      setError("");

      const response = await fetch(
        `/api/solarium/beds/${bed.id}/status`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status }),
        },
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      setBeds((current) =>
        current.map((item) =>
          item.id === bed.id
            ? { ...item, status }
            : item,
        ),
      );
    } catch (err) {
      console.error("Failed to update bed:", err);
      setError("Failed to update bed status.");
    } finally {
      setUpdating(null);
    }
  };

  const availableBeds = beds.filter(
    (bed) => bed.status === "available",
  ).length;

  const activeBeds = beds.filter(
    (bed) => bed.status === "in_use",
  ).length;

  const maintenanceBeds = beds.filter(
    (bed) => bed.status === "maintenance",
  ).length;

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex items-center gap-2 text-muted-foreground">
          <RefreshCw className="h-4 w-4 animate-spin" />
          Loading solarium...
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Sun className="h-5 w-5" />
            </div>

            <div>
              <h1 className="text-2xl font-bold">
                Solarium
              </h1>

              <p className="text-sm text-muted-foreground">
                Manage tanning beds and sessions
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* On-site MQTT bridge connectivity */}
          <div
            className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${
              bridgeStatus?.connected
                ? "border-green-200 bg-green-50 text-green-700"
                : "border-gray-200 bg-gray-50 text-gray-500"
            }`}
            title={
              bridgeStatus?.connected
                ? `Bridge connected${
                    bridgeStatus.url ? ` (${bridgeStatus.url})` : ""
                  }`
                : "On-site MQTT bridge not connected"
            }
          >
            {bridgeStatus?.connected ? (
              <Wifi className="h-4 w-4" />
            ) : (
              <WifiOff className="h-4 w-4" />
            )}
            {bridgeStatus?.connected ? "Bridge online" : "Bridge offline"}
          </div>

          <button
            onClick={() => loadBeds()}
            className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="mb-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Statistics */}
      <div className="mb-8 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-lg border bg-card p-5">
          <div className="text-sm text-muted-foreground">
            Available
          </div>

          <div className="mt-1 text-3xl font-bold text-green-600">
            {availableBeds}
          </div>
        </div>

        <div className="rounded-lg border bg-card p-5">
          <div className="text-sm text-muted-foreground">
            In Use
          </div>

          <div className="mt-1 text-3xl font-bold text-yellow-600">
            {activeBeds}
          </div>
        </div>

        <div className="rounded-lg border bg-card p-5">
          <div className="text-sm text-muted-foreground">
            Maintenance
          </div>

          <div className="mt-1 text-3xl font-bold text-red-600">
            {maintenanceBeds}
          </div>
        </div>
      </div>

      {/* Beds */}
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          Tanning Beds
        </h2>

        <span className="text-sm text-muted-foreground">
          {beds.length} beds
        </span>
      </div>

      {beds.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <Sun className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />

          <p className="font-medium">
            No tanning beds found
          </p>

          <p className="mt-1 text-sm text-muted-foreground">
            Add a bed to start managing your solarium.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {beds.map((bed) => {
            const config =
              statusConfig[bed.status] ||
              statusConfig.offline;

            const isUpdating = updating === bed.id;
            const session = sessions.find(
              (item) =>
                item.bed_id === bed.id &&
                (item.status === "waiting" || item.status === "active"),
            );

            const remainingSeconds =
              session?.status === "active" && session.started_at
                ? Math.max(
                    0,
                    session.duration * 60 -
                      Math.floor(
                        (currentTime -
                          new Date(
                            session.started_at.replace(" ", "T") + "Z",
                          ).getTime()) /
                          1000,
                      ),
                  )
                : session?.remaining_seconds;

            return (
              <div
                key={bed.id}
                className="rounded-xl border bg-card p-5 shadow-sm"
              >
                {/* Bed header */}
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-muted">
                      <Sun className="h-5 w-5" />
                    </div>

                    <div>
                      <h3 className="font-semibold">
                        {bed.name}
                      </h3>

                      <p className="text-xs text-muted-foreground">
                        {bed.location_name}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-medium ${config.className}`}
                  >
                    {config.label}
                  </span>
                </div>

                {/* Information */}
                <div className="mt-5 space-y-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <Clock className="h-4 w-4" />
                      Lamp hours
                    </span>

                    <span className="font-medium">
                      {bed.lamp_hours} h
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <Wrench className="h-4 w-4" />
                      Last service
                    </span>

                    <span className="font-medium">
                      {bed.last_service || "Never"}
                    </span>
                  </div>
                </div>


                {session && (
                  <div className="mt-5 rounded-lg border bg-muted\/30 p-4">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Current session
                      </p>
                      <span className="text-xs font-medium">
                        {session.status === "active" ? "Active" : "Waiting"}
                      </span>
                    </div>

                    <div className="mt-3 space-y-2 text-sm">
                      <div className="flex justify-between gap-4">
                        <span className="text-muted-foreground">Customer</span>
                        <span className="font-medium">{session.client_name || "Unknown"}</span>
                      </div>

                      <div className="flex justify-between gap-4">
                        <span className="text-muted-foreground">Duration</span>
                        <span className="font-medium">{session.duration} min</span>
                      </div>

                      {session.status === "active" && session.started_at && (
                        <div className="flex justify-between gap-4">
                          <span className="text-muted-foreground">Started</span>
                          <span className="font-medium">{session.started_at}</span>
                        </div>
                      )}

                      {typeof remainingSeconds === "number" && (
                        <div className="flex justify-between gap-4">
                          <span className="text-muted-foreground">Remaining</span>
                          <span className="font-mono font-bold">
                            {Math.floor(remainingSeconds / 60)}:
                            {String(remainingSeconds % 60).padStart(2, "0")}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Status controls */}
                <div className="mt-5 border-t pt-4">
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Bed status
                  </p>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      disabled={isUpdating}
                      onClick={() =>
                        updateStatus(
                          bed,
                          "available",
                        )
                      }
                      className="rounded-md border px-2 py-2 text-xs font-medium hover:bg-green-50 disabled:opacity-50"
                    >
                      Available
                    </button>

                    <button
                      disabled={isUpdating}
                      onClick={() =>
                        updateStatus(
                          bed,
                          "in_use",
                        )
                      }
                      className="rounded-md border px-2 py-2 text-xs font-medium hover:bg-yellow-50 disabled:opacity-50"
                    >
                      In Use
                    </button>

                    <button
                      disabled={isUpdating}
                      onClick={() =>
                        updateStatus(
                          bed,
                          "maintenance",
                        )
                      }
                      className="rounded-md border px-2 py-2 text-xs font-medium hover:bg-red-50 disabled:opacity-50"
                    >
                      Service
                    </button>
                  </div>
                </div>

                {/* Smart Gate */}
                <div className="mt-4 flex items-center justify-between rounded-md bg-muted/50 px-3 py-2">
                  <div className="flex items-center gap-2 text-sm">
                    <Lock className="h-4 w-4" />
                    Smart Gate
                  </div>

                  <span className="text-xs text-muted-foreground">
                    Not connected
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

