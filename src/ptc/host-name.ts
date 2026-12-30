/** Pure spelling shared by catalog parsing and the browser-side pin request. */
export const HOST_TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u
/** Narrow an unknown value to a host tool name a catalog may address. */
export function isHostToolName(value: unknown): value is string {
  return typeof value === 'string' && HOST_TOOL_NAME.test(value) && value !== 'run_code' && !value.startsWith('ops_')
}
