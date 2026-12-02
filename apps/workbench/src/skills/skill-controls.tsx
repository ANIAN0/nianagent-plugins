"use client"

import { useState, type ReactNode } from "react"
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import {
  Timeline,
  TimelineItem,
  TimelineMarker,
  TimelineConnector,
  TimelineTime,
  TimelineTitle,
  TimelineDescription,
} from "@ui-sdk/react/timeline"
import { Check, Copy } from "lucide-react"
import { Button } from "@/ui/button"
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectGroup,
} from "@/ui/select"

export function SkillCheck({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <Checkbox
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onChange(next === true)}
      className="inline-grid size-4 shrink-0 place-items-center rounded border border-input bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-primary-foreground"
    >
      <CheckboxIndicator>
        <Check className="size-3" />
      </CheckboxIndicator>
    </Checkbox>
  )
}

export function SkillSelect({
  label,
  id,
  value,
  options,
  placeholder,
  disabled,
  onChange,
}: {
  label: string
  id?: string
  value: string
  options: readonly (readonly [string, string])[]
  placeholder?: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <Select value={value || null} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        aria-label={label}
        className="w-full min-w-0 bg-card"
      >
        <span className="truncate">
          {options.find(([key]) => key === value)?.[1] ?? placeholder ?? label}
        </span>
      </SelectTrigger>
      <SelectContent className="max-w-[min(32rem,90vw)]">
        <SelectGroup>
          {options.map(([key, text]) => (
            <SelectItem key={key} value={key}>
              <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function SkillTimeline({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <Timeline aria-label={label} className="min-w-0">
      {children}
    </Timeline>
  )
}

export function SkillEvent({
  title,
  timeOnly = false,
  time,
  children,
}: {
  title: ReactNode
  timeOnly?: boolean
  time: string
  children: ReactNode
}) {
  return (
    <TimelineItem className="group/event relative grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-x-3 pb-5 last:pb-0">
      <TimelineMarker className="col-start-1 row-start-1 mt-2 size-2.5 rounded-full border-2 border-primary bg-card" />
      <TimelineConnector className="absolute top-5 bottom-0 left-1 w-px bg-border group-last/event:hidden" />
      <TimelineTitle className="col-start-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
        {title}
      </TimelineTitle>
      <TimelineTime
        dateTime={time}
        title={new Date(time).toLocaleString("zh-CN", { hour12: false })}
        className="col-start-2 mt-1 text-xs text-muted-foreground tabular-nums"
      >
        {timeOnly
          ? new Date(time).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            })
          : new Date(time).toLocaleString("zh-CN", { hour12: false })}
      </TimelineTime>
      <TimelineDescription className="col-start-2 mt-2 grid min-w-0 gap-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
        {children}
      </TimelineDescription>
    </TimelineItem>
  )
}

export function CopyButton({
  value,
  label = "复制",
  className,
}: {
  value: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={copied ? "已复制" : label}
      aria-label={copied ? "已复制" : label}
      className={className}
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? (
        <Check className="size-3.5 text-status-success" />
      ) : (
        <Copy className="size-3.5 text-muted-foreground" />
      )}
    </Button>
  )
}
