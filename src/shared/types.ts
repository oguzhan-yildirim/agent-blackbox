export type AgentKind = "antigravity" | "claude" | "codex" | "custom";

export type AgentFilter = "all" | AgentKind;

export type StepKind = "user" | "assistant" | "tool" | "error" | "system";

export interface RedactionCounts {
  apiKeys: number;
  tokens: number;
  emails: number;
  paths: number;
  total: number;
}

export interface TokenUsageSummary {
  input?: number;
  output?: number;
  cacheRead?: number;
}

export interface SessionSummary {
  id: string;
  agent: AgentKind;
  title: string;
  startedAt: string;
  updatedAt: string;
  durationSec: number;
  stepCount: number;
  toolCallCount: number;
  errorCount: number;
  filesTouched: string[];
  sizeBytes: number;
  filePath: string;
  projectName?: string;
  model?: string;
  tokenUsage?: TokenUsageSummary;
}

export interface TimelineStep {
  index: number;
  kind: StepKind;
  timestamp: string;
  offsetSec: number;
  label: string;
  content: string;
  thinking?: string;
  toolName?: string;
  toolInput?: string;
  toolOutput?: string;
  isError?: boolean;
  status?: string;
  filesTouched?: string[];
  tokens?: TokenUsageSummary;
}

export interface InspectedSession {
  summary: SessionSummary;
  steps: TimelineStep[];
  redactions: RedactionCounts;
  totalStepsInFile: number;
  truncatedSteps: boolean;
}

export interface ExportReplayResult {
  sessionId: string;
  agent: AgentKind;
  title: string;
  outputPath: string;
  displayPath: string;
  sizeBytes: number;
  stepCount: number;
  totalSessionSteps?: number;
  selectedSteps?: number[];
  stepSelectionLabel?: string;
  redactions: RedactionCounts;
  exportedAt: string;
}

export interface ScannedRootInfo {
  agent: AgentKind;
  path: string;
  found: number;
}

export interface BlackboxDashboardPayload {
  sessions: SessionSummary[];
  totalDiscovered: number;
  countsByAgent: Record<AgentKind, number>;
  agentFilter: AgentFilter;
  query: string;
  replaysDir: string;
  scannedRoots: ScannedRootInfo[];
  selectedSession?: InspectedSession | null;
  error?: string;
}
