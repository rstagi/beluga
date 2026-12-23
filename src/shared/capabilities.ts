/**
 * Beluga's own connections to your MCP servers (Settings › Agent, src/capabilities): each
 * server once, whichever agents have it. Never an address, a command or a token. Browser-safe: no Node imports.
 */
export interface ConnectionRow {
  /** Changes when the server, its arguments or its account does. */
  readonly id: string;
  /** Its name, with its account when there is more than one. */
  readonly name: string;
  /** Which of your agents have it, and where they have it from. */
  readonly sources: ReadonlyArray<{ readonly runtime: 'claude' | 'codex'; readonly from: 'user' | 'project' | 'plugin'; readonly where?: string; readonly off?: true }>;
  /** Beluga's sign-in it uses. */
  readonly account?: { readonly id: string; readonly name: string };
  /** 'ready': nothing open now, and it answered last time. 'off': turned off in every agent that has it, or denied in one. */
  readonly status: 'off' | 'starting' | 'connected' | 'ready' | 'needs-auth' | 'failed';
  /** 'off' by a rule in one agent's settings: it counts for every copy of the server. */
  readonly denied?: true;
  /** Why it doesn't connect. */
  readonly error?: string;
  /** The tools your agents' settings let through. */
  readonly tools?: number;
  /** How each of your agents that has it uses it. */
  readonly agents: ReadonlyArray<{ readonly runtime: 'claude' | 'codex' } & Standing>;
  /** Beluga can sign in to it. */
  readonly canSignIn: boolean;
  /** A sign-in is waiting for your browser. */
  readonly signingIn?: true;
  /** Why the last sign-in didn't finish. */
  readonly signInError?: string;
}

/** Whether one of your agents reaches a server through Beluga. If not, it uses its own copy, and `why` says the reason. */
export interface Standing {
  readonly served: boolean;
  /** 'checking': not compared yet. 'kept': only its agent can run it. 'accounts': Beluga has more than one. 'differs': other tools than the agent's own copy. */
  readonly why?: 'off' | 'kept' | 'accounts' | 'checking' | 'needs-auth' | 'slow' | 'failed' | 'no-tools' | 'differs';
  readonly words?: string;
  /** Served without a comparison: the agent's own copy gives no tools. */
  readonly alone?: true;
}

export interface ConnectionsView {
  readonly rows: readonly ConnectionRow[];
  /** Sign-ins Beluga keeps, those of servers no longer set up too. */
  readonly signIns: number;
  /** Something is still starting, or waits for your browser: ask again soon. */
  readonly busy: boolean;
}
