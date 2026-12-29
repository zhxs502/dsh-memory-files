window.__ModuleLoader__.load({
	id: '@local/memory-files',
	factory(require) {
		const React = require('react')
		const h = React.createElement

		const BUNDLE = '@local/memory-files'
		const CONFIG_EVENT = 'memory-files:config-changed'
		const base = '/api/memory-files'
		const pickerBox = {
			display: 'inline-flex',
			alignItems: 'center',
			gap: '4px',
			minWidth: 0,
		}
		const pickerLabel = {
			fontSize: 12,
			opacity: 0.65,
			whiteSpace: 'nowrap',
		}
		const pickerSelect = {
			height: 26,
			maxWidth: 190,
			padding: '0 6px',
			fontSize: 12,
			color: 'inherit',
			background: 'transparent',
			border: '1px solid rgba(127,127,127,.4)',
			borderRadius: 6,
			cursor: 'pointer',
		}
		const optionCss = '.memory-files-select option{color:#ddd;background:#222}'
		const styles = {
			page: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 2px', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', maxWidth: '720px' },
			title: { fontSize: '15px', fontWeight: 600, margin: 0 },
			hint: { color: 'var(--dsw-alias-label-secondary)', margin: 0, lineHeight: 1.6 },
			section: { display: 'flex', flexDirection: 'column', gap: '10px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l1)' },
			sectionTitle: { fontWeight: 600, margin: 0 },
			label: { fontWeight: 500 },
			row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
			checkRow: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' },
			input: {
				boxSizing: 'border-box', height: '30px', padding: '0 8px', borderRadius: '6px', fontSize: '13px',
				color: 'var(--dsw-alias-label-primary)', background: 'transparent',
				border: '1px solid var(--dsw-alias-border-l1)', outline: 'none', minWidth: 0,
			},
			textarea: {
				boxSizing: 'border-box', width: '100%', minHeight: '96px', padding: '8px', borderRadius: '6px', fontSize: '13px',
				color: 'var(--dsw-alias-label-primary)', background: 'transparent', resize: 'vertical',
				fontFamily: 'ui-monospace, Consolas, monospace', lineHeight: 1.5,
				border: '1px solid var(--dsw-alias-border-l1)', outline: 'none',
			},
			primary: {
				height: '30px', padding: '0 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '13px',
				color: 'var(--dsw-alias-bg-base)', background: 'var(--dsw-alias-brand-primary)', border: 'none', whiteSpace: 'nowrap',
			},
			secondary: {
				height: '30px', padding: '0 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '13px',
				color: 'var(--dsw-alias-label-primary)', background: 'rgba(127,127,127,.12)',
				border: '1px solid var(--dsw-alias-border-l1)', whiteSpace: 'nowrap',
			},
			ok: { color: '#2f9e44', fontSize: '12px' },
			err: { color: 'var(--dsw-alias-danger, #d33)', fontSize: '12px', lineHeight: 1.5, margin: 0 },
		}

		function errorText(error) {
			return error instanceof Error ? error.message : String(error)
		}

		async function requestJson(url, options) {
			const response = await fetch(url, { cache: 'no-store', ...options })
			const data = await response.json().catch(() => ({}))
			if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
			return data
		}

		function serializeMemories(map) {
			if (!map || typeof map !== 'object') return ''
			return Object.entries(map).filter(([, value]) => typeof value === 'string' && value !== '').map(([key, value]) => `${key} = ${value}`).join('\n')
		}

		function parseMemories(text) {
			const out = {}
			const seen = new Set()
			for (const raw of String(text || '').split(/\r?\n/)) {
				const line = raw.trim()
				if (!line) continue
				const eq = line.indexOf('=')
				if (eq <= 0) return { error: `无法解析这一行（需要 provider/model = 条目名或路径）：${raw}` }
				const key = line.slice(0, eq).trim()
				const value = line.slice(eq + 1).trim()
				if (!key || !value) return { error: `无法解析这一行（需要 provider/model = 条目名或路径）：${raw}` }
				if (seen.has(key)) return { error: `模型键重复：${key}` }
				seen.add(key)
				out[key] = value
			}
			return { value: out }
		}

		function MemoryPicker(props) {
			const sessionId = props.sessionId
			const [state, setState] = React.useState(null)
			const [busy, setBusy] = React.useState(false)
			const [error, setError] = React.useState('')
			const [version, setVersion] = React.useState(0)

			React.useEffect(() => {
				const onConfig = () => setVersion(value => value + 1)
				window.addEventListener(CONFIG_EVENT, onConfig)
				return () => window.removeEventListener(CONFIG_EVENT, onConfig)
			}, [])

			React.useEffect(() => {
				let alive = true
				if (!sessionId) return undefined
				setError('')
				requestJson(base + '/state?sessionId=' + encodeURIComponent(sessionId))
					.then(data => {
						if (alive) {
							setState(data)
							setError('')
						}
					})
					.catch(err => {
						if (alive) {
							setState(null)
							setError(errorText(err))
						}
					})
				return () => { alive = false }
			}, [sessionId, version])

			const onChange = event => {
				const name = event.target.value
				if (!sessionId) return
				setBusy(true)
				requestJson(base + '/select', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ sessionId, name }),
				})
					.then(data => {
						setState(data)
						setError('')
					})
					.catch(err => setError(errorText(err)))
					.finally(() => setBusy(false))
			}

			if (error) {
				return h('span', { style: { ...pickerLabel, opacity: 0.5 }, title: error }, '记忆不可用')
			}
			if (!state) return null
			const active = state.active ?? ''
			const options = [
				h('option', { key: '', value: '' }, '默认 AGENTS.md'),
				...(state.entries || []).map(entry =>
					h('option', { key: entry.name, value: entry.name },
						entry.exists === false ? entry.name + '（文件不存在）' : entry.name)),
			]
			const current = (state.entries || []).find(entry => entry.name === active)
			return h('span', { style: pickerBox, title: current ? current.path : '使用默认自动注入的 AGENTS.md' },
				h('span', { style: pickerLabel }, '记忆'),
				h('select', {
					style: pickerSelect,
					className: 'memory-files-select',
					value: active,
					disabled: busy,
					'aria-label': '选择记忆文件',
					onChange,
				}, options),
				h('style', null, optionCss),
			)
		}

		function MemoryConfig() {
			const [entries, setEntries] = React.useState([])
			const [def, setDef] = React.useState('')
			const [allow, setAllow] = React.useState(true)
			const [mapText, setMapText] = React.useState('')
			const [defaultMemory, setDefaultMemory] = React.useState('')
			const [maxBytes, setMaxBytes] = React.useState('65536')
			const [loading, setLoading] = React.useState(true)
			const [reload, setReload] = React.useState(0)
			const [saving, setSaving] = React.useState(false)
			const [editable, setEditable] = React.useState(true)
			const [message, setMessage] = React.useState('')
			const [error, setError] = React.useState('')

			const applyData = data => {
				setEntries((data.entries || []).map(item => ({ name: String(item.name ?? ''), path: String(item.path ?? '') })))
				setDef(data.default || '')
				setAllow(data.allowModelMemory !== false)
				setMapText(serializeMemories(data.modelMemories))
				setDefaultMemory(data.defaultMemory || '')
				setMaxBytes(String(data.maxBytes ?? 65536))
			}

			React.useEffect(() => {
				let alive = true
				setLoading(true)
				requestJson(base + '/config')
					.then(data => {
						if (!alive) return
						applyData(data)
						setEditable(data.editable !== false)
						setError('')
					})
					.catch(err => { if (alive) setError(errorText(err)) })
					.finally(() => { if (alive) setLoading(false) })
				return () => { alive = false }
			}, [reload])

			const changed = () => {
				setMessage('')
				setError('')
			}
			const update = (index, key, value) => {
				const oldName = entries[index]?.name
				setEntries(entries.map((item, idx) => idx === index ? { ...item, [key]: value } : item))
				if (key === 'name' && def === oldName) setDef(value.trim())
				changed()
			}
			const add = () => {
				setEntries([...entries, { name: '', path: '' }])
				changed()
			}
			const remove = index => {
				const removed = entries[index]?.name
				setEntries(entries.filter((_, idx) => idx !== index))
				if (def === removed) setDef('')
				changed()
			}

			const save = async () => {
				setMessage('')
				setError('')
				const cleaned = []
				const seen = new Set()
				for (const item of entries) {
					const name = String(item.name ?? '').trim()
					const path = String(item.path ?? '').trim()
					if (name === '' && path === '') continue
					if (name === '' || path === '') {
						setError('名称和路径都要填写')
						return
					}
					if (seen.has(name)) {
						setError('名称重复：' + name)
						return
					}
					seen.add(name)
					cleaned.push({ name, path })
				}
				const wantedDefault = String(def ?? '').trim()
				if (wantedDefault !== '' && !seen.has(wantedDefault)) {
					setError('默认项已不存在，请重新选择')
					return
				}
				const parsed = parseMemories(mapText)
				if (parsed.error) {
					setError(parsed.error)
					return
				}
				const max = Number(maxBytes)
				if (!Number.isSafeInteger(max) || max < 1) {
					setError('maxBytes 须为正整数')
					return
				}
				setSaving(true)
				try {
					const data = await requestJson(base + '/config', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							entries: cleaned,
							default: wantedDefault,
							allowModelMemory: allow,
							modelMemories: parsed.value,
							defaultMemory: defaultMemory.trim(),
							maxBytes: max,
						}),
					})
					applyData(data)
					setMessage('已保存')
					window.dispatchEvent(new Event(CONFIG_EVENT))
				} catch (err) {
					setError('保存失败：' + errorText(err))
				} finally {
					setSaving(false)
				}
			}

			if (loading) return h('div', { style: { fontSize: 13, opacity: 0.6 } }, '正在读取配置…')
			if (error && !entries.length && !message) {
				return h('div', { style: styles.page },
					h('p', { style: styles.err, role: 'alert' }, error),
					h('div', null, h('button', { type: 'button', style: styles.secondary, onClick: () => setReload(reload + 1) }, '重试')),
				)
			}
			const disabled = saving || !editable
			const defaultOptions = [
				h('option', { key: '', value: '' }, '默认 AGENTS.md（不覆盖）'),
				...entries.flatMap((entry, idx) => {
					const name = entry.name.trim()
					return name === '' ? [] : [h('option', { key: idx + ':' + name, value: name }, name)]
				}),
			]
			return h('div', { style: { ...styles.page, fontSize: '13px' } },
				h('style', null, optionCss),
				h('h2', { style: styles.title }, '记忆文件'),
				h('p', { style: styles.hint }, '统一管理对话记忆覆盖与子代理记忆。每个条目是「名称-路径」对：路径可写绝对路径、相对当前会话工作区的路径，或以 ~/ 开头。'),
				h('div', { style: styles.section },
					h('p', { style: styles.sectionTitle }, '对话记忆'),
					h('p', { style: styles.hint }, '在对话输入栏选中某项后，它会代替默认自动注入的 AGENTS.md；选「默认 AGENTS.md」等于不覆盖。'),
					h('div', { style: styles.row },
						h('span', { style: { opacity: 0.7 } }, '默认记忆'),
						h('select', {
							className: 'memory-files-select',
							style: { ...styles.input, flex: '0 1 280px', cursor: 'pointer', background: 'transparent' },
							value: def,
							disabled: saving,
							'aria-label': '默认记忆',
							onChange: event => { setDef(event.target.value); changed() },
						}, defaultOptions),
					),
					h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
						entries.length === 0
							? h('div', { style: { opacity: 0.55 } }, '还没有条目，点下面的「添加一项」。')
							: null,
						...entries.map((entry, idx) => h('div', { key: idx, style: styles.row },
							h('input', {
								style: { ...styles.input, flex: '0 1 200px' },
								value: entry.name,
								placeholder: '名称（如：工作区）',
								disabled,
								'aria-label': '记忆名称',
								onChange: event => update(idx, 'name', event.target.value),
							}),
							h('input', {
								style: { ...styles.input, flex: '1 1 320px' },
								value: entry.path,
								placeholder: '路径（如：AGENTS.md 或 D:\\notes\\AGENTS.md）',
								disabled,
								'aria-label': '记忆文件路径',
								onChange: event => update(idx, 'path', event.target.value),
							}),
							h('button', {
								type: 'button',
								style: { ...styles.secondary, opacity: disabled ? 0.5 : 1 },
								disabled,
								title: '删除这一项',
								onClick: () => remove(idx),
							}, '删除'),
						)),
					),
					h('div', { style: styles.row },
						h('button', {
							type: 'button',
							style: { ...styles.secondary, opacity: disabled ? 0.5 : 1 },
							disabled,
							onClick: add,
						}, '添加一项'),
					),
				),
				h('div', { style: styles.section },
					h('p', { style: styles.sectionTitle }, '子代理记忆'),
					h('p', { style: styles.hint }, '控制 subagent_memory 启动子代理时使用哪个记忆文件。'),
					h('label', { style: styles.checkRow },
						h('input', { type: 'checkbox', checked: allow, disabled, onChange: event => { setAllow(event.target.checked); changed() } }),
						h('span', null, '允许模型在启动子代理时自选记忆文件'),
					),
					h('p', { style: styles.hint }, allow
						? '开启时：模型调用 subagent_memory 时必须传 memory（条目名或文件路径）。'
						: '关闭时：模型不能自选，按子代理最终 provider/model 查下面的映射，未命中则用兜底记忆。'),
					h('label', { style: styles.label }, '模型 → 记忆映射（每行一条：provider/model = 条目名或路径）'),
					h('textarea', {
						style: styles.textarea, value: mapText, disabled, spellCheck: false,
						placeholder: 'uuapi-gpt/gpt-6.2-sol = gpt\nqwen-token-plan-individual-cn/qwen3.8-flash = memory/flash-AGENTS.md',
						onChange: event => { setMapText(event.target.value); changed() },
					}),
					h('label', { style: styles.label }, '兜底记忆（映射未命中时使用，可留空；条目名或路径）'),
					h('input', { style: styles.input, value: defaultMemory, disabled, spellCheck: false, placeholder: 'memory/default-AGENTS.md 或条目名', onChange: event => { setDefaultMemory(event.target.value); changed() } }),
					h('label', { style: styles.label }, '单文件字节上限（maxBytes）'),
					h('input', { style: { ...styles.input, maxWidth: '200px' }, type: 'number', min: 1, step: 1, value: maxBytes, disabled, onChange: event => { setMaxBytes(event.target.value); changed() } }),
				),
				h('div', { style: styles.row },
					h('button', { type: 'button', style: { ...styles.primary, opacity: disabled ? 0.5 : 1 }, disabled, onClick: save }, saving ? '保存中…' : '保存'),
					h('button', { type: 'button', style: { ...styles.secondary, opacity: saving ? 0.5 : 1 }, disabled: saving, onClick: () => setReload(reload + 1) }, '放弃修改'),
					error ? h('span', { style: { ...styles.err, fontSize: '12px' }, role: 'alert' }, error) : null,
					message ? h('span', { style: styles.ok, role: 'status' }, message) : null,
				),
				!editable
					? h('div', { style: { opacity: 0.55, fontSize: 12 } }, '当前 profile 不支持在线保存配置，请改 cordis.patch.yml。')
					: null,
			)
		}

		return {
			inject: ['slots'],
			apply(ctx) {
				ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
					name: 'conversation.input.right',
					id: 'memory-files',
					order: -20,
					label: '记忆文件',
				}, MemoryPicker))
				ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
					name: 'plugins.bundle.config',
					key: BUNDLE,
				}, MemoryConfig))
				ctx.slots.inject('settings.section', () => ctx.slots.register({
					name: 'settings.section',
					id: 'memory-files',
					order: 60,
					label: () => '记忆文件',
				}, MemoryConfig))
			},
		}
	},
})
