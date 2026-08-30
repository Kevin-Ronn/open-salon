import { useEffect, useRef, useState } from "preact/hooks";

interface Bed {
  id: number;
  room_id: number;
  location_id: number;
  location_name: string;
  room_name: string;
  name: string;
  status: string;
}

interface Session {
  id: number;
  bed_id: number;
  bed_name?: string;
  status: string;
  duration: number;
  started_at: string;
  finished_at?: string;
  remaining_seconds?: number;
}

const DEFAULT_PRICE_PER_MINUTE = 600; // öre, fallback until prices load

// Read the per-session capability token we stored before redirecting
// to Stripe. Returns null if sessionStorage is unavailable or the
// token is missing.
function readSessionToken(sessionId: number): string | null {
  try {
    return window.sessionStorage.getItem(
      `solarium_session_token_${sessionId}`,
    );
  } catch {
    return null;
  }
}

// Build request headers for a session-scoped call. Includes the
// capability token if we still have it; otherwise the request will
// fall back to whatever admin cookie the browser carries.
function sessionHeaders(sessionId: number): Record<string, string> {
  const token = readSessionToken(sessionId);
  if (!token) return {};
  return { "X-Session-Token": token };
}

export function CustomerBooking() {
  const [beds, setBeds] = useState<Bed[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(null);
  const [selectedBed, setSelectedBed] = useState<number | null>(null);
  const [duration, setDuration] = useState(10);
  const durationWheelRef = useRef<HTMLDivElement | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [activating, setActivating] = useState(false);
  const [prices, setPrices] = useState<Record<number, number>>({});
  const [paymentState, setPaymentState] = useState<
    "idle" | "processing" | "waiting-confirm"
  >("idle");

  const pricePerMinute = (locationId: number | null): number => {
    if (locationId !== null && prices[locationId] !== undefined) {
      return prices[locationId];
    }
    return prices[0] ?? DEFAULT_PRICE_PER_MINUTE;
  };

  const loadBeds = async () => {
    try {
      const response = await fetch("/api/solarium/beds");

      if (!response.ok) {
        throw new Error("Could not load tanning beds.");
      }

      const data = await response.json();

      setBeds(
        (data.beds || []).filter(
          (bed: Bed) => bed.status === "available",
        ),
      );
    } catch (error) {
      console.error(error);
      setMessage("Could not load available tanning beds.");
    }
  };

  const loadPrices = async () => {
    try {
      const response = await fetch("/api/solarium/prices");
      if (!response.ok) return;
      const data = await response.json();
      const map: Record<number, number> = {};
      for (const p of data.prices || []) {
        map[p.location_id ?? 0] = p.price_per_minute;
      }
      setPrices(map);
    } catch {
      // Keep the fallback price.
    }
  };

  useEffect(() => {
    loadBeds();
    loadPrices();
    // Keep availability fresh so two customers don't pick the same bed.
    const interval = window.setInterval(loadBeds, 5000);
    return () => window.clearInterval(interval);
  }, []);

  // Returning from Stripe Checkout: ?paid=1&session=cs_xxx
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutId = params.get("session");

    if (params.get("cancelled") === "1") {
      window.history.replaceState({}, "", "/book");
      setMessage("Payment was cancelled. You have not been charged.");
      return;
    }

    if (params.get("paid") !== "1" || !checkoutId) return;

    window.history.replaceState({}, "", "/book");
    setPaymentState("processing");

    let attempts = 0;
    const poll = async () => {
      attempts++;
      try {
        const response = await fetch(
          `/api/payments/checkout/${encodeURIComponent(checkoutId)}`,
        );
        const data = await response.json();

        if (data.status === "complete" && data.session_id) {
          const sessionResponse = await fetch(
            `/api/solarium/sessions/${data.session_id}`,
            { headers: sessionHeaders(data.session_id) },
          );
          const sessionData = await sessionResponse.json();
          if (sessionData.session) {
            setSession(sessionData.session);
            setPaymentState("idle");
            return;
          }
        }

        if (data.status === "expired") {
          setPaymentState("idle");
          setMessage(
            "The payment expired before it was completed. Please try again.",
          );
          return;
        }

        // Webhook may lag the redirect — keep polling for a while.
        if (attempts < 60) {
          setPaymentState("waiting-confirm");
          window.setTimeout(poll, 2000);
        } else {
          setPaymentState("idle");
          setMessage(
            "We could not confirm your payment. If you were charged, staff can start your session.",
          );
        }
      } catch {
        if (attempts < 60) {
          window.setTimeout(poll, 2000);
        } else {
          setPaymentState("idle");
          setMessage("Could not confirm your payment. Please contact staff.");
        }
      }
    };

    poll();
  }, []);

  const locations = Array.from(
    new Map(
      beds.map((bed) => [
        bed.location_id,
        {
          id: bed.location_id,
          name: bed.location_name,
        },
      ]),
    ).values(),
  );

  const selectedLocationBeds = beds.filter(
    (bed) => bed.location_id === selectedLocationId,
  );

  useEffect(() => {
    if (locations.length === 0) {
      setSelectedLocationId(null);
      return;
    }

    if (
      selectedLocationId === null ||
      !locations.some((location) => location.id === selectedLocationId)
    ) {
      setSelectedLocationId(locations[0].id);
    }
  }, [beds, selectedLocationId]);

  useEffect(() => {
    if (
      selectedBed !== null &&
      !selectedLocationBeds.some((bed) => bed.id === selectedBed)
    ) {
      setSelectedBed(null);
    }
  }, [selectedLocationId, beds]);

  useEffect(() => {
    if (!session || session.status !== "active") return;

    const updateTimer = () => {
      const started = new Date(
        session.started_at.replace(" ", "T") + "Z",
      ).getTime();

      const now = Date.now();

      const elapsed = Math.max(
        0,
        Math.floor((now - started) / 1000),
      );

      const maximum = session.duration * 60;

      setElapsedSeconds(
        Math.min(elapsed, maximum),
      );
    };

    updateTimer();

    const interval = window.setInterval(updateTimer, 1000);

    return () => window.clearInterval(interval);
  }, [session]);

  // Waiting sessions are activated by the backend when occupancy is
  // detected, or manually via the start button below.
  useEffect(() => {
    if (!session || session.status !== "waiting") return;

    const checkSession = async () => {
      try {
        const response = await fetch(
          `/api/solarium/sessions/${session.id}`,
          { headers: sessionHeaders(session.id) },
        );

        if (!response.ok) return;

        const data = await response.json();

        if (data.session) {
          setSession(data.session);
        }
      } catch (error) {
        console.error("Failed to check session:", error);
      }
    };

    checkSession();

    const interval = window.setInterval(checkSession, 2000);

    return () => window.clearInterval(interval);
  }, [session?.id, session?.status]);

  const minutes = Math.ceil(elapsedSeconds / 60);
  const currentPriceKr =
    (minutes * pricePerMinute(selectedLocationId)) / 100;
  const totalKr =
    (duration * pricePerMinute(selectedLocationId)) / 100;

  const startSession = async (event: Event) => {
    event.preventDefault();

    if (!selectedLocationId) {
      setMessage("Please select a location.");
      return;
    }

    if (!selectedBed) {
      setMessage("Please select a tanning bed.");
      return;
    }

    if (!name.trim()) {
      setMessage("Please enter your name.");
      return;
    }

    setLoading(true);
    setMessage("");

    try {
      // Find existing customer by phone (privacy-safe lookup).
      let client: { id: number } | null = null;

      if (phone.trim()) {
        const lookupResponse = await fetch(
          `/api/clients/lookup?phone=${encodeURIComponent(phone.trim())}`,
        );
        if (lookupResponse.ok) {
          const lookupData = await lookupResponse.json();
          if (lookupData.client_id) {
            client = { id: lookupData.client_id };
          }
        }
      }

      // Create customer if necessary.
      if (!client) {
        const createClientResponse = await fetch("/api/clients", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: name.trim(),
            phone: phone.trim(),
          }),
        });

        if (!createClientResponse.ok) {
          const data = await createClientResponse.json().catch(() => ({}));
          throw new Error(
            data.error || "Could not create customer.",
          );
        }

        const clientData = await createClientResponse.json();
        const created = clientData.client as { id: number } | undefined;
        if (!created) {
          throw new Error("Could not create customer.");
        }
        client = created;
      }

      // Create the payment. The server reserves the bed and returns a
      // hosted Stripe Checkout URL.
      const paymentResponse = await fetch("/api/payments/create", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client_id: client.id,
          bed_id: selectedBed,
          location_id: selectedLocationId,
          duration,
        }),
      });

      const paymentData = await paymentResponse.json();

      if (!paymentResponse.ok) {
        throw new Error(
          paymentData.error || "Could not start payment.",
        );
      }

      // Persist the session token for the return-from-Stripe handler
      // below. sessionStorage survives the same-tab Stripe redirect
      // but does not leak across tabs.
      if (
        typeof paymentData.session_id === "number" &&
        typeof paymentData.session_token === "string"
      ) {
        try {
          window.sessionStorage.setItem(
            `solarium_session_token_${paymentData.session_id}`,
            paymentData.session_token,
          );
        } catch {
          // sessionStorage unavailable — degrade gracefully. The
          // customer will still be able to finish the session from
          // the admin tools.
        }
      }

      // Redirect to Stripe Checkout. The success redirect brings the
      // customer back to /book?paid=1&session=...
      window.location.href = paymentData.checkout_url;
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Something went wrong.",
      );
      setLoading(false);
    }
  };

  const activateSession = async () => {
    if (!session) return;

    setActivating(true);
    setMessage("");

    try {
      const response = await fetch(
        `/api/solarium/sessions/${session.id}/activate`,
        {
          method: "PUT",
          headers: sessionHeaders(session.id),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Could not activate tanning session.",
        );
      }

      setSession(data.session);
      setMessage("Tanning started.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not activate tanning session.",
      );
    } finally {
      setActivating(false);
    }
  };

  const finishSession = async () => {
    if (!session) return;

    setFinishing(true);
    setMessage("");

    try {
      const response = await fetch(
        `/api/solarium/sessions/${session.id}/finish`,
        {
          method: "PUT",
          headers: sessionHeaders(session.id),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Could not finish session.",
        );
      }

      const finalMinutes =
        typeof data.minutes === "number"
          ? data.minutes
          : Math.max(1, Math.ceil(elapsedSeconds / 60));

      const finalPrice =
        typeof data.total_price === "number"
          ? data.total_price
          : (finalMinutes * pricePerMinute(selectedLocationId)) / 100;

      setSession(null);
      setSelectedBed(null);
      setName("");
      setPhone("");
      setElapsedSeconds(0);

      // Drop the per-session token now that the session is finished.
      try {
        window.sessionStorage.removeItem(
          `solarium_session_token_${session.id}`,
        );
      } catch {
        // best-effort
      }

      setMessage(
        `Session finished. ${finalMinutes} min — ${finalPrice} kr. Thank you!`,
      );

      // Refresh availability so the freed bed shows up again.
      loadBeds();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not finish session.",
      );
    } finally {
      setFinishing(false);
    }
  };

  if (paymentState !== "idle") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-2xl border bg-card p-8 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-yellow-100 text-3xl">
            ☀️
          </div>
          <h1 className="text-2xl font-bold">
            {paymentState === "processing"
              ? "Confirming your payment..."
              : "Waiting for payment confirmation..."}
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            This usually takes a few seconds. Please keep this page open.
          </p>
        </div>
      </div>
    );
  }

  if (session) {
    return (
      <div className="min-h-screen bg-background px-4 py-10">
        <div className="mx-auto max-w-lg">
          <div className="mb-8 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-yellow-100 text-3xl">
              ☀️
            </div>

            <h1 className="text-3xl font-bold">
              {session.status === "waiting" ? "Please enter the tanning bed" : "Tanning Session Active"}
            </h1>

            <p className="mt-2 text-muted-foreground">
              {session.bed_name || "Tanning bed"}
            </p>

            {session.status === "waiting" && (
              <p className="mt-4 text-sm font-medium text-muted-foreground">
                Your session starts when you enter the bed — or press
                start below.
              </p>
            )}
          </div>

          <div className="rounded-2xl border bg-card p-8 shadow-sm">
            <div className="text-center">
              <div className="text-sm text-muted-foreground">
                Time
              </div>

              <div className="mt-2 font-mono text-5xl font-bold">
                {String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:
                {String(elapsedSeconds % 60).padStart(2, "0")}
              </div>

              <div className="mt-6 text-sm text-muted-foreground">
                {session.status === "waiting" ? "Paid" : "Current charge"}
              </div>

              <div className="mt-1 text-4xl font-bold">
                {session.status === "waiting"
                  ? (session.duration * pricePerMinute(selectedLocationId)) / 100
                  : currentPriceKr}{" "}
                kr
              </div>

              <p className="mt-2 text-sm text-muted-foreground">
                {pricePerMinute(selectedLocationId) / 100} kr per minute
              </p>
            </div>

            {session.status === "waiting" ? (
              <div className="mt-8 space-y-3">
                <div className="rounded-lg border border-yellow-200 bg-yellow-50 px-5 py-4 text-center text-sm font-medium text-yellow-800">
                  Waiting for you to enter the tanning bed...
                </div>
                <button
                  type="button"
                  onClick={activateSession}
                  disabled={activating}
                  className="w-full rounded-lg bg-primary px-5 py-4 text-lg font-semibold text-primary-foreground disabled:opacity-50"
                >
                  {activating ? "Starting..." : "Start now"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={finishSession}
                disabled={finishing}
                className="mt-8 w-full rounded-lg bg-primary px-5 py-4 text-lg font-semibold text-primary-foreground disabled:opacity-50"
              >
                {finishing ? "Finishing..." : "Finish Session"}
              </button>
            )}

            <p className="mt-4 text-center text-xs text-muted-foreground">
              Your charge is calculated from the time the tanning bed
              started.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-yellow-100 text-3xl">
            ☀️
          </div>

          <h1 className="text-3xl font-bold">
            Start Tanning
          </h1>

          <p className="mt-3 text-muted-foreground">
            First come, first served. Choose an available bed, pay
            securely, and start immediately.
          </p>

          <div className="mt-4 inline-block rounded-full border bg-card px-5 py-2 font-semibold">
            {pricePerMinute(selectedLocationId) / 100} kr / minute
          </div>
        </div>

        <form
          onSubmit={startSession}
          className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm"
        >
          <div>
            <label className="mb-3 block text-sm font-medium">
              Choose location
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              {locations.map((location) => (
                <button
                  type="button"
                  key={location.id}
                  onClick={() => {
                    setSelectedLocationId(location.id);
                    setSelectedBed(null);
                  }}
                  className={`rounded-xl border p-5 text-left transition ${
                    selectedLocationId === location.id
                      ? "border-primary bg-primary/10"
                      : "hover:bg-muted"
                  }`}
                >
                  <div className="font-semibold">
                    {location.name}
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground">
                    {pricePerMinute(location.id) / 100} kr / minute
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-3 block text-sm font-medium">
              Choose an available tanning bed
            </label>

            {selectedLocationBeds.length === 0 ? (
              <div className="rounded-lg border border-dashed p-8 text-center">
                <p className="font-medium">
                  No tanning beds are currently available at this location.
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Please choose another location or wait for availability.
                </p>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {selectedLocationBeds.map((bed) => (
                  <button
                    type="button"
                    key={bed.id}
                    onClick={() => setSelectedBed(bed.id)}
                    className={`rounded-xl border p-5 text-left transition ${
                      selectedBed === bed.id
                        ? "border-primary bg-primary/10"
                        : "hover:bg-muted"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold">
                          {bed.name}
                        </div>
                        <div className="mt-1 text-sm text-muted-foreground">
                          {bed.room_name}
                        </div>
                      </div>

                      <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
                        Available
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-2 block text-sm font-medium">
              Session duration
            </label>

            <div
              className="relative mx-auto h-48 w-full max-w-xs overflow-hidden rounded-2xl border bg-background"
            >
              <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-12 -translate-y-1/2 border-y-2 border-primary/40" />

              <div
                ref={durationWheelRef}
                className="h-full overflow-y-auto snap-y snap-mandatory py-[72px] scrollbar-none"
                onScroll={(event) => {
                  const wheel = event.currentTarget;
                  const rowHeight = 48;
                  const centeredIndex = Math.round(
                    wheel.scrollTop / rowHeight,
                  );
                  const nextDuration = Math.min(
                    60,
                    Math.max(1, centeredIndex + 1),
                  );

                  if (nextDuration !== duration) {
                    setDuration(nextDuration);
                  }
                }}
              >
                {Array.from({ length: 60 }, (_, index) => index + 1).map(
                  (minutes) => (
                    <button
                      key={minutes}
                      type="button"
                      onClick={() => {
                        setDuration(minutes);

                        durationWheelRef.current?.scrollTo({
                          top: (minutes - 1) * 48,
                          behavior: "smooth",
                        });
                      }}
                      className={`flex h-12 w-full snap-center items-center justify-center text-lg transition ${
                        duration === minutes
                          ? "scale-110 font-bold text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
                      {minutes}
                    </button>
                  ),
                )}
              </div>
            </div>

            <div className="mt-3 text-center">
              <span className="text-3xl font-bold">{duration}</span>
              <span className="ml-1 text-muted-foreground">
                minute{duration === 1 ? "" : "s"}
              </span>
            </div>

            <p className="mt-1 text-center text-sm text-muted-foreground">
              {duration} minute{duration === 1 ? "" : "s"} ×{" "}
              {pricePerMinute(selectedLocationId) / 100} kr = {totalKr} kr
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-2 block text-sm font-medium">
                Name
              </label>

              <input
                type="text"
                value={name}
                onInput={(e) =>
                  setName(
                    (e.target as HTMLInputElement).value,
                  )
                }
                className="w-full rounded-md border bg-background px-3 py-2"
                placeholder="Your name"
                required
              />
            </div>

            <div>
              <label className="mb-2 block text-sm font-medium">
                Phone
              </label>

              <input
                type="tel"
                value={phone}
                onInput={(e) =>
                  setPhone(
                    (e.target as HTMLInputElement).value,
                  )
                }
                className="w-full rounded-md border bg-background px-3 py-2"
                placeholder="Phone number"
              />
            </div>
          </div>

          <div className="rounded-lg bg-muted p-4 text-sm">
            <div className="font-medium">
              Pay securely before your session
            </div>

            <div className="mt-1 text-muted-foreground">
              You pay for your chosen duration with card. The timer
              starts when you enter the tanning bed.
            </div>
          </div>

          {message && (
            <div role="alert" className="rounded-md border bg-muted p-4 text-sm">
              {message}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || beds.length === 0}
            className="w-full rounded-lg bg-primary px-5 py-4 text-lg font-semibold text-primary-foreground disabled:opacity-50"
          >
            {loading ? "Redirecting to payment..." : `Pay ${totalKr} kr & Start`}
          </button>
        </form>
      </div>
    </div>
  );
}
