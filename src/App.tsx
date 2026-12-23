import { useEffect, useState } from "react";
import { get, post, setNewBuildHandler } from "./api";
import { TwoStepSetup } from "./auth/TwoStep";
import { toast } from "sonner";
import type { User } from "@shared/types";
import AuthScreen from "./auth/AuthScreen";
import Studio from "./studio/Studio";
import BootScreen from "./studio/BootScreen";

type Session = { user: User | null; registrationOpen: boolean };

export default function App() {
  useEffect(() => {
    setNewBuildHandler(() =>
      toast.info("The app was updated. Reload when convenient to keep everything working.", {
        duration: Infinity,
        action: { label: "Reload", onClick: () => window.location.reload() },
      }),
    );
  }, []);
  const [session, setSession] = useState<Session | null | "loading">("loading");

  useEffect(() => {
    get<Session>("/api/auth/me")
      .then(setSession)
      .catch(() => setSession({ user: null, registrationOpen: false }));
  }, []);

  if (session === "loading") return <BootScreen />;
  if (!session?.user) {
    return (
      <AuthScreen
        registrationOpen={session?.registrationOpen ?? false}
        onSignedIn={(user) =>
          setSession({ user, registrationOpen: session?.registrationOpen ?? false })
        }
      />
    );
  }
  // The workspace requires two-step verification and this account has not set it up yet.
  if (session.user.mustSetup) {
    const user = session.user;
    return (
      <div className="auth-screen">
        <div className="auth-card ts-card">
          <h1>Set up two-step verification</h1>
          <p className="quality-note">
            This workspace asks everyone for a code from their phone as well as a password. It takes
            about two minutes, once.
          </p>
          <TwoStepSetup
            onDone={() =>
              setSession({
                user: { ...user, twoStep: true, mustSetup: false },
                registrationOpen: session.registrationOpen,
              })
            }
          />
          <button
            type="button"
            className="text-button"
            onClick={() =>
              void post("/api/auth/logout").finally(() =>
                setSession({ user: null, registrationOpen: session.registrationOpen }),
              )
            }
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }
  return (
    <Studio
      user={session.user}
      onSignedOut={() => setSession({ user: null, registrationOpen: session.registrationOpen })}
    />
  );
}
