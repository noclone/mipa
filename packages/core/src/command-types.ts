import type {
  MethodResult,
  ParsedMethodParams,
  WorkspaceEvent,
  WorkspaceMethodName,
  WorkspaceState,
} from '@mipa/protocol';

export interface CommandContext {
  readonly state: WorkspaceState;
  newId(): string;
  isDirectory(directoryPath: string): Promise<boolean>;
  now(): number;
}

export interface CommandPlan<M extends WorkspaceMethodName> {
  readonly result: MethodResult<M>;
  readonly events: readonly WorkspaceEvent[];
}

export type Handler<M extends WorkspaceMethodName> = (
  context: CommandContext,
  params: ParsedMethodParams<M>,
) => Promise<CommandPlan<M>>;

export type Handlers<M extends WorkspaceMethodName = WorkspaceMethodName> = { [K in M]: Handler<K> };
