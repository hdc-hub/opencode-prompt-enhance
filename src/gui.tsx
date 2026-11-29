import {
  Command,
  ComposerPill,
  Plugin,
  type SessionScreen,
} from "@opencode/plugin/gui"
import { createStore } from "solid-js/store"
import sparkle from "./icons/sparkle.svg?raw"
import { buildEnhancePrompt, cleanEnhanced } from "./提示词改写器"

type Phase = "idle" | "busy" | "done"

interface Entry {
  phase: Phase
  original?: string
  result?: string
}

interface Run {
  id: number
  controller: AbortController
}

const MAX_INPUT_DEFAULT = 8000

// OpenCode's free models, ordered for prompt rewriting: fast first, then fallbacks.
// A failure on one (including the shared free-usage limit) moves to the next.
const FREE_MODELS = [
  "opencode/hy4-flash-free",
  "opencode/deepseek-v4.1-flash-free",
  "opencode/mimo-v2.6-flash-free",
  "opencode/nemotron-3.5-lightning-free",
  "opencode/beam-free",
  "opencode/flint-40b-free",
  "opencode/iceman-free",
  "opencode/seaglass-alpha-free",
  "opencode/tidepool-alpha-free",
  "opencode/nemotron-3.5-super-vl-free",
]

type ModelRef = { providerID: string; id: string }

function parseModel(value: unknown): ModelRef | undefined {
  if (typeof value !== "string" || value === "default") return undefined
  const slash = value.indexOf("/")
  if (slash <= 0 || slash >= value.length - 1) return undefined
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

const [entries, setEntries] = createStore<Record<string, Entry | undefined>>({})
const active = new Map<string, Run>()
let sequence = 0

function optionNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
}

function sessionKey(id: unknown): string {
  return String(id)
}

function begin(key: string): Run {
  const run: Run = { id: ++sequence, controller: new AbortController() }
  active.set(key, run)
  return run
}

function current(key: string, run: Run): boolean {
  return active.get(key)?.id === run.id
}

function settle(key: string, run: Run): void {
  if (current(key, run)) active.delete(key)
}

export default Plugin.define({
  i18n: {
    en: {
      "command.enhance": "Enhance prompt",
      "command.enhance.description": "Rewrite the prompt in the composer for clarity",
      "pill.enhance": "Enhance",
      "pill.enhance.title": "Rewrite this prompt with AI",
      "pill.enhancing": "Enhancing…",
      "pill.enhancing.title": "Click to cancel",
      "pill.restore": "Restore",
      "pill.restore.title": "Restore the original prompt",
      "toast.empty": "Type a prompt first",
      "toast.tooLong": "Prompt is too long (limit {max} characters)",
      "toast.failed": "Enhancement failed",
      "toast.limit": "Free quota exhausted",
      "toast.discarded": "Prompt changed, so the enhancement was discarded",
      "toast.noChange": "The prompt is already clear",
      "toast.restoreBlocked": "The prompt changed, so the original cannot be restored",
    },
    "zh-CN": {
      "command.enhance": "增强提示词",
      "command.enhance.description": "用 AI 改写输入框中的提示词，使其更清晰具体",
      "pill.enhance": "增强提示词",
      "pill.enhance.title": "用 AI 改写这段提示词",
      "pill.enhancing": "增强中…",
      "pill.enhancing.title": "点击取消",
      "pill.restore": "恢复原文",
      "pill.restore.title": "恢复增强前的提示词",
      "toast.empty": "请先输入提示词",
      "toast.tooLong": "提示词过长（上限 {max} 字符）",
      "toast.failed": "增强失败",
      "toast.limit": "免费额度已用尽",
      "toast.discarded": "输入已变更，增强结果未应用",
      "toast.noChange": "提示词已经足够清晰",
      "toast.restoreBlocked": "输入已变更，无法恢复原文",
    },
    zh: {
      "command.enhance": "增强提示词",
      "command.enhance.description": "用 AI 改写输入框中的提示词，使其更清晰具体",
      "pill.enhance": "增强提示词",
      "pill.enhance.title": "用 AI 改写这段提示词",
      "pill.enhancing": "增强中…",
      "pill.enhancing.title": "点击取消",
      "pill.restore": "恢复原文",
      "pill.restore.title": "恢复增强前的提示词",
      "toast.empty": "请先输入提示词",
      "toast.tooLong": "提示词过长（上限 {max} 字符）",
      "toast.failed": "增强失败",
      "toast.limit": "免费额度已用尽",
      "toast.discarded": "输入已变更，增强结果未应用",
      "toast.noChange": "提示词已经足够清晰",
      "toast.restoreBlocked": "输入已变更，无法恢复原文",
    },
  },
  icons: { sparkle },
  setup(ctx) {
    const maxInput = optionNumber(ctx.options.maxInputChars, MAX_INPUT_DEFAULT)
    const configuredTarget = optionNumber(ctx.options.targetChars, 0)

    function resolveCandidates(): string[] {
      const configuredList = ctx.options.models
      if (Array.isArray(configuredList)) {
        const list = configuredList.filter(
          (item): item is string => typeof item === "string" && item.length > 0,
        )
        if (list.length) return list
      }

      const single = ctx.options.model
      if (typeof single === "string" && single !== "session") return [single]

      return FREE_MODELS
    }

    const candidates = resolveCandidates()
    const [preferred, setPreferred] = ctx.storage.memory("preferred", { initial: { index: 0 } })

    function fail(title: string, detail?: string): void {
      ctx.toast.show({
        variant: "error",
        title,
        description: detail ? detail.slice(0, 240) : undefined,
      })
    }

    function cancel(key: string): void {
      const run = active.get(key)
      if (!run) return
      active.delete(key)
      run.controller.abort()
      setEntries(key, { phase: "idle" })
    }

    async function enhance(key: string, screen: SessionScreen): Promise<void> {
      const composer = screen.composer
      const text = composer.text()

      if (!text.trim()) {
        ctx.toast.show({ variant: "default", title: ctx.t("toast.empty") })
        return
      }

      if (text.length > maxInput) {
        ctx.toast.show({ variant: "error", title: ctx.t("toast.tooLong", { max: maxInput }) })
        return
      }

      const run = begin(key)
      setEntries(key, { phase: "busy", original: text })

      const prompt = buildEnhancePrompt(text, {
        targetChars:
          configuredTarget || Math.min(1200, Math.max(400, Math.round(text.length * 1.2))),
      })

      const models = candidates.length ? candidates : ["default"]
      const start = preferred.index ?? 0
      let generated = ""
      let usedIndex = -1
      let lastError: string | undefined

      for (let offset = 0; offset < models.length; offset++) {
        const index = (start + offset) % models.length
        const model = parseModel(models[index])

        let sessionID: string | undefined
        try {
          const created = await ctx.client.session.create({
            title: "prompt-enhance",
            model: model ?? undefined,
          })
          sessionID = created.id
        } catch (error) {
          if (!current(key, run)) return
          if (run.controller.signal.aborted) return
          lastError = error instanceof Error ? error.message : String(error)
          continue
        }

        try {
          const result = await ctx.client.session.generate(
            { sessionID, prompt },
            { signal: run.controller.signal },
          )

          if (!current(key, run)) return

          generated = result.text
          usedIndex = index
          break
        } catch (error) {
          if (!current(key, run)) return
          if (run.controller.signal.aborted) return

          lastError = error instanceof Error ? error.message : String(error)
        } finally {
          if (sessionID) {
            try {
              await ctx.client.session.remove({ sessionID })
            } catch {
              // Best-effort cleanup; leftover temp sessions are harmless.
            }
          }
        }
      }

      if (!current(key, run)) return

      if (usedIndex === -1) {
        settle(key, run)
        setEntries(key, { phase: "idle" })

        const limited = /free usage limit|rate_limit|429/i.test(lastError ?? "")
        fail(limited ? ctx.t("toast.limit") : ctx.t("toast.failed"), lastError)
        return
      }

      setPreferred((draft) => {
        draft.index = usedIndex
      })

      const enhanced = cleanEnhanced(generated)

      if (!enhanced) {
        settle(key, run)
        setEntries(key, { phase: "idle" })
        fail(ctx.t("toast.failed"))
        return
      }

      const routed = ctx.sessions.current()
      const target = ctx.screen.current()?.composer

      if (!routed || sessionKey(routed.id) !== key || !target || target.text() !== text) {
        settle(key, run)
        setEntries(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.discarded") })
        return
      }

      settle(key, run)

      if (enhanced === text) {
        setEntries(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.noChange") })
        return
      }

      target.setText(enhanced)
      target.focus()
      setEntries(key, { phase: "done", original: text, result: enhanced })
    }

    function restore(key: string, screen: SessionScreen): void {
      const entry = entries[key]
      if (!entry || entry.phase !== "done" || entry.result === undefined || entry.original === undefined) return

      if (screen.composer.text() !== entry.result) {
        setEntries(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.restoreBlocked") })
        return
      }

      screen.composer.setText(entry.original)
      screen.composer.focus()
      setEntries(key, { phase: "idle" })
    }

    ctx.add(ComposerPill, {
      id: "enhance",
      order: 20,
      show(input) {
        const key = sessionKey(input.session.id)
        const entry = entries[key]
        const text = input.screen.composer.text()

        if (entry?.phase === "busy") {
          return {
            label: ctx.t("pill.enhancing"),
            icon: ctx.icons.sparkle,
            title: ctx.t("pill.enhancing.title"),
            run: () => cancel(key),
          }
        }

        if (entry?.phase === "done" && entry.result !== undefined && text === entry.result) {
          return {
            label: ctx.t("pill.restore"),
            icon: "arrow-undo-down",
            title: ctx.t("pill.restore.title"),
            run: () => restore(key, input.screen),
          }
        }

        if (!text.trim()) return undefined

        return {
          label: ctx.t("pill.enhance"),
          icon: ctx.icons.sparkle,
          title: ctx.t("pill.enhance.title"),
          run: () => void enhance(key, input.screen),
        }
      },
    })

    ctx.add(
      Command,
      (): Command => ({
        id: "enhance",
        title: ctx.t("command.enhance"),
        description: ctx.t("command.enhance.description"),
        keywords: "enhance rewrite improve prompt 增强 提示词 改写 优化",
        section: "prompt",
        bind: "mod+shift+e",
        slash: { name: "enhance" },
        enabled: !!ctx.sessions.current(),
        run: () => {
          const session = ctx.sessions.current()
          const screen = ctx.screen.current()
          if (!session || !screen) return

          const key = sessionKey(session.id)
          const entry = entries[key]

          if (entry?.phase === "busy") {
            cancel(key)
            return
          }

          if (entry?.phase === "done" && entry.result !== undefined && screen.composer.text() === entry.result) {
            restore(key, screen)
            return
          }

          void enhance(key, screen)
        },
      }),
    )
  },
})
