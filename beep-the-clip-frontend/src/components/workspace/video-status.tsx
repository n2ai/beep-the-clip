import { AlertCircle, CheckCircle, Clock, Loader } from "lucide-react"
import type { VideoStatus } from "@/lib/api/videos"
import { cn } from "@/lib/utils"

const STATUS: Record<VideoStatus, { label: string; className: string; icon: React.ReactNode }> = {
  pending: {
    label: "Uploading",
    className: "text-muted-foreground",
    icon: <Clock className="size-3.5" />,
  },
  uploaded: {
    label: "Queued",
    className: "text-muted-foreground",
    icon: <Clock className="size-3.5" />,
  },
  processing: {
    label: "Analyzing",
    className: "text-blue-600 dark:text-blue-400",
    icon: <Loader className="size-3.5 animate-spin" />,
  },
  ready: {
    label: "Ready",
    className: "text-emerald-600 dark:text-emerald-400",
    icon: <CheckCircle className="size-3.5" />,
  },
  flagged: {
    label: "Flagged",
    className: "text-amber-600 dark:text-amber-400",
    icon: <AlertCircle className="size-3.5" />,
  },
  failed: {
    label: "Failed",
    className: "text-destructive",
    icon: <AlertCircle className="size-3.5" />,
  },
}

export function VideoStatusBadge({ status, className }: { status: VideoStatus; className?: string }) {
  const config = STATUS[status] ?? STATUS.failed
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", config.className, className)}>
      {config.icon}
      {config.label}
    </span>
  )
}
