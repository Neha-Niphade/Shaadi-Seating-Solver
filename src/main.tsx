import React from "react";
import ReactDOM from "react-dom/client";
import { Amplify } from "aws-amplify";
import { Authenticator } from "@aws-amplify/ui-react";
import "@aws-amplify/ui-react/styles.css";
import "./index.css";
import App from "./App";

// Dynamically load Amplify Gen 2 outputs if sandbox/deploy has generated them.
// Prevents a Vite build crash if someone runs the UI locally before `npx ampx sandbox`.
const outputsModules = import.meta.glob("../amplify_outputs.json", { eager: true });
const outputsMod = outputsModules["../amplify_outputs.json"] as { default?: Record<string, unknown> } | undefined;
const hasAmplifyOutputs = Boolean(outputsMod?.default);

if (hasAmplifyOutputs && outputsMod?.default) {
  Amplify.configure(outputsMod.default as Parameters<typeof Amplify.configure>[0]);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {hasAmplifyOutputs ? (
      <Authenticator>
        {({ signOut, user }) => (
          <App
            cloudConnected
            userEmail={user?.signInDetails?.loginId ?? user?.username}
            onSignOut={signOut}
          />
        )}
      </Authenticator>
    ) : (
      <App cloudConnected={false} />
    )}
  </React.StrictMode>
);