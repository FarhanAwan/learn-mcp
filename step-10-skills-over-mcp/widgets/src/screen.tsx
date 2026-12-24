// What every screen has in common: connecting to the host, its colours, and the
// waiting and error states.

import { App } from "@modelcontextprotocol/ext-apps";
import { useHostFonts, useHostStyleVariables } from "@modelcontextprotocol/ext-apps/react";
import { Component, type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Received } from "./host";
import "./styles.css";

type Transport = Parameters<App["connect"]>[0];

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success"; children: ReactNode }) {
  return (
    <div className={`notice ${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** Show the data once it is there, and say what is going on until then. */
export function WhenReady<T>({ received, waiting, children }: { received: Received<T>; waiting: string; children: (data: T) => ReactNode }) {
  if (received.state === "waiting") return <Notice>{waiting}</Notice>;
  if (received.state === "failed") return <Notice kind="error">{received.message}</Notice>;
  return <>{children(received.data)}</>;
}

/** A bug in a screen must not leave an empty box in the chat. */
class Safety extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? <Notice kind="error">This screen could not be shown. The answer in the chat still has the data.</Notice> : this.props.children;
  }
}

/** Connects the app, then follows the host's theme, colours and fonts. `transport` is only for tests; in the chat the SDK uses the frame's messages. */
export function Screen({ app, label, transport, children }: { app: App; label: string; transport?: Transport; children: ReactNode }) {
  const [problem, setProblem] = useState(false);
  const [connected, setConnected] = useState<App | null>(null);
  // Effects of the children run first, so their listeners are in place before the
  // host sends the tool result, which it does once, right after connecting.
  useEffect(() => {
    app.connect(transport).then(
      () => setConnected(app),
      () => setProblem(true),
    );
  }, [app, transport]);
  const context = connected?.getHostContext();
  useHostStyleVariables(connected, context);
  useHostFonts(connected, context);
  return (
    <main aria-label={label}>
      <Safety>{problem ? <Notice kind="error">This screen couldn't connect to the app around it. The answer in the chat still has the data.</Notice> : children}</Safety>
    </main>
  );
}

export function mount(label: string, view: (app: App) => ReactNode) {
  const root = document.getElementById("root");
  if (!root) throw new Error("No #root in the page.");
  // autoResize tells the host our height whenever it changes, so nothing is cut off.
  const app = new App({ name: `stockroom ${label.toLowerCase()}`, version: "0.10.0" }, {}, { autoResize: true });
  createRoot(root).render(
    <Screen app={app} label={label}>
      {view(app)}
    </Screen>,
  );
}
