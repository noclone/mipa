import {
  type AgentCommand,
  type AgentSettings,
  type ContextUsage,
  EffortLevel,
  type ModelChoice,
} from '@mipa/protocol';
import { z } from 'zod';

const DEFAULT_MODEL_VALUE = 'default';

const CliModel = z.object({
  value: z.string().min(1),
  resolvedModel: z.string().min(1).optional(),
  displayName: z.string().min(1),
  supportsEffort: z.boolean().optional(),
  supportedEffortLevels: z.array(z.string()).optional(),
  overflow: z.boolean().optional(),
});
type CliModel = z.infer<typeof CliModel>;

const CliModels = z.object({ models: z.array(z.unknown()) });

const CliCommand = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  argumentHint: z.string().default(''),
  aliases: z.array(z.string().min(1)).default([]),
  builtin: z.boolean().default(false),
});

const CliCommands = z.object({ commands: z.array(z.unknown()) });

const CliSettings = z.object({
  applied: z.object({ effort: z.string().nullable().optional() }),
});

const CliContextUsage = z.object({
  model: z.string().min(1),
  totalTokens: z.number().nonnegative(),
  maxTokens: z.number().positive(),
});

export interface CliSessionState {
  readonly initialization: unknown;
  readonly settings: unknown;
  readonly contextUsage: unknown;
}

const resolvedOf = (model: CliModel): string => model.resolvedModel ?? model.value;

const effortsOf = (model: CliModel | undefined): EffortLevel[] =>
  model?.supportsEffort === true
    ? (model.supportedEffortLevels ?? []).flatMap((level) => {
        const parsed = EffortLevel.safeParse(level);
        return parsed.success ? [parsed.data] : [];
      })
    : [];

const modelsOf = (initialization: unknown): CliModel[] => {
  const parsed = CliModels.safeParse(initialization);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.models.flatMap((model) => {
    const row = CliModel.safeParse(model);
    return row.success ? [row.data] : [];
  });
};

export const commandsOf = (source: unknown): AgentCommand[] => {
  const parsed = CliCommands.safeParse(source);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.commands.flatMap((command) => {
    const row = CliCommand.safeParse(command);
    return row.success ? [row.data] : [];
  });
};

const appliedEffort = (settings: unknown): EffortLevel | null => {
  const parsed = CliSettings.safeParse(settings);
  if (!parsed.success) {
    return null;
  }
  const effort = EffortLevel.safeParse(parsed.data.applied.effort);
  return effort.success ? effort.data : null;
};

export const contextUsageOf = (contextUsage: unknown): ContextUsage | null => {
  const parsed = CliContextUsage.safeParse(contextUsage);
  return parsed.success
    ? { used: Math.floor(parsed.data.totalTokens), window: Math.floor(parsed.data.maxTokens) }
    : null;
};

export const agentSettingsOf = (state: CliSessionState): AgentSettings | null => {
  const usage = CliContextUsage.safeParse(state.contextUsage);
  if (!usage.success) {
    return null;
  }
  const model = usage.data.model;
  const models = modelsOf(state.initialization).filter((row) => row.value !== DEFAULT_MODEL_VALUE);
  const current = models.find((row) => resolvedOf(row) === model);
  const choices: ModelChoice[] = models
    .filter((row) => row.overflow !== true)
    .map((row) => ({ value: row.value, resolved: resolvedOf(row), label: row.displayName }));
  return {
    model,
    label: current?.displayName ?? model,
    effort: appliedEffort(state.settings),
    efforts: effortsOf(current),
    models: choices,
    commands: commandsOf(state.initialization),
  };
};
