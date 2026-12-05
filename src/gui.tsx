import {
  Command,
  ComposerPill,
  Plugin,
  Style,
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

/** The small part of the composer an enhancement needs, so drafts and sessions share one implementation. */
interface ComposerAccess {
  text(): string
  setText(value: string): void
  focus(): void
}

const MAX_INPUT_DEFAULT = 8000

// The draft page has no routed session or `SessionScreen`, so its state lives under a fixed key.
const DRAFT_KEY = "__draft__"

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
// Set whenever a draft-page enhancement changes state; the button is plain DOM and
// repaints through this hook rather than a reactive effect.
let onDraftStateChange: (() => void) | undefined

function setEntry(key: string, entry: Entry): void {
  setEntries(key, entry)
  if (key === DRAFT_KEY) onDraftStateChange?.()
}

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

/**
 * Reads the composer editor the same way the host parses it: text nodes, `<br>` as a
 * line break and mentions by their text. Used only for the draft page, which the
 * plugin API does not expose as a `SessionScreen`.
 */
function editorText(editor: HTMLElement): string {
  let out = ""
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? ""
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (node.tagName === "BR") {
      out += "\n"
      return
    }
    for (const child of Array.from(node.childNodes)) visit(child)
    if ((node.tagName === "DIV" || node.tagName === "P") && node.nextSibling) out += "\n"
  }
  for (const child of Array.from(editor.childNodes)) visit(child)
  return out
}

/** Replaces the editor content through a real `input`, so the host's composer store applies it. */
function setEditorText(editor: HTMLElement, value: string): void {
  if (!editor.isConnected) return
  editor.focus()
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(editor)
  selection.removeAllRanges()
  selection.addRange(range)

  const normalized = value.replace(/\r\n?/g, "\n")
  const multiline = normalized.includes("\n")
  const payload = multiline
    ? normalized.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    : normalized

  // Same commands the host's paste handler uses, so its onInput parser runs.
  if (typeof document.execCommand === "function" && document.execCommand(multiline ? "insertHTML" : "insertText", false, payload))
    return

  // Fallback: replace the DOM directly and emit an input event, matching the host's own fallback.
  range.deleteContents()
  range.insertNode(document.createTextNode(normalized))
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: normalized }))
}

function draftComposer(): ComposerAccess | undefined {
  const slot = document.querySelector<HTMLElement>('[data-slot="new-session-composer"]')
  if (!slot) return undefined
  const editor =
    slot.querySelector<HTMLElement>('[data-component="composer-editor"]') ??
    slot.querySelector<HTMLElement>('[contenteditable="true"], [contenteditable=""]')
  if (!editor) return undefined
  return {
    text: () => (editor.isConnected ? editorText(editor) : ""),
    setText: (value) => setEditorText(editor, value),
    focus: () => editor.focus(),
  }
}

// Kept independent of opencode's own configuration: every style is contributed by this plugin.
const styles = `
[data-slot="new-session-composer"] { position: relative; }
.prompt-enhance-draft-row {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  min-height: 32px;
  pointer-events: none;
}
.prompt-enhance-draft-button {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding-inline: 8px;
  border: 0.5px solid transparent;
  border-radius: 8px;
  background: var(--v2-background-bg-base);
  box-shadow: var(--v2-elevation-raised);
  color: var(--v2-text-text-base);
  font-size: 13px;
  font-weight: 440;
  line-height: var(--line-height-compact);
  letter-spacing: -0.04px;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
}
[data-color-scheme="dark"] .prompt-enhance-draft-button { background: var(--v2-background-bg-layer-01); }
@media (hover: hover) {
  .prompt-enhance-draft-button:hover:not(:active) {
    background-image: linear-gradient(var(--v2-overlay-simple-overlay-hover), var(--v2-overlay-simple-overlay-hover));
  }
}
.prompt-enhance-draft-button:focus-visible { outline: 2px solid var(--v2-border-border-focus); outline-offset: 2px; }
.prompt-enhance-draft-icon { display: flex; width: 16px; height: 16px; align-items: center; justify-content: center; color: var(--v2-icon-icon-muted); }
.prompt-enhance-draft-icon svg { width: 16px; height: 16px; }

/* Session pages: the host packs plugin pills into one flex row in the composer lane.
   The :has selector scopes this to the row holding our own pill, so other pills stay put.
   aria-label is the pill's title, so every state and locale must be listed here:
   enhance / enhancing / restore, in en, zh-CN and zh. */
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="用 AI 改写这段提示词"]),
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="Rewrite this prompt with AI"]),
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="点击取消"]),
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="Click to cancel"]),
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="恢复增强前的提示词"]),
[data-component="session-plugin-pills"]:has([data-slot="session-plugin-pill"][aria-label="Restore the original prompt"]) {
  order: 2 !important;
  margin-inline-start: auto;
}
`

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
    ctx.add(Style, styles)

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
      setEntry(key, { phase: "idle" })
    }

    async function enhance(key: string, composer: ComposerAccess): Promise<void> {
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
      setEntry(key, { phase: "busy", original: text })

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
        setEntry(key, { phase: "idle" })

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
        setEntry(key, { phase: "idle" })
        fail(ctx.t("toast.failed"))
        return
      }

      const routed = ctx.sessions.current()
      const stillOnTarget =
        composer.text() === text &&
        (key === DRAFT_KEY || (!!routed && sessionKey(routed.id) === key))

      if (!stillOnTarget) {
        settle(key, run)
        setEntry(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.discarded") })
        return
      }

      settle(key, run)

      if (enhanced === text) {
        setEntry(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.noChange") })
        return
      }

      composer.setText(enhanced)
      composer.focus()
      setEntry(key, { phase: "done", original: text, result: enhanced })
    }

    function restore(key: string, composer: ComposerAccess): void {
      const entry = entries[key]
      if (!entry || entry.phase !== "done" || entry.result === undefined || entry.original === undefined) return

      if (composer.text() !== entry.result) {
        setEntry(key, { phase: "idle" })
        ctx.toast.show({ variant: "default", title: ctx.t("toast.restoreBlocked") })
        return
      }

      composer.setText(entry.original)
      composer.focus()
      setEntry(key, { phase: "idle" })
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
            run: () => restore(key, input.screen.composer),
          }
        }

        if (!text.trim()) return undefined

        return {
          label: ctx.t("pill.enhance"),
          icon: ctx.icons.sparkle,
          title: ctx.t("pill.enhance.title"),
          run: () => void enhance(key, input.screen.composer),
        }
      },
    })

    // The draft (new conversation) page has no ComposerPill row. Add an equivalent
    // button there so the first prompt can be enhanced, without touching the host.
    // This is plain DOM, driven by events: a createEffect that returns early before
    // reading any signal would never be scheduled again, so reactive scheduling is
    // intentionally avoided here.
    let draftRow: HTMLDivElement | undefined

    function view(key: string, text: string): { label: string; title: string; show: boolean } {
      const entry = entries[key]
      if (entry?.phase === "busy") {
        return { label: ctx.t("pill.enhancing"), title: ctx.t("pill.enhancing.title"), show: true }
      }
      if (entry?.phase === "done" && entry.result !== undefined && text === entry.result) {
        return { label: ctx.t("pill.restore"), title: ctx.t("pill.restore.title"), show: true }
      }
      return { label: ctx.t("pill.enhance"), title: ctx.t("pill.enhance.title"), show: !!text.trim() }
    }

    function runDraft(): void {
      try {
        const composer = draftComposer()
        if (!composer) {
          ctx.toast.show({ variant: "error", title: ctx.t("toast.failed") })
          return
        }
        const text = composer.text()
        const entry = entries[DRAFT_KEY]

        if (entry?.phase === "busy") {
          cancel(DRAFT_KEY)
          syncDraftButton()
          return
        }
        if (entry?.phase === "done" && entry.result !== undefined && text === entry.result) {
          restore(DRAFT_KEY, composer)
          syncDraftButton()
          return
        }
        void enhance(DRAFT_KEY, composer)
          .catch((error) => {
            setEntry(DRAFT_KEY, { phase: "idle" })
            fail(ctx.t("toast.failed"), error instanceof Error ? error.message : String(error))
          })
          .finally(syncDraftButton)
      } catch (error) {
        setEntry(DRAFT_KEY, { phase: "idle" })
        fail(ctx.t("toast.failed"), error instanceof Error ? error.message : String(error))
      }
    }

    function renderDraftButton(): void {
      if (!draftRow) return
      const button = draftRow.firstElementChild as HTMLButtonElement | null
      if (!button) return
      const state = view(DRAFT_KEY, draftComposer()?.text() ?? "")
      const label = draftRow.querySelector<HTMLElement>(".prompt-enhance-draft-label")
      const display = state.show ? "" : "none"

      if (label && label.textContent !== state.label) label.textContent = state.label
      if (button.title !== state.title) button.title = state.title
      if (button.style.display !== display) button.style.display = display
    }

    function syncDraftButton(): void {
      const slot = document.querySelector<HTMLElement>('[data-slot="new-session-composer"]')
      if (!slot) {
        draftRow?.remove()
        draftRow = undefined
        return
      }

      if (!draftRow || draftRow.parentElement !== slot) {
        draftRow?.remove()
        draftRow = document.createElement("div")
        draftRow.className = "prompt-enhance-draft-row"
        const button = document.createElement("button")
        button.type = "button"
        button.className = "prompt-enhance-draft-button"
        button.innerHTML =
          `<span class="prompt-enhance-draft-icon">${sparkle}</span>` +
          `<span class="prompt-enhance-draft-label"></span>`
        button.addEventListener("click", runDraft)
        draftRow.appendChild(button)
        slot.prepend(draftRow)
      }
      renderDraftButton()
    }

    // Entry state changes (busy / done / idle) repaint the button through this hook;
    // the button is plain DOM and must not depend on reactive scheduling.
    const refreshDraftButton = () => {
      if (draftRow) renderDraftButton()
    }
    onDraftStateChange = refreshDraftButton

    syncDraftButton()
    const observer = new MutationObserver(syncDraftButton)
    // Observe `document`, not `document.body`: setup runs synchronously and body may
    // not be attached yet, and a throw here would fail the whole plugin.
    observer.observe(document, { childList: true, subtree: true, characterData: true })
    document.addEventListener("input", refreshDraftButton, true)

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
          const composer = screen.composer

          if (entry?.phase === "busy") {
            cancel(key)
            return
          }

          if (entry?.phase === "done" && entry.result !== undefined && composer.text() === entry.result) {
            restore(key, composer)
            return
          }

          void enhance(key, composer)
        },
      }),
    )

    return () => {
      observer.disconnect()
      document.removeEventListener("input", refreshDraftButton, true)
      draftRow?.remove()
      draftRow = undefined
      cancel(DRAFT_KEY)
    }
  },
})
