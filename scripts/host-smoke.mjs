#!/usr/bin/env node
/** Reproducible isolated headless smoke for an installed dsh-ops package. */
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import process from "node:process"
import os from "node:os"
import { publicToolName } from "../lib/policy.js"

const [binary, home] = process.argv.slice(2)
if (!binary || !home) throw new Error("usage: node scripts/host-smoke.mjs <dsh-bin> <isolated-DSH_HOME>")
const dshBin = path.resolve(binary)
const dshHome = fs.realpathSync(home)
const relative = path.relative(fs.realpathSync(os.tmpdir()), dshHome)
assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "use a disposable DSH_HOME under the system temp directory")
const profile = path.join(dshHome, "profiles", "headless", "node_modules", "dsh-ops")
const manifest = JSON.parse(fs.readFileSync(path.join(profile, "package.json"), "utf8"))
assert.equal(manifest.version, "0.5.11")
assert.equal(manifest.engines.dsh, manifest.peerDependencies["@deepseek-ai/dsh"])
const runtime = path.join(profile, "runtime", `${process.platform}-${process.arch}`)
const receipt = JSON.parse(fs.readFileSync(path.join(runtime, "provenance.json"), "utf8"))
assert.equal(createHash("sha256").update(fs.readFileSync(path.join(runtime, receipt.executable))).digest("hex"), receipt.sha256)
const workspace = fs.mkdtempSync(path.join(dshHome, "smoke-"))
process.on("exit", () => fs.rmSync(workspace, { recursive: true, force: true }))
const marker = randomUUID()
fs.writeFileSync(path.join(workspace, "fixture.txt"), `${marker}\nsecond\nthird\n`)
const tool = publicToolName("inspect_local_file")
let advertised
let invoked = false
let markerReturned = false
const args = { path: "fixture.txt", offset: 1, limit: 2 }
const server = http.createServer(async (req, res) => {
  let text = ""
  for await (const chunk of req) text += chunk
  const body = JSON.parse(text)
  const names = (body.tools ?? []).map(item => item.function?.name ?? item.name)
  if (names.includes(tool)) advertised ??= names
  const call = !invoked && names.includes(tool)
  invoked ||= call
  markerReturned ||= JSON.stringify(body.messages).includes(marker)
  const event = (type, fields = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
  res.writeHead(200, { "content-type": "text/event-stream" })
  event("message_start", { message: { id: "local", type: "message", role: "assistant", content: [], model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  event("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: "smoke-call", name: tool, input: {} } : { type: "text", text: "" } })
  event("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(args) } : { type: "text_delta", text: "ok" } })
  event("content_block_stop", { index: 0 })
  event("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } })
  event("message_stop")
  res.end()
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const env = { PATH: process.env.PATH, HOME: dshHome, DSH_HOME: dshHome, DEEPSEEK_API_KEY: "local-smoke-only", DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}` }
const child = spawn(dshBin, ["--profile", "headless", "--json", `Read fixture.txt with ${tool}.`], {
  cwd: workspace, env, timeout: 45000, stdio: ["ignore", "pipe", "pipe"],
})
let stdout = ""
let stderr = ""
child.stdout.on("data", chunk => { stdout += chunk })
child.stderr.on("data", chunk => { stderr += chunk })
const [code] = await once(child, "close").finally(() => {
  server.close()
  server.closeAllConnections()
})
assert.equal(code, 0, stderr)
assert.ok(advertised && invoked && markerReturned, "the live model request must admit and invoke the OPS tool")
assert.doesNotMatch(stderr, /without provenance/i)
const events = stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line))
const result = events.find(item => item.type === "tool_result" && item.callId === "smoke-call")
assert.equal(result?.status, "completed")
assert.ok(result.result.includes(marker) && result.result.includes("complete=false") && result.result.includes("worker-limit") && result.result.includes("failed=0"))
console.log(`${manifest.name}@${manifest.version} headless smoke passed: ${advertised.length} tools, ${advertised.filter(name => name.startsWith(publicToolName(""))).length} OPS tools, ${tool} completed, packaged ${receipt.executable} verified (${receipt.sha256}).`)
