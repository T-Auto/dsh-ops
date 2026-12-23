/**
 * The only source-level boundary for DSH 0.3.0 host types.
 *
 * Every export here is type-only: importing the host layer must never evaluate
 * a DSH package at module load time. Runtime access is through `ctx.get` and
 * the small helpers in the sibling host modules.
 */
export type { Context, Fiber } from '@deepseek-ai/cordis'
export type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
export type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
export type { FileSystem, FsTarget, FsInfo, FsObservation } from '@deepseek-ai/dsh-fs'
export type { GenerateOptions, StreamChunk, Message, UserMessage } from '@deepseek-ai/dsh-llm'
export type { Session } from '@deepseek-ai/dsh-session'
export type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
export type { AssembleContext, PromptAssembly, PromptPresentation, SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
export type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
export type { ModelSelection } from '@deepseek-ai/dsh-agent'
export interface ToolActivationContext {
  readonly agent: import('@deepseek-ai/dsh-agent').Agent
  readonly modelSelection: Readonly<import('@deepseek-ai/dsh-agent').ModelSelection>
  readonly signal: AbortSignal
}
export type ResolvedToolSet = {
  dispose(): void
}
export type { SubprocessHandle, SubprocessOutputRead, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
export type { InvocationDescriptor, RemoteResult, TypertCodec, TypertGatewayBinding } from '@deepseek-ai/dsh-typert-protocol'
export type {
  JsonSchemaNode,
  JsonSchemaType,
  ObjectJsonSchema,
  ToolDefinition,
  ToolExecution,
  ToolExecutionResult,
  ToolExecutionToken,
  ToolGuard,
  ToolRunContext,
  ToolStep,
  ToolsService,
  ToolRegistry,
} from '@deepseek-ai/dsh-tools'
export type { ConfinedArgv, RunnerFailureRule, SandboxExecutionPolicy, SandboxMode, SandboxProvider } from '@deepseek-ai/dsh-sandbox'
export type {
  ConfigPageForm,
  PluginConfigViewProps,
  PluginDetailProps,
  PluginPackageRef,
  PluginRowRef,
  PluginsSubject,
} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
export type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
export type { ProfileContext } from '@deepseek-ai/dsh-app-boot'
export type { PtcToolRegistry, PtcToolRegistryOptions } from '@deepseek-ai/dsh-tool-registry-ptc'
export type { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
export type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
export type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'
export type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc'

export type BootApi = Pick<typeof import('@deepseek-ai/dsh-app-boot'),
  'loadProfileDirectory' | 'composeEntries' | 'readProfilePatches' | 'resolveBundleDir' | 'loadOverlayPatches' | 'readProfilePlugins'>
export type AtomicApi = Pick<typeof import('@deepseek-ai/dsh-atomic-write'), 'withFileLock' | 'writeFileAtomic'>
