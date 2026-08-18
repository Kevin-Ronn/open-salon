import { useEffect, useMemo, useState } from "preact/hooks";
import {
  Sun,
  Clock,
  Wrench,
  Lock,
  Unlock,
  RefreshCw,
  Play,
  Square,
} from "lucide-preact";

type Bed = {
  id: number;
  room_id: number;
  name: string;
  status: string;
  lamp_hours: number;
  last_service: string;
  created_at: string;
};

type Client = {
  id: number;
  name: string;
  email: string;
  phone: string;
  notes: string;
  created_at: string;
  updated_at: string;
  appointment_count?: number;
};

type Session = {
  id: number;
  client_id: number;
  bed_id: number;
  appointment_id: number | null;
  duration: number;
  status: string;
  started_at: string;
  finished_at: string;
  created_at: string;
  client_name: string;
  bed_name: string;
};

type Gate = {
  id: number;
  bed_id: number;
  door_status: string;
  lock_status: string;
  last_opened_at: string | null;
  last_closed_at: string | null;
  updated_at: string;
  created_at: string;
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

const sessionDurations = [5, 10, 15, 20, 25, 30];

function formatTime(seconds: number) {
  const safeSeconds = Math.max(0, seconds);
  const minutes = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(
    2,
    "0",
  )}`;
}

function parseServerDate(value: string) {
  if (!value) {
    return NaN;
  }

  return new Date(value.replace(" ", "T")).getTime();
}

export function Solarium() {
  const [beds, setBeds] = useState<Bed[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [gates, setGates] = useState<Record<number, Gate>>({});

  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<number | null>(null);
  const [starting, setStarting] = useState<number | null>(null);
  const [finishing, setFinishing] = useState<number | null>(null);

  const [selectedClients, setSelectedClients] = useState<
    Record<number, number>
  >({});

  const [selectedDurations, setSelectedDurations] = useState<
    Record<number, number>
  >({});

  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());

  const loadBeds = async () => {
    try {
      setLoading(true);
      setError("");

      const response = await fetch("/api/solarium/beds");

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();

      setBeds(data.beds || []);
    } catch (err) {
      console.error("Failed to load solarium beds:", err);
      setError("Failed to load solarium beds.");
    } finally {
      setLoading(false);
    }
  };

  const loadSessions = async () => {
    try {
      const response = await fetch("/api/solarium/sessions");

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();

      setSessions(data.sessions || []);
    } catch (err) {
      console.error("Failed to load solarium sessions:", err);
    }
  };

  const loadClients = async () => {
    try {
      const response = await fetch("/api/clients");

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();

      setClients(data.clients || []);
    } catch (err) {
      console.error("Failed to load clients:", err);
      setError("Failed to load clients.");
    }
  };

  const loadGate = async (bedId: number) => {
    try {
      const response = await fetch(
        `/api/solarium/beds/${bedId}/gate`,
      );

      if (!response.ok) {
        return;
      }

      const data = await response.json();

      if (data.gate) {
        setGates((current) => ({
          ...current,
          [bedId]: data.gate,
        }));
      }
    } catch (err) {
      console.error(
        `Failed to load gate for bed ${bedId}:`,
        err,
      );
    }
  };

  const loadAll = async () => {
    await Promise.all([
      loadBeds(),
      loadSessions(),
      loadClients(),
    ]);
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (beds.length === 0) {
      return;
    }

    beds.forEach((bed) => {
      loadGate(bed.id);
    });

    const interval = window.setInterval(() => {
      loadBeds();
      loadSessions();

      beds.forEach((bed) => {
        loadGate(bed.id);
      });
    }, 5000);

    return () => window.clearInterval(interval);
  }, [beds.length]);

  const activeSessionsByBed = useMemo(() => {
    const result: Record<number, Session> = {};

    for (const session of sessions) {
      if (session.status === "active") {
        result[session.bed_id] = session;
      }
    }

    return result;
  }, [sessions]);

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
        const data = await response.json().catch(() => null);

        throw new Error(
          data?.error || `HTTP ${response.status}`,
        );
      }

      await loadBeds();
      await loadSessions();
      await loadGate(bed.id);
    } catch (err) {
      console.error("Failed to update bed:", err);

      setError(
        err instanceof Error
          ? err.message
          : "Failed to update bed status.",
      );
    } finally {
      setUpdating(null);
    }
  };

  const startSession = async (bed: Bed) => {
    const clientId = selectedClients[bed.id];
    const duration = selectedDurations[bed.id] || 10;

    if (!clientId) {
      setError(`Select a client before starting ${bed.name}.`);
      return;
    }

    try {
      setStarting(bed.id);
      setError("");

      const response = await fetch(
        "/api/solarium/sessions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            client_id: clientId,
            bed_id: bed.id,
            duration,
          }),
        },
      );

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(
          data?.error || `HTTP ${response.status}`,
        );
      }

      await loadBeds();
      await loadSessions();
      await loadGate(bed.id);
    } catch (err) {
      console.error("Failed to start session:", err);

      setError(
        err instanceof Error
          ? err.message
          : "Failed to start tanning session.",
      );
    } finally {
      setStarting(null);
    }
  };

  const finishSession = async (session: Session) => {
    try {
      setFinishing(session.id);
      setError("");

      const response = await fetch(
        `/api/solarium/sessions/${session.id}/finish`,
        {
          method: "PUT",
        },
      );

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(
          data?.error || `HTTP ${response.status}`,
        );
      }

      await loadBeds();
      await loadSessions();
      await loadGate(session.bed_id);
    } catch (err) {
      console.error("Failed to finish session:", err);

      setError(
        err instanceof Error
          ? err.message
          : "Failed to finish tanning session.",
      );
    } finally {
      setFinishing(null);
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
      <div className="flex min-h-[400px] items-center justify-center">
        <div className="flex items-center gap-2 text-muted-foreground">
          <RefreshCw className="h-5 w-5 animate-spin" />
          Loading solarium...
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-muted">
            <Sun className="h-6 w-6" />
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

        <button
          onClick={loadAll}
          className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      {/* Error */}
      {error && (
        <div className="mb-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}

          <button
            className="ml-3 font-medium underline"
            onClick={() => setError("")}
          >
            Dismiss
          </button>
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

            const isUpdating =
              updating === bed.id;

            const isStarting =
              starting === bed.id;

            const activeSession =
              activeSessionsByBed[bed.id];

            const gate = gates[bed.id];

            const isFinishing =
              activeSession &&
              finishing === activeSession.id;

            let remainingSeconds = 0;

            if (activeSession) {
              const started =
                parseServerDate(
                  activeSession.started_at,
                );

              if (!Number.isNaN(started)) {
                remainingSeconds =
                  Math.max(
                    0,
                    activeSession.duration * 60 -
                      Math.floor(
                        (now - started) / 1000,
                      ),
                  );
              }
            }

            const selectedClient =
              selectedClients[bed.id] ||
              clients[0]?.id ||
              0;

            const selectedDuration =
              selectedDurations[bed.id] || 10;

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
                        Room {bed.room_id}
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

                {/* Active session */}
                {activeSession && (
                  <div className="mt-5 rounded-lg border border-yellow-200 bg-yellow-50 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium uppercase tracking-wide text-yellow-700">
                          Active Session
                        </p>

                        <p className="mt-1 font-semibold text-yellow-900">
                          {activeSession.client_name}
                        </p>
                      </div>

                      <div className="text-right">
                        <p className="text-xs text-yellow-700">
                          Remaining
                        </p>

                        <p className="font-mono text-2xl font-bold text-yellow-900">
                          {formatTime(
                            remainingSeconds,
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 text-xs text-yellow-800">
                      Session #{activeSession.id} ·{" "}
                      {activeSession.duration} minutes
                    </div>

                    <button
                      disabled={Boolean(isFinishing)}
                      onClick={() =>
                        finishSession(
                          activeSession,
                        )
                      }
                      className="mt-4 flex w-full items-center justify-center gap-2 rounded-md bg-yellow-600 px-3 py-2 text-sm font-medium text-white hover:bg-yellow-700 disabled:opacity-50"
                    >
                      {isFinishing ? (
                        <RefreshCw className="h-4 w-4 animate-spin" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}

                      Finish Session
                    </button>
                  </div>
                )}

                {/* Start session */}
                {bed.status === "available" &&
                  !activeSession && (
                    <div className="mt-5 border-t pt-4">
                      <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Start Session
                      </p>

                      <div className="space-y-3">
                        <div>
                          <label className="mb-1 block text-xs text-muted-foreground">
                            Client
                          </label>

                          <select
                            value={selectedClient}
                            onChange={(e) =>
                              setSelectedClients(
                                (current) => ({
                                  ...current,
                                  [bed.id]: Number(
                                    e.currentTarget
                                      .value,
                                  ),
                                }),
                              )
                            }
                            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                          >
                            <option value={0}>
                              Select client...
                            </option>

                            {clients.map(
                              (client) => (
                                <option
                                  key={client.id}
                                  value={
                                    client.id
                                  }
                                >
                                  {client.name}
                                </option>
                              ),
                            )}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-muted-foreground">
                            Duration
                          </label>

                          <select
                            value={selectedDuration}
                            onChange={(e) =>
                              setSelectedDurations(
                                (current) => ({
                                  ...current,
                                  [bed.id]: Number(
                                    e.currentTarget
                                      .value,
                                  ),
                                }),
                              )
                            }
                            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                          >
                            {sessionDurations.map(
                              (duration) => (
                                <option
                                  key={duration}
                                  value={duration}
                                >
                                  {duration} minutes
                                </option>
                              ),
                            )}
                          </select>
                        </div>

                        <button
                          disabled={
                            isStarting ||
                            !selectedClient
                          }
                          onClick={() =>
                            startSession(bed)
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                        >
                          {isStarting ? (
                            <RefreshCw className="h-4 w-4 animate-spin" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}

                          Start Session
                        </button>
                      </div>
                    </div>
                  )}

                {/* Status controls */}
                <div className="mt-5 border-t pt-4">
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Bed status
                  </p>

                  <div className="grid grid-cols-3 gap-2">
                    <button
                      disabled={
                        isUpdating ||
                        Boolean(activeSession)
                      }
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
                      disabled={
                        isUpdating ||
                        Boolean(activeSession)
                      }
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
                      disabled={
                        isUpdating ||
                        Boolean(activeSession)
                      }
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
                <div className="mt-4 rounded-md bg-muted/50 px-3 py-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm">
                      {gate?.lock_status ===
                      "unlocked" ? (
                        <Unlock className="h-4 w-4 text-green-600" />
                      ) : (
                        <Lock className="h-4 w-4" />
                      )}

                      <span>
                        Smart Gate
                      </span>
                    </div>

                    {!gate ? (
                      <span className="text-xs text-muted-foreground">
                        Not configured
                      </span>
                    ) : (
                      <span
                        className={`text-xs font-medium ${
                          gate.lock_status ===
                          "unlocked"
                            ? "text-green-600"
                            : "text-muted-foreground"
                        }`}
                      >
                        {gate.lock_status ===
                        "unlocked"
                          ? "Unlocked"
                          : "Locked"}
                      </span>
                    )}
                  </div>

                  {gate && (
                    <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        Door:{" "}
                        {gate.door_status}
                      </span>

                      <span>
                        {gate.lock_status ===
                        "unlocked"
                          ? "Session access enabled"
                          : "Secured"}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}