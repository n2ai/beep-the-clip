import { Trash2 } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { parseWords, presetsApi, type CensorPreset } from "@/lib/api/presets"
import { errorMessage } from "@/lib/format"

/** Create and delete the censor presets of one workspace. */
export function PresetsDialog({
  workspaceId,
  presets,
  open,
  onOpenChange,
  onChanged,
}: {
  workspaceId: string
  presets: CensorPreset[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged: () => Promise<void>
}) {
  const [name, setName] = useState("")
  const [wordsText, setWordsText] = useState("")
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const words = parseWords(wordsText)
    if (!name.trim()) return setError("Give the preset a name.")
    if (words.length === 0) return setError("Add at least one word.")

    setSaving(true)
    setError(null)
    try {
      await presetsApi.create(workspaceId, { name: name.trim(), words })
      setName("")
      setWordsText("")
      await onChanged()
    } catch (err) {
      setError(errorMessage(err, "Could not create the preset."))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(preset: CensorPreset) {
    // Videos already uploaded keep their own copy of the words, so this only affects new uploads.
    if (!window.confirm(`Delete preset "${preset.name}"? Videos already uploaded are not affected.`)) return
    setDeletingId(preset.id)
    setError(null)
    try {
      await presetsApi.remove(workspaceId, preset.id)
      await onChanged()
    } catch (err) {
      setError(errorMessage(err, "Could not delete the preset."))
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Censor presets</DialogTitle>
          <DialogDescription>Named word lists you can pick when uploading a video.</DialogDescription>
        </DialogHeader>

        {presets.length === 0 ? (
          <p className="text-sm text-muted-foreground">No presets in this workspace yet.</p>
        ) : (
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {presets.map((preset) => (
              <li key={preset.id} className="flex items-start gap-2 rounded-md px-1 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{preset.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{preset.words.join(", ")}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete preset ${preset.name}`}
                  disabled={deletingId === preset.id}
                  onClick={() => handleDelete(preset)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <Separator />

        <form onSubmit={handleCreate} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="preset-name" className="text-sm font-medium">
              New preset name
            </label>
            <Input
              id="preset-name"
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Strong language"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="preset-words" className="text-sm font-medium">
              Words or phrases
            </label>
            <textarea
              id="preset-words"
              value={wordsText}
              onChange={(event) => setWordsText(event.target.value)}
              placeholder={"one per line, or separated by commas"}
              className="min-h-24 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "Saving…" : "Create preset"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
