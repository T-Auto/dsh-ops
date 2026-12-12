/**
 * The only source-level boundary to DSH product APIs.
 *
 * OPS owns its kernels and contracts; this module is the product adapter's type
 * surface. It contains type-only exports, so importing OPS never evaluates a
 * DSH package at load time. Runtime host lookups belong in host.ts.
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
export type { SubprocessHandle, SubprocessOutputRead, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
export type { InvocationDescriptor, RemoteResult, TypertCodec, TypertGatewayBinding } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
export type { JsonSchemaNode, JsonSchemaType, ObjectJsonSchema, ToolDefinition, ToolExecution,
  ToolExecutionResult, ToolExecutionToken, ToolGuard, ToolRunContext } from '@deepseek-ai/dsh-tools'

/** Legacy registration conditions and presentation probes share this step input. */
export interface ToolActivationContext {
  readonly agent: Agent
  readonly modelSelection: Readonly<ModelSelection>
  readonly signal: AbortSignal
}

/** Preserve the host's full legacy set when available. On toolStep hosts only
 * the disposal contract of the legacy resolve path is needed by the adapter. */
export type ResolvedToolSet = ToolRunContext extends { readonly toolSet?: infer SetType }
  ? NonNullable<SetType>
  : { dispose(): void }

// Check the legacy resolve signature when present, and the shared lifecycle on both hosts.
type Assert<T extends true> = T
type LegacyResolveMatches<T> = T extends { resolve(context: infer Input): Promise<infer Output> }
  ? [Input, Output] extends [ToolActivationContext, ResolvedToolSet] ? true : false
  : true
type CheckLegacyResolve = Assert<LegacyResolveMatches<import('@deepseek-ai/dsh-tools').default>>
type CheckSetLifecycle = Assert<ResolvedToolSet extends { dispose(): void } ? true : false>

export type { default as ToolRuntime } from '@deepseek-ai/dsh-tools'
export type { ConfinedArgv, RunnerFailureRule, SandboxExecutionPolicy, SandboxMode, SandboxProvider } from '@deepseek-ai/dsh-sandbox'
// Compile-time types come from the pinned devDependency; the running Host stopped
// shipping .d.ts with these names, so the contract itself is verified against the
// running distribution's own Plugins-page documentation, not against this import.
export type {
  ConfigPageForm, PluginConfigViewProps, PluginDetailProps, PluginPackageRef, PluginRowRef, PluginsSubject,
} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
export type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
export type { ProfileContext } from '@deepseek-ai/dsh-app-boot'
export type * as Atomic from '@deepseek-ai/dsh-atomic-write'
export type * as Boot from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc'

/** Narrow runtime shapes consumed by the profile carrier. */
export type BootApi = Pick<typeof import('@deepseek-ai/dsh-app-boot'),
  'loadProfileDirectory' | 'composeEntries' | 'readProfilePatches' | 'resolveBundleDir' | 'loadOverlayPatches' | 'readProfilePlugins'>
export type AtomicApi = Pick<typeof import('@deepseek-ai/dsh-atomic-write'), 'withFileLock' | 'writeFileAtomic'>
