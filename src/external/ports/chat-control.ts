import type { ExternalDelivery, ExternalInterrupt, ExternalSendMode } from '../../core/agent-host.js';
import type { Effort } from '../../shared/settings-schema.js';

/**
 * What the control tools may do to this Beluga. It has no way to answer an approval, change trust or
 * read a secret: a tool can only do what this port offers.
 */

export type WorkspaceStrategy = 'root' | 'worktree' | 'existing_worktree';

export interface AgentId {
  readonly id: string;
  readonly name: string;
}

export interface LaunchRequest {
  readonly by: AgentId;
  /** Left out: a chat with no project, in a folder of its own. There is no way to name another folder. */
  readonly projectId?: string;
  readonly message: string;
  readonly strategy: WorkspaceStrategy;
  readonly baseRef?: string;
  /** A short name for a new worktree. Left out, the message names it. */
  readonly name?: string;
  /** With existing_worktree: the chat to go on in. */
  readonly chatId?: string;
  readonly model?: string;
  readonly effort?: Effort | 'auto';
  /** A runtime this computer has. */
  readonly runtime?: string;
  /** A new worktree in a Plastic project: pending changes mode (no branch) or not. Left out: the project's setting. */
  readonly pending?: boolean;
}

/** The model and effort an agent asks for its chat's runs. Left out: the chat's own, else Settings'. */
export interface AgentPick {
  readonly model?: string;
  /** auto: the agent decides, whatever Settings says. */
  readonly effort?: Effort | 'auto';
}

/** A checked pick goes on the chat only once the run is accepted: a refused send changes nothing. */
export interface SendRequest extends AgentPick {
  readonly by: AgentId;
  readonly chatId: string;
  readonly message: string;
  readonly mode: ExternalSendMode;
  /** Sent inside withRoom: its place under the cap is held already. */
  readonly held?: boolean;
}

export interface RunReceipt {
  readonly runId: string;
  /** How the message went in. It says nothing of how the run ends. */
  readonly delivery: Exclude<ExternalDelivery, 'denied' | 'not_interruptible'>;
}

/** Tells an agent that a person must act. It grants no authority: nothing an agent calls answers it. */
export interface PendingApproval {
  readonly id: string;
  readonly kind: string;
  readonly runId?: string;
}

export type RunStatus = 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface RunSnapshot {
  readonly runId?: string;
  readonly status: RunStatus;
  /** This run ended, but work goes on for its chat (a thread under it, a later turn): the chat is not done. */
  readonly chatBusy?: true;
  readonly text?: string;
  readonly hasPendingQuestion: boolean;
  readonly pendingApproval?: PendingApproval;
}

export interface QuestionRef {
  readonly id: string;
  readonly chatId: string;
  readonly runId: string;
  /** The questions the run asks, with their choices, in the run's own words. */
  readonly questions: ReadonlyArray<{ readonly question: string; readonly header: string; readonly options: readonly string[]; readonly multiSelect: boolean }>;
}

export interface ChatControl {
  launch(request: LaunchRequest): Promise<RunReceipt & { readonly chatId: string }>;
  send(request: SendRequest): Promise<RunReceipt>;
  run(chatId: string, runId?: string): RunSnapshot;
  /** Stops only this agent's own work there. */
  interrupt(by: AgentId, chatId: string): ExternalInterrupt;
  rename(chatId: string, name: string): Promise<void>;
  /** The agent that started this chat: undefined for one a person started. */
  startedBy(chatId: string): string | undefined;
  /** Open questions from the runs this agent started. A plan to approve is the owner's and is not here. */
  questions(agentId: string): readonly QuestionRef[];
  answerQuestion(agentId: string, questionId: string, answers: Readonly<Record<string, string>>): boolean;
  /** Refuses (invalid_request) a model the runtime doesn't list. Runtime left out: your default agent's. `at`: the chat it's for, or the project a new one is for. */
  checkPick(pick: AgentPick, runtime?: string, at?: { readonly chatId?: string | undefined; readonly project?: string | undefined }): Promise<void>;
  /** Refuses (invalid_request) an agent that is not installed or not signed in here, before anything is made. */
  checkReady?(runtime: string): Promise<void>;
  /** Makes a run's place (a task's worktree) only under the agent's cap of runs at once, and holds it until the run is in. */
  withRoom?<T>(by: AgentId, make: () => Promise<T>): Promise<T>;
}
