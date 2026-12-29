import { readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Host half of the merged memory-files plugin.
 *
 * - One shared list of name→path memory entries (`entries`).
 * - Conversation picker: per-session choice replaces the official
 *   `agent-instructions` injection on every `agent/pre-step`.
 * - Subagent tool `subagent_memory`: model-chosen entry name/path, or
 *   provider/model → memory mapping, using the same entries list.
 * - WebUI routes for picker state and unified configuration editing.
 */

export const inject = ['webServer', 'agents', 'workingDirectory']

const MARKER = 'memory-files:'
const LEGACY_MARKER = 'memory-switcher:'
const DEFAULT_MAX_BYTES = 65536

function readValue(value) {
	return value !== null && typeof value === 'object' && 'get' in value && typeof value.get === 'function' ? value.get() : value
}

function normalizeConfig(config) {
	const raw = readValue(config) ?? {}
	const seen = new Set()
	const entries = []
	const rawEntries = readValue(raw.entries)
	const pairs = Array.isArray(rawEntries)
		? rawEntries.map(item => [item?.name, item?.path])
		: rawEntries && typeof rawEntries === 'object'
			? Object.entries(rawEntries)
			: []
	for (const [rawName, rawPath] of pairs) {
		const name = String(rawName ?? '').trim()
		const path = String(rawPath ?? '').trim()
		if (name === '' || path === '' || seen.has(name)) continue
		seen.add(name)
		entries.push({ name, path })
	}
	const wantedDefault = String(readValue(raw.default) ?? '').trim()
	const allowModelMemory = readValue(raw.allowModelMemory) !== false
	const rawMemories = readValue(raw.modelMemories)
	const modelMemories = new Map()
	if (rawMemories && typeof rawMemories === 'object' && !Array.isArray(rawMemories)) {
		for (const [key, value] of Object.entries(rawMemories)) {
			if (typeof value === 'string' && value !== '') modelMemories.set(key, value)
		}
	}
	const rawDefaultMemory = readValue(raw.defaultMemory)
	const defaultMemory = typeof rawDefaultMemory === 'string' && rawDefaultMemory !== '' ? rawDefaultMemory : ''
	const rawMax = Number(readValue(raw.maxBytes))
	const maxBytes = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : DEFAULT_MAX_BYTES
	return {
		entries,
		defaultName: seen.has(wantedDefault) ? wantedDefault : '',
		allowModelMemory,
		modelMemories,
		defaultMemory,
		maxBytes,
	}
}

function validateConfigInput(body) {
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体格式不对')
	if (!Array.isArray(body.entries)) throw new Error('entries 必须是数组')
	if (body.entries.length > 100) throw new Error('最多 100 项')
	const seen = new Set()
	const entries = []
	for (const item of body.entries) {
		if (!item || typeof item !== 'object') throw new Error('条目格式不对')
		const name = String(item.name ?? '').trim()
		const path = String(item.path ?? '').trim()
		if (name === '' || path === '') throw new Error('名称和路径都不能为空')
		if (name.length > 80) throw new Error('名称最多 80 个字符')
		if (path.length > 4096) throw new Error('路径太长')
		if (seen.has(name)) throw new Error(`名称重复：${name}`)
		seen.add(name)
		entries.push({ name, path })
	}
	const wantedDefault = String(body.default ?? '').trim()
	if (wantedDefault !== '' && !seen.has(wantedDefault)) throw new Error('默认记忆必须是列表中的一项')

	let allowModelMemory = true
	if (body.allowModelMemory !== undefined) {
		if (typeof body.allowModelMemory !== 'boolean') throw new Error('allowModelMemory 必须是布尔值')
		allowModelMemory = body.allowModelMemory
	}
	const modelMemories = {}
	if (body.modelMemories !== undefined) {
		if (body.modelMemories === null || typeof body.modelMemories !== 'object' || Array.isArray(body.modelMemories)) {
			throw new Error('modelMemories 必须是对象')
		}
		const keys = Object.keys(body.modelMemories)
		if (keys.length > 200) throw new Error('modelMemories 最多 200 项')
		const seenKeys = new Set()
		for (const [rawKey, rawValue] of Object.entries(body.modelMemories)) {
			const key = String(rawKey).trim()
			if (key === '' || typeof rawValue !== 'string' || rawValue.trim() === '') {
				throw new Error('modelMemories 的每一项都必须是非空的键和值')
			}
			if (key.length > 300) throw new Error('模型键太长')
			if (rawValue.trim().length > 4096) throw new Error('记忆路径太长')
			if (seenKeys.has(key)) throw new Error(`模型键重复：${key}`)
			seenKeys.add(key)
			modelMemories[key] = rawValue.trim()
		}
	}
	let defaultMemory = ''
	if (body.defaultMemory !== undefined && body.defaultMemory !== null) {
		if (typeof body.defaultMemory !== 'string') throw new Error('defaultMemory 必须是字符串')
		defaultMemory = body.defaultMemory.trim()
		if (defaultMemory.length > 4096) throw new Error('默认记忆路径太长')
	}
	let maxBytes = DEFAULT_MAX_BYTES
	if (body.maxBytes !== undefined) {
		const value = Number(body.maxBytes)
		if (!Number.isSafeInteger(value) || value < 1) throw new Error('maxBytes 必须是正整数')
		maxBytes = value
	}
	return { entries, defaultName: wantedDefault, allowModelMemory, modelMemories, defaultMemory, maxBytes }
}

function expandPath(path, cwd) {
	let p = path
	if (p === '~') p = homedir()
	else if (p.startsWith('~/') || p.startsWith('~\\')) p = join(homedir(), p.slice(2))
	return isAbsolute(p) ? p : resolve(cwd ?? process.cwd(), p)
}

/** Resolve a configured entry name first, otherwise treat the value as a path. */
function resolveMemoryPath(value, cwd, entries) {
	const text = String(value ?? '').trim()
	if (text === '') return undefined
	const entry = entries.find(item => item.name === text)
	return expandPath(entry ? entry.path : text, cwd)
}

/** Accept only same-origin requests from this machine. */
function sameOriginLoopback(req) {
	const host = String(req.headers.host ?? '')
	const hostname = host.replace(/:\d+$/u, '')
	if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') return false
	const origin = req.headers.origin
	if (origin === undefined) return true
	try {
		return new URL(origin).host === host
	} catch {
		return false
	}
}

function readJson(req) {
	return new Promise((resolvePromise, reject) => {
		const chunks = []
		let size = 0
		req.on('data', chunk => {
			size += chunk.length
			if (size > 1_000_000) {
				reject(new Error('payload too large'))
				req.destroy()
				return
			}
			chunks.push(chunk)
		})
		req.on('end', () => {
			try {
				resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
			} catch (error) {
				reject(error)
			}
		})
		req.on('error', reject)
	})
}

function sendJson(res, status, body) {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
	res.end(JSON.stringify(body))
}

export function apply(ctx, config) {
	const settings = normalizeConfig(config)
	const { entries, defaultName } = settings
	/** sessionId → selected name ('' = the original AGENTS.md flow). Missing key = defaultName. */
	const picks = new Map()

	const configSnapshot = () => ({
		entries: settings.entries,
		default: settings.defaultName,
		allowModelMemory: settings.allowModelMemory,
		modelMemories: Object.fromEntries(settings.modelMemories),
		defaultMemory: settings.defaultMemory,
		maxBytes: settings.maxBytes,
	})

	const cwdOf = sessionId => {
		try {
			const agent = ctx.agents.get(sessionId)
			if (agent?.session) return ctx.workingDirectory.get(agent.session)
		} catch {
			// fall through to the deployment default
		}
		return ctx.workingDirectory.defaultDirectory ?? process.cwd()
	}

	const effectiveName = sessionId => {
		const name = picks.has(sessionId) ? picks.get(sessionId) : defaultName
		return entries.some(entry => entry.name === name) ? name : ''
	}

	const describeEntries = sessionId => {
		const cwd = cwdOf(sessionId)
		return entries.map(entry => {
			const file = expandPath(entry.path, cwd)
			try {
				const stat = statSync(file)
				if (!stat.isFile()) return { name: entry.name, path: file, exists: false }
				return { name: entry.name, path: file, exists: true, size: stat.size }
			} catch {
				return { name: entry.name, path: file, exists: false }
			}
		})
	}

	const stateOf = sessionId => ({
		sessionId,
		active: effectiveName(sessionId),
		defaultName,
		entries: describeEntries(sessionId),
	})

	ctx.effect(() => ctx.webServer.register({
		kind: 'exact',
		path: '/api/memory-files/config',
		async handler(req, res) {
			if (!sameOriginLoopback(req)) return sendJson(res, 403, { error: 'forbidden' })
			const editor = ctx.get('configEditor')
			const entry = ctx.fiber?.entry
			const editable = typeof editor?.edit === 'function' && entry !== undefined
			if (req.method === 'GET') {
				return sendJson(res, 200, { ...configSnapshot(), editable })
			}
			if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
			let body
			try {
				body = await readJson(req)
			} catch (error) {
				return sendJson(res, 400, { error: String(error?.message ?? error) })
			}
			let next
			try {
				next = validateConfigInput(body)
			} catch (error) {
				return sendJson(res, 400, { error: String(error?.message ?? error) })
			}
			if (!editable) return sendJson(res, 503, { error: '当前 profile 不支持在线保存配置' })
			try {
				await editor.edit(entry, current => ({
					...(current ?? {}),
					entries: next.entries,
					default: next.defaultName,
					allowModelMemory: next.allowModelMemory,
					modelMemories: next.modelMemories,
					defaultMemory: next.defaultMemory,
					maxBytes: next.maxBytes,
				}))
			} catch (error) {
				return sendJson(res, 400, { error: String(error?.message ?? error) })
			}
			sendJson(res, 200, { ok: true, ...next, default: next.defaultName })
		},
	}))

	ctx.effect(() => ctx.webServer.register({
		kind: 'exact',
		path: '/api/memory-files/state',
		async handler(req, res) {
			if (!sameOriginLoopback(req)) return sendJson(res, 403, { error: 'forbidden' })
			if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
			const url = new URL(req.url ?? '/', 'http://127.0.0.1')
			const sessionId = url.searchParams.get('sessionId') ?? ''
			if (sessionId === '') return sendJson(res, 400, { error: 'sessionId required' })
			sendJson(res, 200, stateOf(sessionId))
		},
	}))

	ctx.effect(() => ctx.webServer.register({
		kind: 'exact',
		path: '/api/memory-files/select',
		async handler(req, res) {
			if (!sameOriginLoopback(req)) return sendJson(res, 403, { error: 'forbidden' })
			if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
			let body
			try {
				body = await readJson(req)
			} catch (error) {
				return sendJson(res, 400, { error: String(error?.message ?? error) })
			}
			const sessionId = String(body?.sessionId ?? '')
			const rawName = body?.name
			const name = rawName === null || rawName === undefined ? '' : String(rawName)
			if (sessionId === '') return sendJson(res, 400, { error: 'sessionId required' })
			if (name !== '' && !entries.some(entry => entry.name === name)) {
				return sendJson(res, 404, { error: `unknown memory: ${name}` })
			}
			picks.set(sessionId, name)
			sendJson(res, 200, { ok: true, ...stateOf(sessionId) })
		},
	}))

	const hasInjected = (agent, marker, legacyMarker) => {
		const session = agent?.session
		const nodes = session?.surface?.nodes
		if (!nodes || typeof session.eventAt !== 'function') return false
		for (const seq of [...nodes].reverse()) {
			const event = session.eventAt(seq)
			if (event?.type !== 'user/message') continue
			const source = event.data?.source
			if (source?.kind !== 'agent-instructions') continue
			if (source.baselineIdentity === marker || source.baselineIdentity === legacyMarker) return true
		}
		return false
	}

	// prepend:true makes this the outermost middleware, so it sees the decision
	// after the official agent-instructions plugin has added its messages.
	ctx.on('agent/pre-step', async ({ agent, messages, step }, next) => {
		const decision = await next()
		try {
			const sessionId = agent?.session?.id
			if (sessionId === undefined) return decision
			const name = effectiveName(sessionId)
			if (name === '') return decision
			const entry = entries.find(item => item.name === name)
			if (entry === undefined) return decision
			const cwd = ctx.workingDirectory.get(agent.session)
			const file = expandPath(entry.path, cwd)
			let text
			try {
				text = readFileSync(file, 'utf8')
			} catch {
				// Missing/unreadable file: fall back to the default AGENTS.md flow.
				return decision
			}
			if (decision.kind === 'reject') return decision
			const kept = decision.messages.filter(message => message?.source?.kind !== 'agent-instructions')
			if (step === 1 && kept.length === 0) return { ...decision, messages: kept }
			const marker = MARKER + name
			if (hasInjected(agent, marker, LEGACY_MARKER + name)) return { ...decision, messages: kept }
			const injected = {
				id: randomUUID(),
				role: 'user',
				content: [{
					type: 'text',
					text: `# 记忆文件「${entry.name}」\n路径：${file}\n（本会话已用本文件替代默认自动注入的 AGENTS.md 指令）\n\n${text}`,
				}],
				source: {
					kind: 'agent-instructions',
					form: 'instructions',
					baseline: true,
					baselineIdentity: marker,
					changes: [],
				},
			}
			const lastClaimed = kept.findLastIndex(message => messages.includes(message))
			const at = lastClaimed >= 0 ? lastClaimed + 1 : 0
			return { ...decision, messages: kept.toSpliced(at, 0, injected) }
		} catch {
			return decision
		}
	}, { prepend: true })

	ctx.inject(['tools', 'subagents'], (toolCtx) => {
		const buildDefinition = () => {
			const current = normalizeConfig(config)
			return {
				name: 'subagent_memory',
				host: 'independent',
				description: current.allowModelMemory
					? 'Delegate a self-contained task to a fresh subagent whose first message starts with the given AGENTS.md memory file. `memory` may be a configured entry name from memory-files `entries` or a file path. Returns the child name immediately; the result arrives later as a completion notice. The workspace AGENTS.md chain still applies on top unless `agent_preset` is `bare`.'
					: 'Delegate a self-contained task to a fresh subagent whose AGENTS.md memory file is chosen by memory-files configuration from its provider/model route; the model cannot choose the memory. Returns the child name immediately; the result arrives later as a completion notice.',
				parameters: {
					type: 'object',
					additionalProperties: false,
					required: current.allowModelMemory ? ['description', 'prompt', 'memory'] : ['description', 'prompt'],
					properties: {
						description: {
							type: 'string',
							description: 'A short (3-5 word) description of the delegated task, for display.',
						},
						name: {
							type: 'string',
							description: 'Optional short name: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters.',
						},
						memory: current.allowModelMemory
							? {
									type: 'string',
									description: 'A configured memory entry name (from memory-files entries) or a path to the AGENTS.md file this child should treat as its memory. Relative paths resolve against the caller\'s current directory.',
								}
							: {
									type: 'string',
									description: 'Do not set: model-chosen memory is disabled by configuration; the memory is picked from the child model route using memory-files config.',
								},
						prompt: {
							type: 'string',
							description: 'The complete, self-contained task for the subagent.',
						},
						provider: {
							type: 'string',
							description: 'LLM provider id for the child; set it with `model` only when a specific model is required.',
						},
						model: {
							type: 'string',
							description: 'Model id within `provider`; requires `provider`.',
						},
						reasoning_effort: {
							type: 'string',
							description: 'Reasoning effort id; requires `provider` and `model`.',
						},
						agent_preset: {
							type: 'string',
							description: 'Agent preset id for the child, for example `bare` to start without any AGENTS.md instructions. Omit to inherit the parent preset.',
						},
					},
				},
				output: {
					schema: {
						type: 'object',
						additionalProperties: false,
						required: ['name'],
						properties: {
							name: { type: 'string' },
						},
					},
					render: (_args, value) => [{
						type: 'text',
						text: `started subagent ${value.name}`,
					}],
				},
				isConcurrencySafe: () => true,
				async execute(args, exec) {
					const current = normalizeConfig(config)
					const parent = exec.agent
					if (parent === undefined) throw new Error('subagent_memory requires a calling agent')
					const description = args.description
					const prompt = args.prompt
					if (typeof description !== 'string' || description === '') throw new Error('`description` must be a non-empty string')
					if (typeof prompt !== 'string' || prompt === '') throw new Error('`prompt` must be a non-empty string')
					if (args.name !== undefined && typeof args.name !== 'string') throw new Error('`name` must be a string')
					if (args.agent_preset !== undefined && typeof args.agent_preset !== 'string') throw new Error('`agent_preset` must be a string')

					let agentOptions
					const hasRouteFields = args.provider !== undefined || args.model !== undefined || args.reasoning_effort !== undefined
					if (hasRouteFields) {
						if (typeof args.provider !== 'string' || args.provider === '' || typeof args.model !== 'string' || args.model === '') {
							throw new Error('child LLM `provider` and `model` must be supplied together; `reasoning_effort` requires both')
						}
					}
					const selection = toolCtx.get('subagentModelSelection')
					const routes = selection?.allowedRoutes()
					const currentRoute = typeof parent.model?.current === 'function' ? parent.model.current() : undefined
					const parentOptions = { provider: currentRoute?.provider ?? parent.options?.provider, model: currentRoute?.model ?? parent.options?.model }
					if (hasRouteFields) {
						const allowed = routes === undefined
							? args.provider === parentOptions.provider && args.model === parentOptions.model
							: routes.some((route) => route.provider === args.provider && route.model === args.model)
						if (!allowed) throw new Error(`child LLM route "${args.provider}/${args.model}" is not allowed by the current subagent model selection setting. Call \`list_subagent_models\` to see the routes you may select.`)
						agentOptions = { provider: args.provider, model: args.model }
						if (args.reasoning_effort !== undefined) agentOptions.reasoningEffort = args.reasoning_effort
					} else {
						const fallback = routes === undefined ? undefined : selection?.defaultRoute?.()
						if (fallback !== undefined) agentOptions = { provider: fallback.provider, model: fallback.model }
					}

					let memory
					if (current.allowModelMemory) {
						memory = args.memory
						if (typeof memory !== 'string' || memory.trim() === '') throw new Error('`memory` must be a non-empty entry name or path')
					} else {
						if (args.memory !== undefined && args.memory !== '') throw new Error('model-chosen memory is disabled (allowModelMemory: false); omit `memory`')
						const effectiveProvider = agentOptions?.provider ?? parentOptions.provider
						const effectiveModel = agentOptions?.model ?? parentOptions.model
						if (effectiveProvider === undefined || effectiveModel === undefined) throw new Error('cannot resolve the child model route to pick a configured memory file')
						const key = `${effectiveProvider}/${effectiveModel}`
						memory = current.modelMemories.get(key) ?? current.defaultMemory
						if (memory === undefined || memory === '') throw new Error(`no memory file configured for ${key}; add an entry under config.modelMemories or set config.defaultMemory of memory-files`)
					}

					const cwd = await ctx.workingDirectory.ensure(parent, exec.signal)
					const memoryPath = resolveMemoryPath(memory, cwd, current.entries)
					if (memoryPath === undefined) throw new Error('`memory` must be a non-empty entry name or path')
					let content
					try {
						content = await readFile(memoryPath, 'utf8')
					} catch (error) {
						throw new Error(`cannot read memory file "${memoryPath}": ${error instanceof Error ? error.message : String(error)}`)
					}
					if (content.trim() === '') throw new Error(`memory file "${memoryPath}" is empty`)
					const bytes = Buffer.byteLength(content, 'utf8')
					if (bytes > current.maxBytes) throw new Error(`memory file "${memoryPath}" is ${bytes} bytes, above the configured limit of ${current.maxBytes}`)

					if (toolCtx.subagents.getProvider('spawn') === undefined) throw new Error('subagent provider "spawn" is not registered')
					const text = `以下是你被指定的记忆文件（AGENTS.md）：${memoryPath}\n\n<memory file="${memoryPath}">\n${content}\n</memory>\n\n# 任务\n\n${prompt}`
					const activation = await toolCtx.subagents.startActivation({
						provider: 'spawn',
						label: description,
						...(args.name === undefined ? {} : { name: args.name }),
						prompt: [{ type: 'text', text }],
						parent,
						...(args.agent_preset === undefined ? {} : { agentPreset: args.agent_preset }),
						...(agentOptions === undefined ? {} : { agentOptions }),
						signal: exec.signal,
						delivery: 'parent',
					})
					return { name: activation.name }
				},
			}
		}

		let dispose = toolCtx.tools.register(buildDefinition())
		toolCtx.effect(() => () => {
			if (typeof dispose === 'function') dispose()
			dispose = undefined
		})
		toolCtx.on('loader/volatile-update', () => {
			const next = toolCtx.tools.register(buildDefinition())
			if (typeof dispose === 'function') dispose()
			dispose = next
		})
	})
}
